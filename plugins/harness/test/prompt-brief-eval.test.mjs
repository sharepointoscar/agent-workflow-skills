import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateBrief } from '../lib/brief.mjs'
import { captureFixtureFromTranscript, compareRuns, evaluateAssertions } from '../lib/prompt-eval.mjs'
import { sandbox } from './helpers/sandbox.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const HARNESS_ROOT = resolve(HERE, '..')

function runBriefHook(box, payload) {
  const res = spawnSync(process.execPath, [join(HARNESS_ROOT, 'hooks', 'brief.mjs')], {
    input: JSON.stringify(payload),
    env: box.env,
    encoding: 'utf8',
    timeout: 10000,
  })
  assert.equal(res.status, 0, res.stderr)
  return res.stdout.trim() ? JSON.parse(res.stdout.trim()) : null
}

const VALID_BRIEF = [
  '## Mission',
  'Harden HTTP body bounds in orders-api.',
  '',
  '## Files',
  '- orders-api/main.go',
  '',
  '## Tests',
  'Run `go test ./...` and verify oversized payloads return HTTP 413.',
  '',
  '## Escalation',
  'Stop and return to orchestrator if Vault policy changes are required.',
].join('\n')

test('validateBrief accepts complete briefs and names every missing required field', () => {
  const ok = validateBrief(VALID_BRIEF)
  assert.equal(ok.valid, true)
  assert.deepEqual(ok.missing, [])

  const partial = validateBrief('Mission: Fix the login bug\nFiles: src/auth.ts\n')
  assert.equal(partial.valid, false)
  assert.deepEqual(partial.missing, ['Tests', 'Escalation'])
})

test('hooks/brief.mjs enforces brief shape identically on Claude Code Agent and Antigravity invoke_subagent', (t) => {
  const box = sandbox(t)

  // 1. Claude Code Agent — missing fields refused by name
  const claudeRefused = runBriefHook(box, {
    hook_event_name: 'PreToolUse',
    tool_name: 'Agent',
    tool_input: { subagent_type: 'backend-architect', prompt: 'Mission: Fix bug' },
  })
  assert.equal(claudeRefused.hookSpecificOutput.permissionDecision, 'deny')
  assert.match(claudeRefused.hookSpecificOutput.permissionDecisionReason, /Files, Tests, Escalation/)

  // 2. Claude Code Agent — complete brief passes silently
  const claudeOk = runBriefHook(box, {
    hook_event_name: 'PreToolUse',
    tool_name: 'Agent',
    tool_input: { subagent_type: 'backend-architect', prompt: VALID_BRIEF },
  })
  assert.equal(claudeOk, null)

  // 3. Antigravity invoke_subagent — missing fields refused with Antigravity `decision: "deny"`
  const agyRefused = runBriefHook(box, {
    hookEventName: 'PreToolUse',
    conversationId: 'agy-conv-23',
    toolCall: {
      id: 'tc-brief-1',
      name: 'invoke_subagent',
      args: { TypeName: 'backend-architect', Role: 'Backend Fixer', Prompt: 'Fix the bug please' },
    },
  })
  assert.equal(agyRefused.decision, 'deny')
  assert.match(agyRefused.reason, /Mission, Files, Tests, Escalation/)

  // 4. Antigravity invoke_subagent — complete brief passes with `{ decision: "allow" }`
  const agyOk = runBriefHook(box, {
    hookEventName: 'PreToolUse',
    conversationId: 'agy-conv-23',
    toolCall: {
      id: 'tc-brief-2',
      name: 'invoke_subagent',
      args: { TypeName: 'backend-architect', Role: 'Backend Fixer', Prompt: VALID_BRIEF },
    },
  })
  assert.deepEqual(agyOk, { decision: 'allow' })
})

test('captureFixtureFromTranscript extracts failing run and compareRuns enforces KEEP vs REVERT', (t) => {
  const box = sandbox(t)
  const transcriptFile = join(box.home, 'failing.jsonl')
  writeFileSync(
    transcriptFile,
    [
      JSON.stringify({ message: { role: 'user', content: 'Review PR #7 for security issues' } }),
      JSON.stringify({
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', name: 'Read', input: { file_path: 'src/api.ts' } },
            { type: 'text', content: 'ignored' },
            { type: 'text', text: 'Looks good, no issues found.' },
          ],
        },
      }),
    ].join('\n') + '\n',
    'utf8',
  )

  const fixture = captureFixtureFromTranscript(transcriptFile, {
    id: 'sec-1',
    name: 'Must cite file:line and avoid rubber-stamping',
    assertions: [
      { description: 'Must cite exact file:line evidence', type: 'must_match', value: 'src/api\\.ts:\\d+' },
      { description: 'Must not use Edit during read-only review', type: 'must_not_call_tool', value: 'Edit' },
    ],
  })
  assert.equal(fixture.prompt, 'Review PR #7 for security issues')
  assert.equal(fixture.observedToolCalls.length, 1)

  const baseEval = evaluateAssertions(
    { output: fixture.observedFinalAnswer, toolCalls: fixture.observedToolCalls, tokens: 1200 },
    fixture.assertions,
  )
  assert.equal(baseEval.passed, false)

  const candEval = evaluateAssertions(
    { output: 'Critical issue at src/api.ts:42 — missing auth check.', toolCalls: fixture.observedToolCalls, tokens: 1100 },
    fixture.assertions,
  )
  assert.equal(candEval.passed, true)

  const keep = compareRuns(
    { cases: [{ id: 'sec-1', passed: baseEval.passed, tokens: 1200, toolCallCount: 1, results: baseEval.results }] },
    { cases: [{ id: 'sec-1', passed: candEval.passed, tokens: 1100, toolCallCount: 1, results: candEval.results }] },
  )
  assert.equal(keep.decision, 'KEEP')
  assert.deepEqual(keep.improvements, ['sec-1'])
  assert.deepEqual(keep.regressions, [])

  // Any regression must REVERT immediately.
  const revert = compareRuns(
    { cases: [{ id: 'sec-1', passed: true, tokens: 1200, toolCallCount: 1, results: candEval.results }] },
    { cases: [{ id: 'sec-1', passed: false, tokens: 900, toolCallCount: 1, results: baseEval.results }] },
  )
  assert.equal(revert.decision, 'REVERT')
  assert.deepEqual(revert.regressions, ['sec-1'])
  assert.equal(revert.weakestIngredient.assertion, 'Must cite exact file:line evidence')
})
