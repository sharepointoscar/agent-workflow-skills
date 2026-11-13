/**
 * #20 · [Task] A checkout keeps the task it was filed under, whatever its
 * branch is renamed to: a person can trust that a task's limits and records
 * follow the work, not its label.
 *
 * QA ruling 2: a `HARNESS-TASK` line naming another task than the record of
 * the checkout it works in is a move. The line is the first line of a
 * subagent's brief, written by the agent that starts it, so letting it win
 * over the record would be the same rename by a route an agent controls. It
 * is held the way a rename is, naming both tasks. A fresh checkout has no
 * record, so a line still files the first work there.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Work, transcriptOf } from './helpers/check.mjs'
import { checkoutFile, checkoutRecord } from './helpers/checkout.mjs'
import { worktree } from './helpers/graph.mjs'
import { stopPayload } from './helpers/sandbox.mjs'
import { BRANCH, atTheLimit, built, edit, readRounds, roundsErrors, roundsFile, shellChange, stop } from './helpers/rounds.mjs'
import { STATE_HOOK, callTool, recordState, runHook } from './helpers/state-server.mjs'

const PATIENT = { HARNESS_GIT_TIMEOUT_MS: '60000' }
const DECIDED_19 = 'Task 19 counts a round at each turn sent back'
const DECIDED_21 = 'Task 21 keeps the total in cents'

const stateFile = (box, task) => join(box.harnessHome, 'state', 'shop', `${task}.json`)

/**
 * The built task 19, with a decision recorded under it, and issue 21 worked
 * on in a worktree of its own, with a decision of its own.
 */
function twoStates(t) {
  const { box, repo, builder } = built(t)
  recordState(box, repo, 'decision', DECIDED_19, { sessionId: builder.sessionId, transcriptPath: transcriptOf(box, builder.sessionId) })
  const other = worktree(box, repo, 21, 'next')
  recordState(box, other, 'decision', DECIDED_21)
  assert.equal(checkoutRecord(box, repo)?.task.key, '19', 'the checkout is filed under task 19')
  return { box, repo, builder, state21: readFileSync(stateFile(box, '21'), 'utf8') }
}

/** A subagent of the builder's session whose brief opens with a line naming issue 21, working in `dir` on `branch`. */
const lined = (box, builder, dir, branch = BRANCH, agentId = 'a21b2c3d4e5f6071') =>
  new Work(box, dir, { sessionId: builder.sessionId, agentId, agentType: 'general-purpose', branch, prompt: 'HARNESS-TASK shop#21\nfix the total' })

test('a person keeps a task at its round limit when a subagent is briefed for another issue in its checkout: the subagent\'s change is held, naming both tasks, and no count is started for the other issue', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  const sub = lined(box, builder, repo)
  const held = edit(box, sub, 'src/total.mjs', { person: 'absent' })
  assert.ok(held.held, 'the change is held for a person')
  assert.equal(held.ran, false, 'with nobody there, it is not made')
  assert.match(held.held, /issue #19 in shop/, `the task the checkout is filed under is named: ${held.held}`)
  assert.match(held.held, /issue #21\b/, 'and the task the line names')
  assert.match(held.held, /HARNESS-TASK/, 'and that a line names it')
  assert.equal(existsSync(roundsFile(box, 'shop', '21')), false, 'no count was started for the other issue')
  assert.equal(checkoutRecord(box, repo)?.task.key, '19', 'and the checkout is still filed under its task')
  assert.deepEqual(roundsErrors(box), [])
})

test('a person keeps a task at its round limit when a subagent briefed for another issue changes its work by a shell command: the change is counted for the task the checkout is filed under, the turn is sent back, and the work is on that task\'s receipt', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  const sub = lined(box, builder, repo)
  shellChange(box, sub, 'src/total.mjs')
  const ended = stop(box, sub)
  assert.ok(ended.sentBack, 'the change is the task\'s third round, and the turn is refused')
  assert.match(ended.sentBack, /Round 3\b/)
  assert.deepEqual(readRounds(box).rounds.map((each) => each.round), [1, 2, 3])
  assert.equal(existsSync(roundsFile(box, 'shop', '21')), false, 'and no count was started for the other issue')

  const run = box.hook(stopPayload({ sessionId: builder.sessionId, transcriptPath: transcriptOf(box, builder.sessionId), cwd: repo }), PATIENT)
  assert.equal(run.status, 0, run.stderr)
  const receipts = box.receiptFiles()
  assert.ok(receipts.includes('receipts/shop/19.json'), `the work is on the receipt of the task: ${receipts.join(', ')}`)
  assert.equal(receipts.includes('receipts/shop/21.json'), false, `and none is filed under the issue the line names: ${receipts.join(', ')}`)
})

test('a person who approves the held change of a subagent briefed for another issue moves the checkout to it: the subagent goes on without being asked again, and the session\'s own agent, whose branch names the old task, is asked before it changes anything there', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  const sub = lined(box, builder, repo)
  const moved = edit(box, sub, 'src/total.mjs', { person: 'approves' })
  assert.ok(moved.held, 'the change is held for a person, who approves it')
  assert.equal(moved.ran, true, 'and it is made')
  assert.equal(edit(box, sub, 'src/total.mjs', { person: 'absent' }).held, null, 'the checkout is issue 21\'s now: the subagent is not asked again')
  assert.equal(checkoutRecord(box, repo)?.task.key, '21', 'the checkout is filed under the issue the line names')
  const back = edit(box, builder, 'src/total.mjs', { person: 'absent' }).held
  assert.ok(back, 'the session\'s own agent, on the branch of issue 19, is asked before it moves the checkout back')
  assert.match(back, /issue #21 in shop/)
  assert.match(back, /issue #19\b/)
})

test('a person can start a subagent on a new issue in a fresh checkout without being asked: its line files the checkout under the issue it names at its first change, whatever the branch is called', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  const other = join(box.root, 'shop-scratch')
  box.git(repo, 'worktree', 'add', '-q', '-b', 'scratch-work', other)
  const sub = lined(box, builder, other, 'scratch-work', 'a21c3d4e5f607182')
  const first = edit(box, sub, 'src/gift.mjs', { person: 'absent' })
  assert.equal(first.held, null, `a fresh checkout is not held: ${first.held}`)
  assert.equal(checkoutRecord(box, other)?.task.key, '21', 'it is filed under the issue its line names')
  assert.equal(checkoutRecord(box, repo)?.task.key, '19', 'and the first checkout keeps its own')
})

test("a person can rely on a subagent briefed for another issue in a checkout filed under a task recording its state under the checkout's task: what it records goes under that task, and the other issue's state is left as it was", (t) => {
  const { box, repo, builder, state21 } = twoStates(t)
  const sub = lined(box, builder, repo)

  const recorded = callTool(box, repo, 'record', { kind: 'decision', text: 'Round the total half up' }, { sessionId: builder.sessionId, transcriptPath: transcriptOf(box, builder.sessionId), agentId: sub.agentId, agentType: 'general-purpose', env: PATIENT })
  assert.equal(recorded.isError, false, recorded.text)
  assert.match(recorded.text, /issue #19\b/, `it is recorded under the task the checkout is filed under: ${recorded.text}`)
  assert.doesNotMatch(recorded.text, /#21\b/, 'not under the issue its brief names')
  const decisions = JSON.parse(readFileSync(stateFile(box, '19'), 'utf8')).decisions.map((entry) => entry.text)
  assert.deepEqual(decisions, [DECIDED_19, 'Round the total half up'], 'the state of task 19 holds it')
  assert.equal(readFileSync(stateFile(box, '21'), 'utf8'), state21, 'the state of issue 21 is as it was')

  // The tools do read the brief's line: with no record of the checkout, the line names the task.
  rmSync(checkoutFile(box, repo))
  const unfiled = callTool(box, repo, 'record', { kind: 'decision', text: 'Keep the total in cents' }, { sessionId: builder.sessionId, transcriptPath: transcriptOf(box, builder.sessionId), agentId: sub.agentId, agentType: 'general-purpose', env: PATIENT })
  assert.match(unfiled.text, /issue #21\b/, `with no record, the same subagent records under the issue its brief names: ${unfiled.text}`)
})

test("a person can rely on a subagent briefed for another issue in a checkout filed under a task being handed the state its work is recorded under: the checkout's task's state, with one line saying so, and never the other issue's", (t) => {
  const { box, repo, builder } = twoStates(t)
  const transcriptPath = transcriptOf(box, builder.sessionId)

  const launched = runHook(box, { session_id: builder.sessionId, transcript_path: transcriptPath, cwd: repo, prompt_id: 'prompt-1', permission_mode: 'bypassPermissions', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: 'delegate', prompt: 'HARNESS-TASK shop#21\nfix the total', subagent_type: 'general-purpose' }, tool_use_id: 'toolu_agent_line_21' }, { hook: STATE_HOOK, env: PATIENT })
  assert.equal(launched.status, 0, launched.stderr)
  const started = runHook(box, { session_id: builder.sessionId, transcript_path: transcriptPath, cwd: repo, prompt_id: 'prompt-1', agent_id: 'a21b2c3d4e5f6071', agent_type: 'general-purpose', hook_event_name: 'SubagentStart' }, { hook: STATE_HOOK, env: PATIENT })
  assert.equal(started.status, 0, started.stderr)
  const handed = started.stdout ? JSON.parse(started.stdout).hookSpecificOutput.additionalContext : ''

  assert.ok(!handed.includes(DECIDED_21), `the subagent is never handed the state of the issue its brief names: ${handed}`)
  assert.ok(handed.includes(DECIDED_19), `it is handed the state of the task its work is recorded under: ${handed}`)
  assert.match(handed, /^Task: issue #19 /m, 'that is task 19')
  const [first] = handed.split('\n')
  assert.ok(first.includes('HARNESS-TASK shop#21'), `its first line names the brief's line: ${first}`)
  assert.match(first, /filed under issue #19\b/, `says the checkout is filed under issue #19: ${first}`)
  assert.match(first, /recorded under issue #19\b/, `and that its work is recorded under issue #19: ${first}`)
})

test("a person can rely on a subagent briefed for another issue in a checkout whose task has no state yet still being told where its work is recorded: one line names both tasks, and it is not handed the other issue's state", (t) => {
  const { box, repo, builder } = built(t)
  const other = worktree(box, repo, 21, 'next')
  recordState(box, other, 'decision', DECIDED_21)
  assert.equal(existsSync(stateFile(box, '19')), false, 'task 19 has no state yet')
  const transcriptPath = transcriptOf(box, builder.sessionId)

  const launched = runHook(box, { session_id: builder.sessionId, transcript_path: transcriptPath, cwd: repo, prompt_id: 'prompt-1', permission_mode: 'bypassPermissions', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: 'delegate', prompt: 'HARNESS-TASK shop#21\nfix the total', subagent_type: 'general-purpose' }, tool_use_id: 'toolu_agent_line_21_none' }, { hook: STATE_HOOK, env: PATIENT })
  assert.equal(launched.status, 0, launched.stderr)
  const started = runHook(box, { session_id: builder.sessionId, transcript_path: transcriptPath, cwd: repo, prompt_id: 'prompt-1', agent_id: 'a21b2c3d4e5f6072', agent_type: 'general-purpose', hook_event_name: 'SubagentStart' }, { hook: STATE_HOOK, env: PATIENT })
  assert.equal(started.status, 0, started.stderr)
  const handed = started.stdout ? JSON.parse(started.stdout).hookSpecificOutput.additionalContext : ''

  assert.ok(!handed.includes(DECIDED_21), `it is not handed the state of the issue its brief names: ${handed}`)
  assert.ok(handed.includes('HARNESS-TASK shop#21'), `it is told its brief names the line: ${handed}`)
  assert.match(handed, /filed under issue #19\b/, `that the checkout is filed under issue #19: ${handed}`)
  assert.match(handed, /recorded under issue #19\b/, `and that its work is recorded under issue #19: ${handed}`)
})
