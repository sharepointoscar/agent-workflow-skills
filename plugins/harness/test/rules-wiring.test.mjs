/**
 * #8 · [Task] Mechanical rules are refused at the tool call and at the end of a turn.
 *
 * That Claude Code is told to run the rules hooks, and that what it is told
 * to run works as written: each registered command is started exactly as
 * `hooks/hooks.json` spells it, with only the plugin root filled in.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox, stopPayload, subagentStopPayload } from './helpers/sandbox.mjs'

const ROOT = '${CLAUDE_PLUGIN_ROOT}'

/** The handlers `hooks/hooks.json` registers for `script`, each with its event and matcher. */
function registered(script) {
  const { hooks } = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8'))
  const found = []
  for (const [event, groups] of Object.entries(hooks)) {
    for (const group of groups) {
      for (const handler of group.hooks) {
        if ((handler.args ?? []).includes(`${ROOT}/hooks/${script}`)) found.push({ event, matcher: group.matcher ?? null, ...handler })
      }
    }
  }
  return found
}

/**
 * A hook that gets no answer from git within five seconds lets the action
 * proceed, and on a busy machine git can take that long. These tests are about
 * what is registered, not about waiting, so the hook is given a minute.
 */
const PATIENT = { HARNESS_GIT_TIMEOUT_MS: '60000' }

/** Start a handler the way Claude Code does and return what it printed, parsed. */
function start(handler, box, payload) {
  const args = handler.args.map((arg) => arg.replace(ROOT, PLUGIN_ROOT))
  const done = spawnSync(handler.command, args, { input: JSON.stringify(payload), env: { ...box.env, ...PATIENT }, encoding: 'utf8', cwd: payload.cwd })
  assert.equal(done.status, 0, done.stderr)
  return done.stdout ? JSON.parse(done.stdout) : null
}

/** What every rules hook must be: started through runtime/run, with the path one argument, and waited for. */
function assertRunsInline(handler) {
  assert.equal(handler.type, 'command')
  assert.deepEqual([handler.command, handler.args[0]], ['/bin/sh', '${CLAUDE_PLUGIN_ROOT}/runtime/run'], 'started by /bin/sh through runtime/run, so the node installed beside it runs the script, and the path stays one argument that no shell re-reads')
  assert.notEqual(handler.async, true, 'a hook that is not waited for cannot refuse anything')
  assert.ok(Number.isInteger(handler.timeout) && handler.timeout >= 10, 'it is given time for git to answer')
}

test('Claude Code asks the rules hook before every Bash command, and the hook as registered refuses `git add .`', (t) => {
  const [handler, ...more] = registered('rules-tool.mjs')
  assert.ok(handler, 'the tool-call hook is registered')
  assert.equal(more.length, 0, 'once')
  assert.equal(handler.event, 'PreToolUse')
  assert.equal(handler.matcher, 'Bash', 'for Bash commands and nothing else')
  assertRunsInline(handler)

  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  const answer = start(handler, box, { session_id: 's', cwd: repo, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git add .' }, permission_mode: 'bypassPermissions' })
  assert.equal(answer?.hookSpecificOutput?.permissionDecision, 'deny')
  assert.match(answer.hookSpecificOutput.permissionDecisionReason, /`git-add-all`/)
})

test('Claude Code asks the end-of-turn hook when a session stops and when a subagent stops, and the hook as registered holds a turn with an uncommitted file', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  writeFileSync(join(repo, 'new.txt'), 'content\n')
  const transcriptPath = join(box.projects, 'project', 'session.jsonl')
  const payloads = {
    Stop: stopPayload({ sessionId: 's', transcriptPath, cwd: repo }),
    SubagentStop: subagentStopPayload({ sessionId: 's', transcriptPath, agentTranscriptPath: transcriptPath, cwd: repo, agentId: 'a1b2c3d4e5f60718', agentType: 'general-purpose' }),
  }

  const handlers = registered('rules-stop.mjs')
  assert.deepEqual(handlers.map((handler) => handler.event).sort(), ['Stop', 'SubagentStop'], 'once for each kind of stop')
  for (const handler of handlers) {
    assert.equal(handler.matcher, null, 'no matcher: every stop, every agent type')
    assertRunsInline(handler)
    const answer = start(handler, box, payloads[handler.event])
    assert.equal(answer?.decision, 'block', `${handler.event}: the agent is sent back`)
    assert.match(answer.reason, /`uncommitted-files`/)
  }
})
