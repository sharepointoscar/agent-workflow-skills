/**
 * #12 · [Task] The global rules load as a short map, with detail on demand:
 * every session starts with a short guide holding the rules that apply to
 * every message, and the harness loads the rest when the work calls for it.
 *
 * That Claude Code is told to run the topics hook when a session starts,
 * when a prompt arrives and before every tool call, and that what it is told
 * to run works as written: each registered command is started exactly as
 * `hooks/hooks.json` spells it, with only the plugin root filled in.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { COMMITS, PULLS, bashPayload, promptPayload, sessionStartPayload, topicsErrors, transcriptOfCall, writeCall, writeDetail, writeRefusal } from './helpers/topics.mjs'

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

/** Start a handler the way Claude Code does and return what it printed, parsed. */
function start(handler, box, payload) {
  const args = handler.args.map((arg) => arg.replace(ROOT, PLUGIN_ROOT))
  // Claude Code writes a call into the agent's transcript before its hooks run, and a hook's refusal after it.
  const conversation = handler.event === 'PreToolUse' ? transcriptOfCall(payload) : null
  if (conversation) writeCall(conversation, payload)
  const done = spawnSync(handler.command, args, { input: JSON.stringify(payload), env: box.env, encoding: 'utf8', cwd: payload.cwd })
  assert.equal(done.status, 0, done.stderr)
  const answer = done.stdout ? JSON.parse(done.stdout) : null
  if (conversation && answer?.hookSpecificOutput?.permissionDecision === 'deny') writeRefusal(conversation, payload, answer.hookSpecificOutput.permissionDecisionReason)
  return answer
}

test('Claude Code runs the topics hook when a session starts, when a prompt arrives and before every tool call, and the hook as registered adds a topic, holds a call back once and starts over after a compaction', (t) => {
  const handlers = registered('topics.mjs')
  assert.deepEqual(handlers.map((handler) => handler.event).sort(), ['PreToolUse', 'SessionStart', 'UserPromptSubmit'], 'once when a session starts, once per prompt, once before each call')
  for (const handler of handlers) {
    assert.equal(handler.matcher, null, `${handler.event}: no matcher, because a detail file may name any tool, and a fixed list would skip the ones it leaves out`)
    assert.equal(handler.type, 'command')
    assert.deepEqual([handler.command, handler.args[0], handler.args[1]], ['/bin/sh', '${CLAUDE_PLUGIN_ROOT}/runtime/run', '${CLAUDE_PLUGIN_ROOT}/hooks/topics.mjs'], 'started by /bin/sh through runtime/run, like every hook of the harness')
    assert.notEqual(handler.async, true, 'a hook that is not waited for cannot add text before the prompt is read or hold a call back')
    assert.notEqual(handler.onFailure, 'block', 'it fails open, as the README has every hook but the gates hook do')
    assert.ok(Number.isInteger(handler.timeout) && handler.timeout >= 20, 'it is given time to wait its turn at the record')
  }
  const on = Object.fromEntries(handlers.map((handler) => [handler.event, handler]))

  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, COMMITS)
  writeDetail(box, PULLS)

  const asked = start(on.UserPromptSubmit, box, promptPayload({ cwd: repo, prompt: 'commit the fix' }))
  assert.equal(asked?.hookSpecificOutput?.hookEventName, 'UserPromptSubmit')
  assert.ok(asked.hookSpecificOutput.additionalContext.includes(COMMITS.body), 'the prompt hook adds the topic the prompt names')

  const held = start(on.PreToolUse, box, bashPayload(repo, 'git push origin feat/12-topics'))
  assert.equal(held?.hookSpecificOutput?.hookEventName, 'PreToolUse')
  assert.equal(held.hookSpecificOutput.permissionDecision, 'deny', 'the backstop holds back a push whose topic is not in context, in the form that holds in every permission mode')
  assert.ok(held.hookSpecificOutput.permissionDecisionReason.includes(PULLS.body))
  assert.equal(start(on.PreToolUse, box, bashPayload(repo, 'git push origin feat/12-topics')), null, 'and lets the same call run next time')
  assert.equal(start(on.PreToolUse, box, bashPayload(repo, 'git commit -m x')), null, 'the topic the prompt added counts as added')

  assert.equal(start(on.SessionStart, box, sessionStartPayload({ cwd: repo, source: 'compact' })), null)
  assert.equal(start(on.PreToolUse, box, bashPayload(repo, 'git commit -m x'))?.hookSpecificOutput?.permissionDecision, 'deny', 'after a compaction it is handed over again')
  assert.deepEqual(topicsErrors(box), [])
})
