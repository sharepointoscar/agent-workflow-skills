/**
 * #20 · [Task] A checkout keeps the task it was filed under, whatever its
 * branch is renamed to: a person can trust that a task's limits and records
 * follow the work, not its label.
 *
 * The orchestrator's ruling on the QA escalation: a record of a checkout that
 * cannot be read names no task for the check and the state either. They took
 * the task from the branch instead, so a renamed branch, or a HARNESS-TASK
 * line, was shown and recorded under another task while the rounds hook held
 * the same checkout's changes. Now they refuse, naming the file, as the
 * rounds hook holds.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { OTHER_SESSION, Work, agreedCheck, checkFile, transcriptOf } from './helpers/check.mjs'
import { checkoutFile } from './helpers/checkout.mjs'
import { callGraph, editPayload, graphFile, node, tryEdit, verified, worktree } from './helpers/graph.mjs'
import { BRANCH, beforeBash, built, roundsFile, runRoundsHook } from './helpers/rounds.mjs'
import { sandbox } from './helpers/sandbox.mjs'
import { STATE_HOOK, callTool, recordState, runHook } from './helpers/state-server.mjs'

const DAMAGED = 'not json\n'
const DECIDED_21 = 'Task 21 keeps the total in cents'
const LINE_SESSION = '99999999-1111-4222-8333-444444444444'

const stateFile = (box, task) => join(box.harnessHome, 'state', 'shop', `${task}.json`)

/**
 * The built task 19, with issue 21 worked on in a worktree of its own: it has
 * an agreed check and a recorded decision. Then the record of task 19's
 * checkout is damaged. `rename` also renames its branch for issue 21.
 */
function damaged(t, { rename = false } = {}) {
  const { box, repo, builder } = built(t)
  const other = worktree(box, repo, 21, 'next')
  agreedCheck(box, other, undefined, { sessionId: OTHER_SESSION })
  recordState(box, other, 'decision', DECIDED_21)
  assert.ok(existsSync(checkFile(box, 'shop', '21')) && existsSync(stateFile(box, '21')), 'issue 21 has a check and a state of its own')
  const state21 = readFileSync(stateFile(box, '21'), 'utf8')
  const file = checkoutFile(box, repo)
  assert.ok(existsSync(file), 'the build filed the checkout under task 19')
  writeFileSync(file, DAMAGED)
  if (rename) {
    box.git(repo, 'branch', '-m', 'fix/21-take-over')
    builder.t.branch = 'fix/21-take-over'
  }
  return { box, repo, builder, file, state21 }
}

/** What a session that starts in `cwd` with the transcript of `sessionId` is handed, or `null` for nothing. */
function startedIn(box, cwd, sessionId) {
  const run = runHook(box, { session_id: sessionId, transcript_path: transcriptOf(box, sessionId), cwd, hook_event_name: 'SessionStart', source: 'startup', model: 'claude-test-model-1' }, { hook: STATE_HOOK, env: { HARNESS_GIT_TIMEOUT_MS: '60000' } })
  assert.equal(run.status, 0, run.stderr)
  return run.stdout ? JSON.parse(run.stdout).hookSpecificOutput.additionalContext : null
}

test("a person can rely on a renamed branch not making a checkout whose record cannot be read another task's for the check: the check tool refuses and a turn reporting done is sent back, both naming the file", (t) => {
  const { box, repo, builder, file } = damaged(t, { rename: true })

  const shown = builder.call('show')
  assert.equal(shown.isError, true, `the check of the task the new branch names is not shown: ${shown.text}`)
  assert.match(shown.text, /cannot be read/, 'it says the record cannot be read')
  assert.ok(shown.text.includes(basename(file)), `and names the file: ${shown.text}`)
  assert.doesNotMatch(shown.text, /#21/, 'and nothing of issue 21 is shown')

  const ended = builder.stop('Done.')
  assert.ok(ended.sentBack, 'a turn that reports the task done is sent back')
  assert.ok(ended.sentBack.includes(basename(file)), `naming the file: ${ended.sentBack}`)
  assert.doesNotMatch(ended.sentBack, /#21/, 'not held to the check of issue 21')
  const again = builder.stop('Done.', { again: true })
  assert.ok(again.toldPerson?.includes(basename(file)), `and when it ends anyway the person is told, naming the file: ${again.toldPerson}`)

  assert.equal(beforeBash(box, builder, 'git status').held, null, 'a command that only reads is not held')
  assert.equal(existsSync(roundsFile(box, 'shop', '21')), false, 'and no round count is started for issue 21')
  assert.equal(readFileSync(file, 'utf8'), DAMAGED, 'the file is left as it is')
})

test("a person can rely on a renamed branch not making a checkout whose record cannot be read another task's for the state: nothing is recorded under any task, naming the file, and a new session there is not handed that task's state", (t) => {
  const { box, repo, builder, file, state21 } = damaged(t, { rename: true })

  const recorded = callTool(box, repo, 'record', { kind: 'decision', text: 'Filed under issue 21 now' })
  assert.equal(recorded.isError, true, `nothing is recorded: ${recorded.text}`)
  assert.ok(recorded.text.includes(basename(file)), `the refusal names the file: ${recorded.text}`)
  assert.equal(readFileSync(stateFile(box, '21'), 'utf8'), state21, 'the state of issue 21 is as it was')
  assert.equal(existsSync(stateFile(box, '19')), false, 'and nothing is recorded under task 19 either')

  const handed = startedIn(box, repo, builder.sessionId) ?? ''
  assert.ok(!handed.includes(DECIDED_21), `a new session in the checkout is not handed the state of issue 21: ${handed}`)
  assert.doesNotMatch(handed, /#21/, 'nor told of its check')
  assert.equal(readFileSync(file, 'utf8'), DAMAGED, 'the file is left as it is')
})

test("a person can rely on a HARNESS-TASK line not making a checkout whose record cannot be read the line's task: the check and the state refuse, naming the file", (t) => {
  const { box, repo, file, state21 } = damaged(t)
  const lined = new Work(box, repo, { sessionId: LINE_SESSION, branch: BRANCH, prompt: 'HARNESS-TASK shop#21\nfix the total' })

  const shown = lined.call('show')
  assert.equal(shown.isError, true, `the check of the task the line names is not shown: ${shown.text}`)
  assert.ok(shown.text.includes(basename(file)), `the refusal names the file: ${shown.text}`)

  const recorded = callTool(box, repo, 'record', { kind: 'decision', text: 'Filed under issue 21 now' }, { sessionId: LINE_SESSION, transcriptPath: transcriptOf(box, LINE_SESSION) })
  assert.equal(recorded.isError, true, `nothing is recorded: ${recorded.text}`)
  assert.ok(recorded.text.includes(basename(file)), `the refusal names the file: ${recorded.text}`)
  assert.equal(readFileSync(stateFile(box, '21'), 'utf8'), state21, 'the state of issue 21 is as it was')

  const handed = startedIn(box, repo, LINE_SESSION) ?? ''
  assert.ok(!handed.includes(DECIDED_21), `a session whose line names issue 21 is not handed its state there: ${handed}`)
  assert.equal(readFileSync(file, 'utf8'), DAMAGED, 'the file is left as it is')
})

test("a person can rely on a renamed branch not making a checkout whose record cannot be read another task's for the task graph: the graph tools refuse, naming the file, and no graph is declared under any task", (t) => {
  const { box, repo, file } = damaged(t, { rename: true })

  const declared = callGraph(box, repo, 'declare', { nodes: [node(21, 'total')] })
  assert.equal(declared.isError, true, `no graph is declared for the task the new branch names: ${declared.text}`)
  assert.match(declared.text, /cannot be read/, 'it says the record cannot be read')
  assert.ok(declared.text.includes(basename(file)), `and names the file: ${declared.text}`)
  assert.equal(existsSync(graphFile(box, 'shop', '21')), false, 'no graph is kept for issue 21')
  assert.equal(existsSync(graphFile(box, 'shop', '19')), false, 'nor for task 19')

  const shown = callGraph(box, repo, 'show')
  assert.equal(shown.isError, true, `no graph is shown for the task the new branch names: ${shown.text}`)
  assert.ok(shown.text.includes(basename(file)), `the refusal names the file: ${shown.text}`)
  assert.doesNotMatch(shown.text, /#21/, 'and nothing of issue 21 is shown')
  assert.equal(readFileSync(file, 'utf8'), DAMAGED, 'the file is left as it is')
})

test("a person can rely on a session that starts in a checkout whose record cannot be read being told so: it is told the file cannot be read and that a person puts it right, whether its branch or a HARNESS-TASK line names another task", (t) => {
  const { box, repo, builder, file } = damaged(t, { rename: true })
  const lined = new Work(box, repo, { sessionId: LINE_SESSION, branch: 'fix/21-take-over', prompt: 'HARNESS-TASK shop#21\nfix the total' })

  for (const [what, sessionId] of [['renamed branch', builder.sessionId], ['HARNESS-TASK line', lined.sessionId]]) {
    const handed = startedIn(box, repo, sessionId)
    assert.ok(handed, `a session started under a ${what} is not handed nothing`)
    assert.match(handed, /cannot be read/, `it is told the record cannot be read: ${handed}`)
    assert.ok(handed.includes(basename(file)), `naming the file: ${handed}`)
    assert.match(handed, /person/, `and that a person puts it right: ${handed}`)
    assert.ok(!handed.includes(DECIDED_21), `and it is not handed the state of issue 21: ${handed}`)
  }
  assert.equal(readFileSync(file, 'utf8'), DAMAGED, 'the file is left as it is')
})

/** A task graph of `issues`, each node started in a worktree of its own that its first change filed under its issue. */
function running(t, issues) {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  const names = { 13: 'total', 14: 'basket' }
  assert.equal(callGraph(box, repo, 'declare', { nodes: issues.map((issue) => node(issue, names[issue])) }).isError, false)
  const dirs = {}
  for (const issue of issues) {
    dirs[issue] = worktree(box, repo, issue)
    assert.equal(callGraph(box, repo, 'start', { node: issue }).isError, false)
    const path = join(dirs[issue], 'src', names[issue], 'index.mjs')
    assert.equal(runRoundsHook(box, editPayload(box, { cwd: dirs[issue], path })).held, null)
    assert.ok(existsSync(checkoutFile(box, dirs[issue])), `the first change filed the worktree under issue ${issue}`)
  }
  return { box, repo, dirs }
}

test("a person can rely on the task graph not reading a task's work in a checkout whose record cannot be read: its pass is refused, naming the file, and the task is still running", (t) => {
  const { box, repo, dirs } = running(t, [13])
  verified(box, dirs[13], 'total')
  const file = checkoutFile(box, dirs[13])
  writeFileSync(file, DAMAGED)

  const passed = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(passed.isError, true, `the work is not read in a checkout taken by its branch: ${passed.text}`)
  assert.match(passed.text, /cannot be read/, 'it says the record cannot be read')
  assert.ok(passed.text.includes(basename(file)), `and names the file: ${passed.text}`)
  assert.match(passed.text, /person/, `and that a person puts it right: ${passed.text}`)
  const shown = callGraph(box, repo, 'show', {}).text
  assert.match(shown, /#13 · "The total is shown": running/, `nothing was recorded: ${shown}`)
  assert.equal(readFileSync(file, 'utf8'), DAMAGED, 'the file is left as it is')
})

test("a person can trust that a running task's files are not changed from a checkout whose record cannot be read: a branch renamed for the running task's issue does not make it that task's, and the edit is refused, naming the file", (t) => {
  const { box, dirs } = running(t, [13, 14])
  const file = checkoutFile(box, dirs[14])
  writeFileSync(file, DAMAGED)
  box.git(dirs[14], 'branch', '-m', 'fix/13-take-over')

  const taken = tryEdit(box, { cwd: dirs[14], tool: 'Edit', path: join(dirs[14], 'src', 'total', 'index.mjs') })
  assert.equal(taken.status, 0, taken.stderr)
  assert.ok(taken.denied, `a branch named for issue 13 does not make a checkout whose record cannot be read #13's: ${taken.stdout}`)
  assert.match(taken.denied, /cannot be read/, 'it says the record cannot be read')
  assert.ok(taken.denied.includes(basename(file)), `and names the file: ${taken.denied}`)
  assert.match(taken.denied, /person/, `and that a person puts it right: ${taken.denied}`)
  assert.equal(readFileSync(file, 'utf8'), DAMAGED, 'the file is left as it is')
})

test("a person can rely on a passed task not being judged unchanged in a checkout whose record cannot be read: it needs review, naming the file, its files stay frozen, and once the file is removed it shows passed again with no rerun", (t) => {
  const { box, repo, dirs } = running(t, [13])
  verified(box, dirs[13], 'total')
  const passed = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(passed.isError, false, passed.text)
  const file = checkoutFile(box, dirs[13])
  writeFileSync(file, DAMAGED)

  const shown = callGraph(box, repo, 'show', {}).text
  assert.match(shown, /#13 · "The total is shown": needs_review/, `whether its files changed is not read in a checkout taken by its branch: ${shown}`)
  assert.match(shown, /cannot be read/, 'it says the record cannot be read')
  assert.ok(shown.includes(basename(file)), `and names the file: ${shown}`)

  const edited = tryEdit(box, { cwd: dirs[13], tool: 'Edit', path: join(dirs[13], 'src', 'total', 'index.mjs') })
  assert.equal(edited.status, 0, edited.stderr)
  assert.ok(edited.denied, 'its files stay frozen')
  assert.ok(edited.denied.includes(basename(file)), `and the refusal says why it needs review, naming the file: ${edited.denied}`)
  assert.equal(readFileSync(file, 'utf8'), DAMAGED, 'the file is left as it is')

  rmSync(file)
  assert.match(callGraph(box, repo, 'show', {}).text, /#13 · "The total is shown": passed/, 'once a person removes the file, it shows passed again, with no rerun')
})

test("a person can rely on a subagent briefed with a HARNESS-TASK line in a checkout whose record cannot be read not being handed the line's task's state: it is told the record cannot be read, naming the file, and that a person puts it right", (t) => {
  const { box, repo, file, state21 } = damaged(t)
  const transcriptPath = transcriptOf(box, LINE_SESSION)
  const env = { HARNESS_GIT_TIMEOUT_MS: '60000' }

  const launched = runHook(box, { session_id: LINE_SESSION, transcript_path: transcriptPath, cwd: repo, prompt_id: 'prompt-1', permission_mode: 'bypassPermissions', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: 'delegate', prompt: 'HARNESS-TASK shop#21\nfix the total', subagent_type: 'general-purpose' }, tool_use_id: 'toolu_agent_damaged_1' }, { hook: STATE_HOOK, env })
  assert.equal(launched.status, 0, launched.stderr)
  const started = runHook(box, { session_id: LINE_SESSION, transcript_path: transcriptPath, cwd: repo, prompt_id: 'prompt-1', agent_id: 'a1111111111111111', agent_type: 'general-purpose', hook_event_name: 'SubagentStart' }, { hook: STATE_HOOK, env })
  assert.equal(started.status, 0, started.stderr)

  const handed = started.stdout ? JSON.parse(started.stdout).hookSpecificOutput.additionalContext : ''
  assert.ok(!handed.includes(DECIDED_21), `the subagent is not handed the state of issue 21 there: ${handed}`)
  assert.match(handed, /cannot be read/, `it is told the record cannot be read: ${handed}`)
  assert.ok(handed.includes(basename(file)), `naming the file: ${handed}`)
  assert.match(handed, /person/, `and that a person puts it right: ${handed}`)
  assert.equal(readFileSync(stateFile(box, '21'), 'utf8'), state21, 'the state of issue 21 is as it was')
  assert.equal(readFileSync(file, 'utf8'), DAMAGED, 'the file is left as it is')
})

test("a person can rely on a HARNESS-TASK line that names a branch not checked out there not making a checkout whose record cannot be read that branch's task: the check and the state refuse, naming the file, and a session there is told so", (t) => {
  const { box, repo, file, state21 } = damaged(t)
  box.git(repo, 'branch', 'feat/21-later')

  // wt/21-next is checked out in issue 21's own worktree only, and feat/21-later nowhere.
  for (const [branch, sessionId] of [['wt/21-next', '99999999-1111-4222-8333-555555555555'], ['feat/21-later', '99999999-1111-4222-8333-666666666666']]) {
    const lined = new Work(box, repo, { sessionId, branch: BRANCH, prompt: `HARNESS-TASK shop@${branch}\nfix the total` })

    const shown = lined.call('show')
    assert.equal(shown.isError, true, `the check of the task ${branch} names is not shown: ${shown.text}`)
    assert.ok(shown.text.includes(basename(file)), `the refusal names the file: ${shown.text}`)
    assert.doesNotMatch(shown.text, /#21/, 'and nothing of issue 21 is shown')

    const recorded = callTool(box, repo, 'record', { kind: 'decision', text: `Filed under ${branch} now` }, { sessionId, transcriptPath: transcriptOf(box, sessionId) })
    assert.equal(recorded.isError, true, `nothing is recorded for ${branch}: ${recorded.text}`)
    assert.ok(recorded.text.includes(basename(file)), `the refusal names the file: ${recorded.text}`)
    assert.equal(readFileSync(stateFile(box, '21'), 'utf8'), state21, 'the state of issue 21 is as it was')

    const handed = startedIn(box, repo, sessionId) ?? ''
    assert.ok(!handed.includes(DECIDED_21), `a session whose line names ${branch} is not handed the state of issue 21 there: ${handed}`)
    assert.match(handed, /cannot be read/, `it is told the record cannot be read: ${handed}`)
    assert.ok(handed.includes(basename(file)), `naming the file: ${handed}`)
  }
  assert.equal(existsSync(stateFile(box, '19')), false, 'nothing is recorded under task 19 either')
  assert.equal(readFileSync(file, 'utf8'), DAMAGED, 'the file is left as it is')
})
