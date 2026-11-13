/**
 * The lessons tools, the lessons hook and the hooks a lesson's artifact
 * refuses through, for the tests of
 * #15 · [Task] Each lesson becomes a constraint on the layer that owns it —
 * when something goes wrong, a person records the lesson once, and the
 * system turns it into a constraint on the layer that owns it, so the same
 * class of failure is stopped by the system next time.
 *
 * A call of a lessons tool is made the way Claude Code makes it (seen live
 * on 2.1.311 for the state server, which is started the same way): the
 * plugin's `PreToolUse` hook runs first with the call's `tool_use_id`, and
 * the `tools/call` that follows carries the same id. When the hook holds the
 * call for a person, the call reaches the server only when the test says a
 * person approved it, and the call is written into the transcript of the
 * agent that made it as Claude Code writes it (`recordCall()` in
 * `helpers/check.mjs` says how). Nothing is mocked.
 *
 * The server and the rules hook are started as the tests start every hook
 * that reads the root-owned settings file (`test/root-owned.mjs`): the file
 * is looked for in the sandbox, so a test can set a rule to warn there.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DECIDED, SESSION, transcriptOf } from './check.mjs'
import { PLUGIN_ROOT } from './sandbox.mjs'
import { INITIALIZE, INITIALIZED, preToolUsePayload, serve } from './state-server.mjs'
import { transcriptPaths } from './transcript.mjs'
import { sandboxedHook } from '../root-owned.mjs'

/** The server as Claude Code starts it, which reads this machine's own root-owned file: only its list of tools is asked for. */
export const LESSONS_SERVER = join(PLUGIN_ROOT, 'servers', 'lessons.mjs')
export const LESSONS_HOOK = join(PLUGIN_ROOT, 'hooks', 'lessons.mjs')
export const LESSONS_PREFIX = 'mcp__plugin_harness_lessons__'

/** The lessons server as the tests start it: the function `servers/lessons.mjs` calls, with the root-owned file looked for in the sandbox. */
export const SANDBOXED_SERVER = sandboxedHook('lessons-server', ['lib', 'lesson-server.mjs'], 'lessonsServer')
/** The rules hook for tool calls, started the same way (`test/rules-tool.test.mjs`). */
export const RULES_TOOL_HOOK = sandboxedHook('rules-tool', ['lib', 'rules', 'hook.mjs'], 'rulesToolHook')

/** A hook that gets no answer from git within five seconds gives up, and a busy machine can take that long. */
const PATIENT = { HARNESS_GIT_TIMEOUT_MS: '60000' }

/** The one file the lessons are kept in. */
export const lessonsFile = (box) => join(box.harnessHome, 'lessons', 'lessons.json')

/** A lesson about a banned command, with the mechanical rule that refuses it as its artifact. */
export const ADD_ALL_LESSON = {
  failure: 'An agent staged every file with `git add .` and committed a credentials file nobody had named.',
  class: 'staging files nobody named',
  layer: 'harness: tools and permissions',
  artifact: { kind: 'rule', rule: 'git-add-all' },
  reproduction: { command: 'git add .' },
}

let serial = 0

/** Run the lessons hook the way Claude Code does: the payload on stdin. Returns its parsed answer. */
export function runLessonsHook(box, payload) {
  const run = spawnSync(process.execPath, [LESSONS_HOOK], { input: JSON.stringify(payload), env: { ...box.env, ...PATIENT }, encoding: 'utf8', cwd: payload.cwd && existsSync(payload.cwd) ? payload.cwd : box.root, timeout: 60000, killSignal: 'SIGKILL' })
  assert.equal(run.status, 0, `the lessons hook exits 0 whatever it decides; stderr: ${run.stderr}`)
  const answer = run.stdout ? JSON.parse(run.stdout) : null
  const decided = answer?.hookSpecificOutput?.permissionDecision ?? null
  return {
    answer,
    held: decided === 'ask' ? answer.hookSpecificOutput.permissionDecisionReason : null,
    denied: decided === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason : null,
  }
}

/** Write a held call of a lessons tool into the transcript of the agent that made it, as Claude Code writes it. */
function recordCall(box, { cwd, sessionId, agentId }, { toolUseId, tool, args, text = null, isError = false, decided }) {
  const paths = transcriptPaths(join(box.projects, 'project'), sessionId)
  const path = agentId ? paths.subagent(agentId) : paths.main
  box.clock = Math.max(box.clock ?? 0, Date.now()) + 1000
  const line = (at) => ({ parentUuid: null, isSidechain: agentId !== null, uuid: `uuid_lessons_${process.pid}_${++serial}`, timestamp: new Date(at).toISOString(), userType: 'external', entrypoint: 'sdk-cli', cwd, sessionId, version: '2.1.311', gitBranch: 'feat/15-lessons', ...(agentId ? { agentId } : {}) })
  const call = { ...line(box.clock), type: 'assistant', message: { role: 'assistant', type: 'message', content: [{ type: 'tool_use', id: toolUseId, name: `${LESSONS_PREFIX}${tool}`, input: args, caller: { type: 'direct' } }], stop_reason: 'tool_use' } }
  box.clock += 1000
  const refused = text === null
  const said = refused ? "The user doesn't want to proceed with this tool use. The tool use was rejected." : text
  const result = {
    ...line(box.clock),
    type: 'user',
    message: { role: 'user', content: [{ tool_use_id: toolUseId, type: 'tool_result', content: refused ? said : [{ type: 'text', text: said }], ...(refused || isError ? { is_error: true } : {}) }] },
    toolUseResult: refused ? 'User rejected tool use' : [{ type: 'text', text: said }],
    ...(refused ? { toolDenialKind: 'user-rejected' } : {}),
    sourceToolAssistantUUID: call.uuid,
    ...(decided ? { permissionDecision: decided } : {}),
  }
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, `${JSON.stringify(call)}\n${JSON.stringify(result)}\n`)
}

/**
 * One call of a lessons tool. `person` says what the person does when the
 * hook holds the call: `'approves'`, or `'absent'` for a run with nobody
 * there, in which Claude Code does not make the call. Returns `{ text,
 * isError, held, toolUseId }`: `held` is what the person was shown, or `null`
 * when the call was not held; `text` is `null` when the call never reached
 * the server. With `hook: false` the hook is not run, as when hooks are
 * turned off. `decided` puts another `permissionDecision` on a held call
 * that went through, as when the permission mode let it through.
 */
export function callLessons(box, cwd, tool, args = {}, { sessionId = SESSION, agentId = null, agentType = null, person = 'approves', hook = true, decided = undefined } = {}) {
  const toolUseId = `toolu_lessons_${process.pid}_${++serial}`
  let held = null
  if (hook) {
    const payload = preToolUsePayload({ cwd, tool: `${LESSONS_PREFIX}${tool}`, args, toolUseId, sessionId, transcriptPath: transcriptOf(box, sessionId), agentId, agentType })
    payload.mcp_server = { name: 'plugin:harness:lessons', source: 'plugin' }
    const before = runLessonsHook(box, payload)
    assert.equal(before.denied, null, `the hook refuses no lessons tool: ${before.denied}`)
    held = before.held
    if (held !== null && person !== 'approves') {
      recordCall(box, { cwd, sessionId, agentId }, { toolUseId, tool, args, decided: decided === undefined ? DECIDED.NOBODY : decided })
      return { text: null, isError: false, held, toolUseId }
    }
  }
  const call = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args, _meta: { 'claudecode/toolUseId': toolUseId, progressToken: 2 } } }
  const { run, answer } = serve(box, cwd, [INITIALIZE, INITIALIZED, call], { server: SANDBOXED_SERVER, env: PATIENT })
  assert.equal(run.status, 0, `the server exits 0 once its stdin is closed; stderr: ${run.stderr}`)
  const response = answer(2)
  assert.ok(response, `the server answered the call; stdout: ${run.stdout} stderr: ${run.stderr}`)
  assert.ok(response.result, `the call got a result, not a protocol error: ${JSON.stringify(response.error)}`)
  const text = response.result.content.map((part) => part.text).join('\n')
  const isError = response.result.isError === true
  if (held !== null) recordCall(box, { cwd, sessionId, agentId }, { toolUseId, tool, args, text, isError, decided: decided === undefined ? DECIDED.PERSON_ONCE : decided })
  return { text, isError, held, toolUseId }
}

/** Record `lesson` as an agent does, for a call that must be accepted. */
export function recordLesson(box, cwd, lesson, options) {
  const done = callLessons(box, cwd, 'record', lesson, options)
  assert.equal(done.isError, false, `the lesson was refused: ${done.text}`)
  return done
}

/** The lessons as `list` shows them. */
export function listLessons(box, cwd) {
  const listed = callLessons(box, cwd, 'list')
  assert.equal(listed.isError, false, listed.text)
  assert.equal(listed.held, null, 'listing is never put to a person')
  return listed.text
}

/** The lessons file as it is kept, or `null` when there is none. */
export const readLessonsFile = (box) => (existsSync(lessonsFile(box)) ? JSON.parse(readFileSync(lessonsFile(box), 'utf8')) : null)

/** What the lessons hook answers before a Bash command `line` an agent in `cwd` asks to run. */
export function beforeBash(box, cwd, line) {
  return runLessonsHook(box, preToolUsePayload({ cwd, tool: 'Bash', args: { command: line, description: 'under test' }, toolUseId: `toolu_lessons_bash_${++serial}`, transcriptPath: transcriptOf(box) }))
}

/** What the lessons hook answers before the file tool `tool` writes `path`. */
export function beforeFileTool(box, cwd, tool, path) {
  const args = tool === 'NotebookEdit' ? { notebook_path: path, new_source: 'x' } : tool === 'Write' ? { file_path: path, content: '{}' } : tool === 'MultiEdit' ? { file_path: path, edits: [{ old_string: 'a', new_string: 'b' }] } : { file_path: path, old_string: 'a', new_string: 'b' }
  return runLessonsHook(box, preToolUsePayload({ cwd, tool, args, toolUseId: `toolu_lessons_file_${++serial}`, transcriptPath: transcriptOf(box) }))
}

/** What the rules hook answers before a Bash command `line`: `{ denied, warned }`, each the text, or `null`. */
export function rulesHook(box, cwd, line) {
  const payload = preToolUsePayload({ cwd, tool: 'Bash', args: { command: line, description: 'under test' }, toolUseId: `toolu_lessons_rules_${++serial}`, transcriptPath: transcriptOf(box) })
  const run = spawnSync(process.execPath, [RULES_TOOL_HOOK], { input: JSON.stringify(payload), env: { ...box.env, ...PATIENT }, encoding: 'utf8', cwd })
  assert.equal(run.status, 0, `the rules hook exits 0 whatever it decides; stderr: ${run.stderr}`)
  const answer = run.stdout ? JSON.parse(run.stdout) : null
  const specific = answer?.hookSpecificOutput ?? {}
  return { denied: specific.permissionDecision === 'deny' ? specific.permissionDecisionReason : null, warned: specific.permissionDecision === 'deny' ? null : (specific.additionalContext ?? answer?.systemMessage ?? null) }
}

/** What went into the error log under `hook`. */
export function errorsOf(box, hook) {
  const log = join(box.harnessHome, 'logs', 'errors.log')
  if (!existsSync(log)) return []
  return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.hook === hook).map((entry) => entry.error)
}

/** What the error log holds under `hook`: each entry whole, as the log keeps it. */
export function logged(box, hook) {
  let text
  try {
    text = readFileSync(join(box.harnessHome, 'logs', 'errors.log'), 'utf8')
  } catch {
    return []
  }
  return text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.hook === hook)
}
