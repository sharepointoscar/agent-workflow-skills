/**
 * #12 · [Task] The global rules load as a short map, with detail on demand:
 * every session starts with a short guide holding the rules that apply to
 * every message, and the harness loads the rest when the work calls for it.
 *
 * The topics hook refuses a call only so the agent reads the rules first.
 * That refusal must cost the agent nothing elsewhere: it is not a failed
 * attempt for #9 · [Task] The same failing command is stopped after three
 * attempts (an agent that keeps failing the same way is sent to a person),
 * and not a round for #19 · [Task] A task goes to a person after a fixed
 * number of build and QA rounds (a person is handed a task the builder and
 * QA cannot get to pass).
 *
 * What Claude Code does with a refusal, read in its 2.1.311 bundle: when a
 * `PreToolUse` hook denies a call, it writes the denial as the call's result
 * and returns. The call is not made, and neither `PostToolUse` nor
 * `PostToolUseFailure` runs for it; `PermissionDenied` hooks run only for
 * denials of auto mode's classifier. So the test runs every hook that sees
 * the refused call, before it, with the call's id, and nothing after it.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT } from './helpers/sandbox.mjs'
import { FAILURES, beforeBash, built, callPayload as roundsCall, edit, qaFails, readRounds, roundsErrors, roundsFile, runRoundsHook, stop } from './helpers/rounds.mjs'
import { COMMITS, runTopicsHook as runWritingTranscript, topicsErrors, writeDetail } from './helpers/topics.mjs'

// These tests write the builder's transcript themselves, with the clock the counting hooks read.
const runTopicsHook = (box, payload) => runWritingTranscript(box, payload, { transcript: false })

const ROOT = '${CLAUDE_PLUGIN_ROOT}'

/** The retry hook's handler for `event`, as `hooks/hooks.json` registers it. */
function retryHandler(event) {
  const { hooks } = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8'))
  const groups = hooks[event].filter((group) => group.hooks.some((handler) => handler.args?.includes(`${ROOT}/hooks/retry.mjs`)))
  assert.equal(groups.length, 1, `one ${event} entry runs the retry hook`)
  return groups[0].hooks[0]
}

/** Start the retry hook as registered for `payload`'s event. */
function retry(box, payload) {
  const handler = retryHandler(payload.hook_event_name)
  const run = spawnSync(handler.command, handler.args.map((arg) => arg.replace(ROOT, PLUGIN_ROOT)), { input: JSON.stringify(payload), env: box.env, encoding: 'utf8', cwd: payload.cwd })
  assert.equal(run.status, 0, run.stderr)
  return run.stdout ? JSON.parse(run.stdout) : null
}

let serial = 0

/**
 * Write a line of the transcript of the agent of `work`, as Claude Code
 * 2.1.311 writes it (the live run of 2026-11-14 on #12): a call before any of
 * its hooks runs (in the main session its line is there when they start, five
 * times of five), and its result after. The topics hook reads these to know
 * whether its refusal is in the conversation before a call.
 */
function wrote(box, work, entry) {
  box.clock = Math.max(box.clock ?? 0, work.t.clock, Date.now()) + 1000
  const line = { parentUuid: null, isSidechain: work.agentId !== null, uuid: `uuid_topics_counts_${process.pid}_${++serial}`, timestamp: new Date(box.clock).toISOString(), userType: 'external', entrypoint: 'sdk-cli', cwd: work.repo, sessionId: work.sessionId, version: '2.1.311', gitBranch: work.t.branch, ...(work.agentId ? { agentId: work.agentId } : {}), ...entry }
  appendFileSync(work.path, `${JSON.stringify(line)}\n`)
}

/** The assistant line of the call in `payload`, in the message `message`: the calls of one message share its id. */
const callLine = (payload, message = `msg_topics_counts_${payload.tool_use_id}`) => ({ type: 'assistant', message: { id: message, type: 'message', role: 'assistant', content: [{ type: 'tool_use', id: payload.tool_use_id, name: payload.tool_name, input: payload.tool_input, caller: { type: 'direct' } }], stop_reason: 'tool_use' } })

/** The result Claude Code writes for a call a `PreToolUse` hook denied with `reason`. */
const refusalLine = (payload, reason) => {
  const text = `PreToolUse:${payload.tool_name} hook error: ${reason}`
  return { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: text, is_error: true, tool_use_id: payload.tool_use_id }] }, toolUseResult: `Error: ${text}`, toolDenialKind: 'permission-rule', permissionDecision: { decision: 'reject', source: 'hook', reasonType: 'hook', reasonCode: 'hook:PreToolUse' } }
}

/** The result Claude Code writes for a Bash call that ran and failed. */
const failureLine = (payload, ran) => {
  const text = `Exit code ${ran.status}\n${ran.stdout}`
  return { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: text, is_error: true, tool_use_id: payload.tool_use_id }] }, toolUseResult: `Error: ${text}`, permissionDecision: { decision: 'accept', source: 'config', reasonType: 'mode' } }
}

/** The rounds counted for the task so far. No file is written before there is something to keep. */
const roundsOf = (box) => (existsSync(roundsFile(box)) ? readRounds(box).rounds : [])

/** What the retry record holds for the session: the commands it counts failures for. */
function retryCounts(box, sessionId) {
  try {
    return JSON.parse(readFileSync(join(box.harnessHome, 'retry', `${sessionId}.json`), 'utf8')).commands
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw error
  }
}

test('a refusal by the topics hook is not a failed attempt for the retry limit and not a repair round, while a real failure and a real repair still count', (t) => {
  const { box, repo, builder, qa } = built(t)
  qaFails(qa, FAILURES[0])
  writeDetail(box, COMMITS)
  // The rounds hook brings the record up to date before any call it lets through: one such call first.
  assert.equal(beforeBash(box, builder, 'git status').denied, null)
  const roundsBefore = roundsOf(box)
  assert.equal(roundsBefore.length, 0, 'QA failed the work once and nothing has changed since: no round yet')

  // The builder's first commit after QA's fail, before the rules about commits are in its context.
  const command = 'git commit -am "fix the total"'
  const refused = roundsCall(box, builder, 'Bash', { command, description: 'commit the fix' }, 'toolu_topics_refused_1')
  wrote(box, builder, callLine(refused))
  assert.equal(retry(box, refused), null, 'the retry hook lets it through: it has never failed')
  assert.equal(runRoundsHook(box, refused).denied, null, 'the rounds hook lets it through')
  const topics = runTopicsHook(box, refused)
  assert.ok(topics.denied?.includes(COMMITS.body), 'the topics hook refuses it, with the rules attached')
  wrote(box, builder, refusalLine(refused, topics.denied))
  // Claude Code makes no call and runs no hook after a refusal.

  assert.deepEqual(retryCounts(box, builder.sessionId), {}, 'no failure is on record for the refused command')
  assert.equal(stop(box, builder).sentBack, null, 'the turn can end')
  assert.deepEqual(roundsOf(box), roundsBefore, 'and no round is counted')

  // The same command again. This time it runs, and fails for a reason of its own: nothing is staged.
  const again = roundsCall(box, builder, 'Bash', { command, description: 'commit the fix' }, 'toolu_topics_again_1')
  wrote(box, builder, callLine(again))
  assert.equal(retry(box, again), null)
  assert.equal(runRoundsHook(box, again).denied, null)
  assert.equal(runTopicsHook(box, again).answer, null, 'the topic is in context now, so the topics hook lets it run')
  const ran = spawnSync('git', ['commit', '-am', 'fix the total'], { cwd: repo, env: box.env, encoding: 'utf8' })
  assert.notEqual(ran.status, 0, 'git has nothing to commit')
  wrote(box, builder, failureLine(again, ran))
  assert.equal(retry(box, { ...again, hook_event_name: 'PostToolUseFailure', error: `Exit code ${ran.status}\n${ran.stdout}`, is_interrupt: false }), null)
  const counted = Object.values(retryCounts(box, builder.sessionId))
  assert.equal(counted.length, 1, 'the failure that happened is on record')
  assert.equal(counted[0].failures, 1, 'once: the refusal before it did not count as an attempt that failed')
  assert.equal(counted[0].in_a_row, 1)

  // A real repair after QA's fail is still a round, so the record above could have changed.
  assert.equal(edit(box, builder, 'src/total.mjs').held, null)
  builder.commit()
  assert.equal(stop(box, builder).sentBack, null)
  assert.equal(roundsOf(box).length, 1, 'the repair is counted as the first round')

  assert.deepEqual(roundsErrors(box), [])
  assert.deepEqual(topicsErrors(box), [])
})

test('calls made at the same time and held back by the topics hook, the one with the rules and the one pointing to it, are not failed attempts and not repair rounds', (t) => {
  const { box, builder, qa } = built(t)
  qaFails(qa, FAILURES[0])
  writeDetail(box, COMMITS)
  assert.equal(beforeBash(box, builder, 'git status').denied, null)
  const roundsBefore = roundsOf(box)

  // Two calls of one message, each needing the rules about commits. Claude Code writes both before their hooks run.
  const message = (commands, prefix) => {
    const payloads = commands.map((command, index) => roundsCall(box, builder, 'Bash', { command, description: 'commit the fix' }, `${prefix}_${index + 1}`))
    for (const payload of payloads) wrote(box, builder, callLine(payload, `msg_${prefix}`))
    return payloads
  }
  const commands = ['git commit -am "fix the total"', 'git checkout -b feat/14-total']
  const held = message(commands, 'toolu_topics_same')
  const answers = held.map((payload) => {
    assert.equal(retry(box, payload), null, 'the retry hook lets it through: it has never failed')
    assert.equal(runRoundsHook(box, payload).denied, null, 'the rounds hook lets it through')
    return runTopicsHook(box, payload)
  })
  assert.ok(answers[0].denied?.includes(COMMITS.body), 'the first is held back with the rules')
  assert.ok(answers[1].denied, 'the second is held back too')
  assert.ok(!answers[1].denied.includes(COMMITS.body), 'pointing to the first, without the rules')
  held.forEach((payload, index) => wrote(box, builder, refusalLine(payload, answers[index].denied)))
  // Claude Code makes no call and runs no hook after a refusal.

  assert.deepEqual(retryCounts(box, builder.sessionId), {}, 'no failure is on record for either refused command')
  assert.equal(stop(box, builder).sentBack, null, 'the turn can end')
  assert.deepEqual(roundsOf(box), roundsBefore, 'and no round is counted')

  for (const payload of message(commands, 'toolu_topics_same_again')) {
    assert.equal(retry(box, payload), null)
    assert.equal(runRoundsHook(box, payload).denied, null)
    assert.equal(runTopicsHook(box, payload).answer, null, 'made again after the refusals, each runs')
  }
  assert.deepEqual(roundsErrors(box), [])
  assert.deepEqual(topicsErrors(box), [])
})
