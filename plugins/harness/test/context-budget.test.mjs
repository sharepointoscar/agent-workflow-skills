import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatContextReport, measureTranscript } from '../lib/context-measure.mjs'
import { selectContextItems, trimToolOutput } from '../lib/context-trim.mjs'
import { sandbox } from './helpers/sandbox.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const HARNESS_ROOT = resolve(HERE, '..')

function writeSampleTranscript(file) {
  const bigLog = 'DEBUG line\n'.repeat(4000)
  const lines = [
    JSON.stringify({ message: { role: 'user', content: 'Fix the failing auth test' } }),
    JSON.stringify({
      message: {
        role: 'assistant',
        usage: { input_tokens: 15000, cache_read_input_tokens: 5000, output_tokens: 400 },
        content: [{ type: 'tool_use', id: 'tu-1', name: 'Bash', input: { command: 'npm test' } }],
      },
    }),
    JSON.stringify({
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: bigLog }],
      },
    }),
    JSON.stringify({
      message: {
        role: 'assistant',
        usage: { input_tokens: 120000, cache_read_input_tokens: 40000, output_tokens: 900 },
        content: [{ type: 'text', text: 'Found the failure.' }],
      },
    }),
  ]
  writeFileSync(file, lines.join('\n') + '\n', 'utf8')
}

test('measureTranscript reports per-call token usage, peak window ratio, and top tool consumers with zero cost fields', (t) => {
  const box = sandbox(t)
  const file = join(box.home, 'transcript.jsonl')
  writeSampleTranscript(file)

  const report = measureTranscript(file, { windowTokens: 200_000 })
  assert.equal(report.exists, true)
  assert.equal(report.calls.length, 2)
  assert.equal(report.calls[0].inputTokens, 20_000)
  assert.equal(report.calls[1].inputTokens, 160_000)
  assert.equal(report.peakInputTokens, 160_000)
  assert.equal(report.peakRatio, 0.8)
  assert.equal(report.topToolOutputs[0].tool, 'Bash')
  assert.ok(report.topToolOutputs[0].estimatedTokens > 10_000)

  const text = formatContextReport(report)
  assert.match(text, /80\.0%/)
  assert.equal(/\$\d|cost|price/i.test(text), false, 'cost/price figures must stay out per Bear decision')
})

test('trimToolOutput preserves head and tail while leaving small outputs untouched', () => {
  const small = trimToolOutput('short ok output', { maxChars: 200 })
  assert.equal(small.trimmed, false)
  assert.equal(small.text, 'short ok output')

  const huge = 'HEADER_START\n' + 'x'.repeat(20_000) + '\nFOOTER_EXIT_1'
  const cut = trimToolOutput(huge, { maxChars: 1000, headChars: 400, tailChars: 400 })
  assert.equal(cut.trimmed, true)
  assert.ok(cut.text.startsWith('HEADER_START'))
  assert.ok(cut.text.endsWith('FOOTER_EXIT_1'))
  assert.match(cut.text, /harness trimmed/)
})

test('selectContextItems keeps pinned and task-relevant items and trims or drops unrelated overflow', () => {
  const result = selectContextItems(
    [
      { id: 'unrelated-1', content: 'lorem ipsum '.repeat(400), priority: 1 },
      { id: 'pinned-rules', content: 'Always verify tests before done.', pinned: true },
      { id: 'auth-spec', content: 'Auth token validation rules for orders-api.', priority: 5 },
      { id: 'unrelated-2', content: 'noise data '.repeat(400), priority: 0 },
    ],
    { budgetTokens: 120, taskKeywords: ['auth', 'orders-api'] },
  )
  const keptIds = result.kept.map((k) => k.id)
  assert.equal(keptIds[0], 'pinned-rules')
  assert.equal(keptIds[1], 'auth-spec')
  assert.ok(result.dropped.length >= 1)
  assert.ok(result.usedTokens <= 120)
})

test('hooks/context.mjs handles PreCompact and PostToolUse window warnings on Claude Code and Stop/PostToolUse on Antigravity', (t) => {
  const box = sandbox(t)
  const file = join(box.home, 'transcript.jsonl')
  writeSampleTranscript(file)

  const run = (payload) => {
    const res = spawnSync(process.execPath, [join(HARNESS_ROOT, 'hooks', 'context.mjs')], {
      input: JSON.stringify(payload),
      env: box.env,
      encoding: 'utf8',
      timeout: 10000,
    })
    assert.equal(res.status, 0, res.stderr)
    return res.stdout.trim() ? JSON.parse(res.stdout.trim()) : null
  }

  // 1. Claude PreCompact writes ledger and surfaces snapshot message
  const preCompact = run({
    hook_event_name: 'PreCompact',
    session_id: 'claude-ctx-1',
    transcript_path: file,
  })
  assert.match(preCompact.systemMessage, /snapshot saved before compaction/i)
  const ledger = join(box.harnessHome, 'context', 'claude-ctx-1.json')
  assert.ok(existsSync(ledger))
  assert.equal(JSON.parse(readFileSync(ledger, 'utf8')).peakInputTokens, 160_000)

  // 2. Claude PostToolUse warns at 80% (>= 70% default warn threshold)
  const warn = run({
    hook_event_name: 'PostToolUse',
    session_id: 'claude-ctx-1',
    transcript_path: file,
    tool_name: 'Bash',
  })
  assert.match(warn.systemMessage, /Harness context WARNING: 160,000/)

  // 3. Antigravity Stop writes ledger cleanly and returns `{}`
  const agyStop = run({
    hookEventName: 'Stop',
    conversationId: 'agy-ctx-1',
    transcriptPath: file,
  })
  assert.deepEqual(agyStop, {})
  assert.ok(existsSync(join(box.harnessHome, 'context', 'agy-ctx-1.json')))

  // 4. CLI context-report.mjs --json prints valid measurement report
  const cli = spawnSync(process.execPath, [join(HARNESS_ROOT, 'scripts', 'context-report.mjs'), file, '--json'], {
    encoding: 'utf8',
  })
  assert.equal(cli.status, 0, cli.stderr)
  assert.equal(JSON.parse(cli.stdout).peakInputTokens, 160_000)
})
