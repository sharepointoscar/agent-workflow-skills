/**
 * The rounds hook and the build and QA rounds of a task, for the tests of
 * #19 · [Task] A task goes to a person after a fixed number of build and QA
 * rounds: a person is handed a task the builder and QA cannot get to pass
 * after a fixed number of rounds, instead of the two going back and forth
 * without end.
 *
 * A round is QA recording a fail for an agreed check, through the check
 * server's `verify` tool, and the builder changing the work after it. QA is
 * an agent of another session that made no edit: the check server refuses a
 * result from the agent that built the work.
 *
 * An edit is made the way Claude Code makes it: the rounds hook runs first
 * with the call's `tool_use_id`, and only then is the file written and the
 * call put in the agent's transcript, with the `permissionDecision` that says
 * who let it through. A held edit that a person approved is written with a
 * person's approval of that one call; one held with nobody there, or that a
 * person declined, is written as refused and changes nothing on disk. Nothing
 * is mocked.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { stopPayload, subagentStopPayload, sandbox } from './sandbox.mjs'
import { preToolUsePayload } from './state-server.mjs'
import { CONTRACT, DECIDED, OTHER_SESSION, Work, agreedCheck, transcriptOf } from './check.mjs'
import { sandboxedHook, writeRootFile } from '../root-owned.mjs'

/**
 * The rounds hook as the tests start it: the function `hooks/rounds.mjs`
 * calls, with the root-owned settings file looked for in the sandbox
 * (`test/root-owned.mjs`). `rounds-wiring.test.mjs` starts the script itself.
 */
export const ROUNDS_HOOK = sandboxedHook('rounds', ['lib', 'rounds-hook.mjs'], 'roundsHook')
/** The session QA works in. It made no edit, so the check server takes its results. */
export const QA_SESSION = OTHER_SESSION
/** A session that starts on the task after the limit was reached. */
export const LATER_SESSION = '99999999-1111-4222-8333-444444444444'
export const BRANCH = 'feat/19-rounds'
export const TASK = '19'
export const REPO = 'shop'
/** What QA found each time it failed the work, in the order it found it. */
export const FAILURES = ['the total reads 0.00 with two items in the basket', 'the total counts the first item twice', 'the total is rounded down to a whole number']

const PATIENT = { HARNESS_GIT_TIMEOUT_MS: '60000' }
let serial = 0

/** Run the rounds hook the way Claude Code does: the payload on stdin. */
export function runRoundsHook(box, payload) {
  const run = spawnSync(process.execPath, [ROUNDS_HOOK], { input: JSON.stringify(payload), env: { ...box.env, ...PATIENT }, encoding: 'utf8', cwd: payload.cwd && existsSync(payload.cwd) ? payload.cwd : box.root })
  assert.equal(run.status, 0, `the rounds hook exits 0 whatever it decides; stderr: ${run.stderr}`)
  const answer = run.stdout ? JSON.parse(run.stdout) : null
  const decided = answer?.hookSpecificOutput?.permissionDecision ?? null
  const reason = answer?.hookSpecificOutput?.permissionDecisionReason ?? null
  return {
    answer,
    held: decided === 'ask' ? reason : null,
    denied: decided === 'deny' ? reason : null,
    sentBack: answer?.decision === 'block' ? answer.reason : null,
    toldPerson: answer?.systemMessage ?? null,
  }
}

/** The lines the rounds hook wrote to the error log: a hook that broke lets everything through, so a test must see that it did not. */
export function roundsErrors(box) {
  const file = join(box.harnessHome, 'logs', 'errors.log')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.hook === 'rounds')
}

/** The payload of a tool call of `tool` with `args` by the agent of `work`, made before it runs. */
export function callPayload(box, work, tool, args, toolUseId = `toolu_rounds_${process.pid}_${++serial}`) {
  return preToolUsePayload({ cwd: work.repo, tool, args, toolUseId, sessionId: work.sessionId, transcriptPath: transcriptOf(box, work.sessionId), agentId: work.agentId, agentType: work.agentId ? work.agentType : null })
}

/**
 * Put a call of a file tool into the transcript of the agent of `work`, in
 * the shape `Work.edit()` gives an Edit: the `tool_use`, then the line of its
 * result with `decided` as `permissionDecision`. `ran` is whether Claude Code
 * made the call; one it did not make is written as refused.
 */
function recordFileCall(box, work, { toolUseId, tool, input, path, ran, decided }) {
  box.clock = Math.max(box.clock ?? 0, work.t.clock, Date.now()) + 1000
  // The branch the agent's transcript records now: a test that renames the branch or detaches HEAD sets it, as Claude Code records it.
  const line = (at) => ({ parentUuid: null, isSidechain: work.agentId !== null, uuid: `uuid_rounds_${process.pid}_${++serial}`, timestamp: new Date(at).toISOString(), userType: 'external', entrypoint: 'sdk-cli', cwd: work.repo, sessionId: work.sessionId, version: '2.1.311', gitBranch: work.t.branch, ...(work.agentId ? { agentId: work.agentId } : {}) })
  const call = { ...line(box.clock), type: 'assistant', message: { role: 'assistant', type: 'message', content: [{ type: 'tool_use', id: toolUseId, name: tool, input, caller: { type: 'direct' } }], stop_reason: 'tool_use' } }
  box.clock += 1000
  const said = ran ? `The file ${path} has been updated.` : "The user doesn't want to proceed with this tool use. The tool use was rejected."
  const result = {
    ...line(box.clock),
    type: 'user',
    message: { role: 'user', content: [{ tool_use_id: toolUseId, type: 'tool_result', content: said, ...(ran ? {} : { is_error: true }) }] },
    toolUseResult: ran ? { filePath: path, oldString: 'before', newString: 'after' } : 'User rejected tool use',
    ...(ran ? {} : { toolDenialKind: 'user-rejected' }),
    sourceToolAssistantUUID: call.uuid,
    ...(decided ? { permissionDecision: decided } : {}),
  }
  mkdirSync(dirname(work.path), { recursive: true })
  appendFileSync(work.path, `${JSON.stringify(call)}\n${JSON.stringify(result)}\n`)
}

/**
 * An edit of `file` (a path from the top of the repository, or an absolute
 * one) with the Edit tool, by the agent of `work`. `person` is what the
 * person does when the hook holds it: `'approves'`, `'declines'`, or
 * `'absent'` for a run with nobody there. `decided` puts another
 * `permissionDecision` on a held edit that went ahead. Returns what the hook
 * answered, the call's id, and whether the edit was made.
 */
export function edit(box, work, file, { person = 'approves', decided, text = `${Date.now()}-${++serial}\n` } = {}) {
  const path = file.startsWith('/') ? file : join(work.repo, file)
  const input = { file_path: path, old_string: 'before', new_string: 'after' }
  const payload = callPayload(box, work, 'Edit', input)
  const before = runRoundsHook(box, payload)
  const asked = before.held !== null
  const ran = before.denied === null && (!asked || person === 'approves')
  if (ran) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  let decision = DECIDED.MODE
  if (asked) decision = person === 'approves' ? (decided ?? DECIDED.PERSON_ONCE) : person === 'declines' ? DECIDED.PERSON_REFUSED : DECIDED.NOBODY
  recordFileCall(box, work, { toolUseId: payload.tool_use_id, tool: 'Edit', input, path, ran, decided: decision })
  return { ...before, toolUseId: payload.tool_use_id, ran }
}

/** What the rounds hook answers before a Bash command of the agent of `work`. Nothing is run. */
export function beforeBash(box, work, command) {
  return runRoundsHook(box, callPayload(box, work, 'Bash', { command, description: 'run a command' }))
}

/** What the rounds hook answers before a call of a file tool that names `path`. Nothing is written. */
export function beforeFileTool(box, work, tool, path) {
  const name = tool === 'NotebookEdit' ? 'notebook_path' : 'file_path'
  return runRoundsHook(box, callPayload(box, work, tool, { [name]: path, content: '{}', old_string: 'a', new_string: 'b' }))
}

/**
 * A change made by a shell command, as a script or `sed -i` makes it: the
 * rounds hook runs before the command, the command is put in the transcript,
 * and `file` of the repository is rewritten.
 */
export function shellChange(box, work, file, command = 'node scripts/fix-total.mjs') {
  const before = beforeBash(box, work, command)
  work.run(command)
  work.write(file)
  return before
}

/** End the turn of the agent of `work` and return what the rounds hook answered. */
export function stop(box, work, { again = false } = {}) {
  const main = transcriptOf(box, work.sessionId)
  const payload = work.agentId
    ? subagentStopPayload({ sessionId: work.sessionId, transcriptPath: main, agentTranscriptPath: work.path, cwd: work.repo, agentId: work.agentId, agentType: work.agentType, lastMessage: 'done' })
    : stopPayload({ sessionId: work.sessionId, transcriptPath: main, cwd: work.repo, lastMessage: 'done' })
  payload.stop_hook_active = again
  return runRoundsHook(box, payload)
}

/** QA runs the check and records a fail for it, with what it found as the note. */
export function qaFails(qa, note, check = 'total-shown') {
  qa.run('node scripts/open-basket.mjs --items 2', { ok: false, result: 'total 0.00' })
  const recorded = qa.call('verify', { check, result: 'fail', evidence: qa.lastCall, note })
  assert.equal(recorded.isError, false, `QA's fail was recorded: ${recorded.text}`)
}

/** QA runs every agreed check and records a pass for each. */
export function qaPasses(qa) {
  for (const check of CONTRACT.checks) {
    qa.run(`node scripts/check.mjs ${check.id}`, { result: 'as required' })
    const recorded = qa.call('verify', { check: check.id, result: 'pass', evidence: qa.lastCall })
    assert.equal(recorded.isError, false, `QA's pass was recorded: ${recorded.text}`)
  }
}

/** The file the rounds of the task are kept in. */
export const roundsFile = (box, repo = REPO, task = TASK) => join(box.harnessHome, 'rounds', repo, `${task}.json`)
export const readRounds = (box, repo = REPO, task = TASK) => JSON.parse(readFileSync(roundsFile(box, repo, task), 'utf8'))

/**
 * A repository whose check is agreed and whose builder built the work and
 * committed it. `settings` is written to the repository's
 * `.claude/harness.json` and committed with the work, so it is not a change
 * after QA's first fail; `person` is written to the person-wide settings in
 * the harness home; `root` is written to the root-owned settings file where
 * the hook as the tests start it looks for it.
 */
export function built(t, { settings = null, person = null, root = null } = {}) {
  const box = sandbox(t)
  const repo = box.repo(REPO, BRANCH)
  if (root) writeRootFile(box, root)
  if (settings) {
    mkdirSync(join(repo, '.claude'), { recursive: true })
    writeFileSync(join(repo, '.claude', 'harness.json'), `${JSON.stringify(settings)}\n`)
  }
  if (person) {
    mkdirSync(box.harnessHome, { recursive: true })
    writeFileSync(join(box.harnessHome, 'config.json'), `${JSON.stringify(person)}\n`)
  }
  agreedCheck(box, repo)
  const builder = new Work(box, repo, { branch: BRANCH })
  builder.run(CONTRACT.test_command, { ok: false })
  assert.equal(edit(box, builder, 'src/total.mjs').held, null, 'the build itself is no repair: nothing has failed QA yet')
  builder.run(CONTRACT.test_command).run(CONTRACT.suite_command)
  builder.commit()
  const qa = new Work(box, repo, { sessionId: QA_SESSION, branch: BRANCH, prompt: 'verify the agreed checks' })
  return { box, repo, builder, qa }
}

/** One round: QA fails the work with `note`, and the builder repairs it and commits. The repair must not be held. */
export function round(box, builder, qa, note) {
  qaFails(qa, note)
  const repaired = edit(box, builder, 'src/total.mjs')
  assert.equal(repaired.held, null, `a repair within the limit goes ahead: ${repaired.held}`)
  builder.commit()
  return repaired
}

/**
 * A task at the limit of two rounds: QA failed the work and the builder
 * repaired it twice, and QA has just failed it a third time. The next repair
 * would be the third round.
 */
export function atTheLimit(t, options = {}) {
  const work = built(t, options)
  round(work.box, work.builder, work.qa, FAILURES[0])
  round(work.box, work.builder, work.qa, FAILURES[1])
  qaFails(work.qa, FAILURES[2])
  return work
}
