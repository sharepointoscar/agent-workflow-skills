/**
 * #10 · [Task] A new session inherits the state of the task, not a retelling.
 *
 * Ruling of 2026-11-11: a subagent whose brief starts with a `HARNESS-TASK`
 * line is handed that task's state when it starts.
 *
 * Seen live on Claude Code 2.1.311 (2026-11-11, two general-purpose subagents
 * launched in one message on two different lines): `SubagentStart` carries
 * `session_id`, `transcript_path`, `cwd`, `prompt_id`, `agent_id` and
 * `agent_type`, and no brief and no `tool_use_id`; `prompt_id` is the person's
 * prompt, the same for both. The brief is in the `PreToolUse` hook of the
 * `Agent` call (`tool_input.prompt`, `tool_input.subagent_type`), which fired
 * each time about 45 ms before its own `SubagentStart` and after the previous
 * one. The `additionalContext` of `SubagentStart` reaches the subagent.
 *
 * So the hook keeps the line of each `Agent` call's brief, and a subagent that
 * starts is paired with the newest one of its session and type. The hooks run
 * here as the child processes Claude Code starts, in a real repository.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { recordState, runHook } from './helpers/state-server.mjs'

const SESSION = '99999999-aaaa-4bbb-8ccc-dddddddddddd'
let calls = 0

/** A checkout of acme/shop on GitHub, with a state recorded for issue 41 and one for issue 42. */
function shop(box) {
  const repo = box.repo('shop', 'feat/42-fix-total')
  box.git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git')
  recordState(box, repo, 'step', 'Fixing the total on the receipt')
  box.git(repo, 'checkout', '-q', '-b', 'feat/41-rename-receipt')
  recordState(box, repo, 'step', 'Renaming the receipt command')
  return repo
}

const transcriptPath = (box, session = SESSION) => join(box.projects, 'project', `${session}.jsonl`)

/** The session's agent calls the Agent tool with `brief`: the hook that runs before it, which says nothing. */
function launch(box, cwd, brief, type = 'general-purpose', session = SESSION) {
  const toolInput = { description: 'delegate', prompt: brief }
  if (type) toolInput.subagent_type = type
  const run = runHook(box, { session_id: session, transcript_path: transcriptPath(box, session), cwd, prompt_id: 'prompt-1', permission_mode: 'bypassPermissions', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: toolInput, tool_use_id: `toolu_agent_${++calls}` })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stdout, '', 'the hook before an Agent call never decides whether it may go ahead')
}

/** A subagent starts: what the hook hands it, or `null` for nothing. */
function starts(box, cwd, agentId, type = 'general-purpose', session = SESSION) {
  const run = runHook(box, { session_id: session, transcript_path: transcriptPath(box, session), cwd, prompt_id: 'prompt-1', agent_id: agentId, agent_type: type, hook_event_name: 'SubagentStart' })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stderr, '')
  if (!run.stdout) return null
  const out = JSON.parse(run.stdout)
  assert.deepEqual(Object.keys(out.hookSpecificOutput), ['hookEventName', 'additionalContext'])
  assert.equal(out.hookSpecificOutput.hookEventName, 'SubagentStart')
  return out.hookSpecificOutput.additionalContext
}

test("a subagent whose brief starts with a HARNESS-TASK line is handed that task's state when it starts, with the line it was handed it for", (t) => {
  const box = sandbox(t)
  const repo = shop(box)

  launch(box, repo, 'HARNESS-TASK acme/shop#42\nFix the rounding of the total.')
  const context = starts(box, repo, 'a1111111111111111')

  assert.ok(context, 'the subagent is handed the state')
  assert.match(context, /^This subagent's brief starts with `HARNESS-TASK acme\/shop#42`, so it is handed the recorded state of that task\.\n/)
  assert.match(context, /^Task: issue #42 /m)
  assert.match(context, /^Current step \(set .+\): Fixing the total on the receipt$/m)
  assert.ok(!context.includes('Renaming the receipt command'), "not the state of the session's own branch")
  assert.ok(context.length <= 10000, 'short enough that Claude Code hands it over whole')

  // A brief with no line is handed nothing, as before the ruling.
  launch(box, repo, 'Read the README and say what it covers.')
  assert.equal(starts(box, repo, 'a2222222222222222'), null)
  assert.deepEqual(box.files().filter((file) => !file.startsWith('state/')), [], 'what was kept of the briefs is used up')
})

test('a subagent is handed the state of its own brief even when an Agent call before it never started a subagent', (t) => {
  // The case that decides how a subagent is paired with a brief: an Agent call
  // the person rejects, or another hook refuses, runs the hook before it and
  // never starts a subagent. Taken in the order kept, every later subagent
  // would be handed the brief before its own; the newest is its own.
  const box = sandbox(t)
  const repo = shop(box)

  launch(box, repo, 'HARNESS-TASK acme/shop#41\nRename the command.') // rejected: no subagent starts
  launch(box, repo, 'HARNESS-TASK acme/shop#42\nFix the rounding of the total.')
  assert.match(starts(box, repo, 'a3333333333333333'), /^This subagent's brief starts with `HARNESS-TASK acme\/shop#42`/)

  launch(box, repo, 'Read the README and say what it covers.')
  assert.equal(starts(box, repo, 'a4444444444444444'), null, "a brief with no line is not handed the rejected call's task")

  // A brief for another type of subagent is not taken for this one's.
  launch(box, repo, 'HARNESS-TASK acme/shop#42\nFix the rounding of the total.', 'general-purpose')
  launch(box, repo, 'HARNESS-TASK acme/shop#41\nLook through the receipt code.', 'Explore')
  assert.match(starts(box, repo, 'a5555555555555555', 'general-purpose'), /`HARNESS-TASK acme\/shop#42`/)
  assert.match(starts(box, repo, 'a6666666666666666', 'Explore'), /`HARNESS-TASK acme\/shop#41`/)
})

test('a subagent briefed on a task with no state yet is handed nothing, and the hook is wired for every Agent call and every subagent start', (t) => {
  const box = sandbox(t)
  const repo = shop(box)
  launch(box, repo, 'HARNESS-TASK acme/shop#43\nStart the refund screen.')
  assert.equal(starts(box, repo, 'a7777777777777777'), null)

  const hooks = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks
  const runsState = (group) => group.hooks.some((handler) => (handler.args ?? []).includes('${CLAUDE_PLUGIN_ROOT}/hooks/state.mjs'))
  const matches = (group, tool) => new RegExp(`^(?:${group.matcher})$`).test(tool)
  const beforeAgent = (hooks.PreToolUse ?? []).filter(runsState).filter((group) => matches(group, 'Agent'))
  assert.equal(beforeAgent.length, 1, 'the state hook runs before every Agent call')
  assert.notEqual(beforeAgent[0].hooks[0].async, true, 'the brief must be kept before the subagent starts')
  const onStart = (hooks.SubagentStart ?? []).filter(runsState)
  assert.equal(onStart.length, 1, 'and when every subagent starts')
  assert.equal(onStart[0].matcher ?? null, null, 'whatever its type')
  assert.notEqual(onStart[0].hooks[0].async, true, 'the state must be there before the subagent begins')
})

test('a subagent is handed the state its own session briefed it on, never that of a brief another session wrote at the same moment', (t) => {
  // Independent QA, 2026-11-11. A person with two sessions open in one
  // repository, each delegating: the briefs of both are kept in one harness
  // home, and each session's subagent starts a moment after its own brief
  // and, as likely as not, after the other session's. Paired with the newest
  // brief of any session, a subagent would be handed the state of a task
  // nobody briefed it on.
  const box = sandbox(t)
  const repo = shop(box)
  const OTHER = 'eeeeeeee-ffff-4000-8111-222222222222'
  const type = 'general-purpose'

  // Each session briefs a subagent on its own task; the other session's brief is the newer.
  launch(box, repo, 'HARNESS-TASK acme/shop#42\nFix the rounding of the total.', type, SESSION)
  launch(box, repo, 'HARNESS-TASK acme/shop#41\nRename the command.', type, OTHER)
  const first = starts(box, repo, 'b1111111111111111', type, SESSION)
  assert.match(first, /^This subagent's brief starts with `HARNESS-TASK acme\/shop#42`/, "the first session's subagent is handed its own task")
  assert.ok(!first.includes('Renaming the receipt command'), "and nothing of the other session's")
  const second = starts(box, repo, 'b2222222222222222', type, OTHER)
  assert.match(second, /^This subagent's brief starts with `HARNESS-TASK acme\/shop#41`/, "the other session's subagent is handed its own task too")
  assert.ok(!second.includes('Fixing the total on the receipt'))

  // One session briefs a subagent on no task; the other session's brief, on a task, is the newer.
  launch(box, repo, 'Read the README and say what it covers.', type, OTHER)
  launch(box, repo, 'HARNESS-TASK acme/shop#42\nFix the rounding of the total.', type, SESSION)
  assert.equal(starts(box, repo, 'b3333333333333333', type, OTHER), null, "a subagent briefed on no task is not handed the task of another session's brief")
  assert.match(starts(box, repo, 'b4444444444444444', type, SESSION), /`HARNESS-TASK acme\/shop#42`/, 'which is still there for the subagent it was written for')

  // A session that briefed nobody has nothing to hand a subagent, whatever another session keeps.
  launch(box, repo, 'HARNESS-TASK acme/shop#41\nRename the command.', type, OTHER)
  assert.equal(starts(box, repo, 'b5555555555555555', type, SESSION), null)
  assert.match(starts(box, repo, 'b6666666666666666', type, OTHER), /`HARNESS-TASK acme\/shop#41`/)

  assert.deepEqual(box.files().filter((file) => !file.startsWith('state/')), [], 'what was kept of the briefs of both sessions is used up')
})
