/**
 * The graph tools, the graph hook and the work of the nodes of a graph, for
 * the tests of #13 · [Task] The work has a recorded shape: passed tasks are
 * frozen and only failed tasks rerun.
 *
 * A call of a graph tool is made the way Claude Code makes the calls of the
 * plugin's other tool servers (`helpers/check.mjs`): the plugin's
 * `PreToolUse` hook runs first with the call's `tool_use_id`, and the
 * `tools/call` that follows carries the same id. A call the hook holds for a
 * person reaches the server only when the test says a person approved it, and
 * it is written into the transcript of the agent that made it as Claude Code
 * writes it, with the `permissionDecision` that says who let it through.
 *
 * A node is taken to "verified" by the real check of its issue (#14), in its
 * own worktree: a person agrees to the check, a builder sees the test fail,
 * makes the change, sees the test and the suite pass and commits, and a
 * verifying agent of another session records a pass. Nothing is mocked.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PLUGIN_ROOT } from './sandbox.mjs'
import { INITIALIZE, INITIALIZED, preToolUsePayload, serve } from './state-server.mjs'
import { transcriptPaths } from './transcript.mjs'
import { DECIDED, OTHER_SESSION, SESSION, Work, agreedCheck, transcriptOf } from './check.mjs'

export const GRAPH_SERVER = join(PLUGIN_ROOT, 'servers', 'graph.mjs')
export const GRAPH_HOOK = join(PLUGIN_ROOT, 'hooks', 'graph.mjs')
export const GRAPH_COMMAND = join(PLUGIN_ROOT, 'scripts', 'graph.mjs')
export const GRAPH_PREFIX = 'mcp__plugin_harness_graph__'

/** The session that declares the graph and drives it, as an orchestrator does. */
export const ORCHESTRATOR = '99999999-1111-4222-8333-444444444444'
/** The session whose agents build the nodes. */
export const BUILDER = SESSION
/** The session whose agent verifies them: it builds nothing. */
export const VERIFIER = OTHER_SESSION
/** The session whose agent gives a second opinion: it neither builds nor verifies. */
export const REVIEWER = 'aaaaaaaa-1111-4222-8333-444444444444'

/** A hook that gets no answer from git within five seconds gives up, and a busy machine can take that long. */
const PATIENT = { HARNESS_GIT_TIMEOUT_MS: '60000' }

let serial = 0

/**
 * Run the graph hook the way Claude Code does: the payload on stdin. Returns
 * how it ended and what it answered: `denied` and `held` are the reasons of a
 * refusal and of a call held for a person, or `null`.
 */
export function runGraphHook(box, payload) {
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload)
  const cwd = payload?.cwd && existsSync(payload.cwd) ? payload.cwd : box.root
  const run = spawnSync(process.execPath, [GRAPH_HOOK], { input, env: { ...box.env, ...PATIENT }, encoding: 'utf8', cwd, timeout: 60000, killSignal: 'SIGKILL' })
  const answer = run.status === 0 && run.stdout ? JSON.parse(run.stdout) : null
  const decided = answer?.hookSpecificOutput?.permissionDecision ?? null
  return {
    status: run.status,
    stdout: run.stdout,
    stderr: run.stderr,
    answer,
    denied: decided === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason : null,
    held: decided === 'ask' ? answer.hookSpecificOutput.permissionDecisionReason : null,
  }
}

/**
 * The `PreToolUse` payload of one edit, write or command of an agent: `tool`
 * is `Edit`, `Write`, `MultiEdit`, `NotebookEdit` or `Bash`; `path` the file
 * a file tool writes, `command` the line Bash runs.
 */
export function editPayload(box, { cwd, tool = 'Edit', path = null, command = null, sessionId = BUILDER, agentId = null, agentType = null }) {
  const args =
    tool === 'Bash'
      ? { command }
      : tool === 'NotebookEdit'
        ? { notebook_path: path, new_source: 'print(1)' }
        : tool === 'Write'
          ? { file_path: path, content: 'written\n' }
          : tool === 'MultiEdit'
            ? { file_path: path, edits: [{ old_string: 'before', new_string: 'after' }] }
            : { file_path: path, old_string: 'before', new_string: 'after' }
  return preToolUsePayload({ cwd, tool, args, toolUseId: `toolu_graph_edit_${process.pid}_${++serial}`, sessionId, transcriptPath: transcriptOf(box, sessionId), agentId, agentType })
}

/** What the graph hook answers to one edit, write or command of an agent (`editPayload()`). */
export const tryEdit = (box, options) => runGraphHook(box, editPayload(box, options))

/**
 * Write a call of a graph tool into the transcript of the agent that made
 * it, as Claude Code writes a tool call: the `tool_use`, and the line of its
 * result with `decided` as `permissionDecision`. `text` is what the server
 * answered, or `null` for a call that was refused and never made.
 */
export function recordGraphCall(box, { cwd, sessionId, agentId = null }, { toolUseId, tool, args = {}, text = null, isError = false, decided }) {
  const paths = transcriptPaths(join(box.projects, 'project'), sessionId)
  const path = agentId ? paths.subagent(agentId) : paths.main
  box.clock = Math.max(box.clock ?? 0, Date.now()) + 1000
  const line = (at) => ({ parentUuid: null, isSidechain: agentId !== null, uuid: `uuid_graph_${process.pid}_${++serial}`, timestamp: new Date(at).toISOString(), userType: 'external', entrypoint: 'sdk-cli', cwd, sessionId, version: '2.1.311', gitBranch: 'feat/6-shop', ...(agentId ? { agentId } : {}) })
  const call = { ...line(box.clock), type: 'assistant', message: { role: 'assistant', type: 'message', content: [{ type: 'tool_use', id: toolUseId, name: `${GRAPH_PREFIX}${tool}`, input: args, caller: { type: 'direct' } }], stop_reason: 'tool_use' } }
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
 * One call of a graph tool, by default as the orchestrator. `person` says
 * what the person does when the hook holds the call for them: `'approves'`,
 * or `'absent'` for a run with nobody there, in which Claude Code does not
 * make the call. Returns `{ text, isError, held, toolUseId }`: `held` is what
 * the person was shown, or `null` when the call was not held; `text` is
 * `null` when the call never reached the server. `decided` puts another
 * `permissionDecision` on an approved call, as when the permission mode let
 * it through. With `hook: false` the hook is not run, as when hooks are off.
 */
export function callGraph(box, cwd, tool, args = {}, { sessionId = ORCHESTRATOR, agentId = null, agentType = null, person = 'approves', hook = true, decided = undefined } = {}) {
  const toolUseId = `toolu_graph_${process.pid}_${++serial}`
  let held = null
  if (hook) {
    const payload = preToolUsePayload({ cwd, tool: `${GRAPH_PREFIX}${tool}`, args, toolUseId, sessionId, transcriptPath: transcriptOf(box, sessionId), agentId, agentType })
    payload.mcp_server = { name: 'plugin:harness:graph', source: 'plugin' }
    const before = runGraphHook(box, payload)
    assert.equal(before.status, 0, `the graph hook exits 0 whatever it decides; stderr: ${before.stderr}`)
    assert.equal(before.denied, null, `the hook refuses no graph tool: ${before.denied}`)
    held = before.held
    if (held !== null && person !== 'approves') {
      recordGraphCall(box, { cwd, sessionId, agentId }, { toolUseId, tool, args, decided: DECIDED.NOBODY })
      return { text: null, isError: false, held, toolUseId }
    }
  }
  const call = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args, _meta: { 'claudecode/toolUseId': toolUseId, progressToken: 2 } } }
  const { run, answer } = serve(box, cwd, [INITIALIZE, INITIALIZED, call], { server: GRAPH_SERVER, env: PATIENT })
  assert.equal(run.status, 0, `the server exits 0 once its stdin is closed; stderr: ${run.stderr}`)
  const response = answer(2)
  assert.ok(response, `the server answered the call; stdout: ${run.stdout}`)
  assert.ok(response.result, `the call got a result, not a protocol error: ${JSON.stringify(response.error)}`)
  const text = response.result.content.map((part) => part.text).join('\n')
  const isError = response.result.isError === true
  if (held !== null) recordGraphCall(box, { cwd, sessionId, agentId }, { toolUseId, tool, args, text, isError, decided: decided === undefined ? DECIDED.PERSON_ONCE : decided })
  return { text, isError, held, toolUseId }
}

/** Run `/harness:graph` in `cwd` with `args`. */
export function graphCommand(box, cwd, args = []) {
  return spawnSync(process.execPath, [GRAPH_COMMAND, ...args], { env: { ...box.env, ...PATIENT }, encoding: 'utf8', cwd })
}

/** The file the graph of `task` in the repository `repo` (a folder with no remote) is kept in. */
export const graphFile = (box, repo, task) => join(box.harnessHome, 'graph', repo, `${task}.json`)
export const readGraphFile = (box, repo, task) => JSON.parse(readFileSync(graphFile(box, repo, task), 'utf8'))

/** A worktree of the checkout `repo` for the node of `issue`, on a branch of its own named for the issue. */
export function worktree(box, repo, issue, slug = 'work') {
  const dir = `${repo}-${issue}`
  box.git(repo, 'worktree', 'add', '-q', '-b', `wt/${issue}-${slug}`, dir)
  return dir
}

/** The files a node called `name` owns: its folder of code and its test. */
export const ownedBy = (name) => [`src/${name}/**`, `test/${name}.test.mjs`]

/** A node as an orchestrator declares it. */
export const node = (issue, name, { depends_on = [], label = 'code', title = `The ${name} is shown`, files = ownedBy(name) } = {}) => ({ issue, title, files, depends_on, label })

/** The check of the issue of a node called `name` (#14): its test, the suite and the node's own files. */
export const nodeContract = (name) => ({
  test_command: `node --test test/${name}.test.mjs`,
  suite_command: 'npm test',
  files: ownedBy(name),
  checks: [{ id: `${name}-shown`, action: `Open the ${name} page`, observation: `The ${name} is shown` }],
})

/**
 * Take the check of the node called `name` to verified in its worktree `dir`
 * (#14): a person agrees to it, a builder sees the test fail, edits
 * `src/<name>/index.mjs`, sees the test and the suite pass and commits, and a
 * verifying agent of another session records a pass for its one acceptance
 * check on that commit. `also` are more files the builder edits, inside the
 * files of the check. Returns `{ commit, builder, verifier, contract }`.
 */
export function verified(box, dir, name, { also = [] } = {}) {
  const { commit, builder, contract } = built(box, dir, name, { also })
  const verifier = reVerify(box, dir, name)
  return { commit, builder, verifier, contract }
}

/** The builder's part of `verified()` alone: the check of `name` is then at needs_review, with no result recorded by another agent. */
export function built(box, dir, name, { also = [] } = {}) {
  const branch = box.git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')
  const contract = nodeContract(name)
  agreedCheck(box, dir, contract, { sessionId: BUILDER })
  const builder = new Work(box, dir, { sessionId: BUILDER, branch })
  builder.run(contract.test_command, { ok: false }).edit(`src/${name}/index.mjs`)
  for (const file of also) builder.edit(file)
  builder.run(contract.test_command).run(contract.suite_command)
  const commit = builder.commit(`feat: the ${name}`)
  return { commit, builder, contract }
}

/** A verifying agent of another session runs the acceptance check of `name` again on the commit `dir` is at, and records a pass. */
export function reVerify(box, dir, name) {
  const branch = box.git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')
  const verifier = new Work(box, dir, { sessionId: VERIFIER, branch, prompt: 'verify the agreed checks' })
  verifier.run(`node scripts/open.mjs ${name}`, { result: `${name} shown` })
  const result = verifier.call('verify', { check: nodeContract(name).checks[0].id, result: 'pass', evidence: verifier.lastCall })
  assert.equal(result.isError, false, `the verifying agent's pass was refused: ${result.text}`)
  assert.match(result.text, /State: verified/, `the check of ${name} is verified`)
  return verifier
}

/** The `Can start now` part of what the show tool answers: the issue numbers listed there, in order. */
export function canStart(shown) {
  const part = /Can start now[^\n]*\n((?:  .*\n?)*)/.exec(shown)?.[1] ?? ''
  return [...part.matchAll(/^ {2}#(\d+)/gm)].map((match) => Number(match[1]))
}
