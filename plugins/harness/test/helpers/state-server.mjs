/**
 * The state tools as Claude Code calls them, for the tests.
 *
 * Seen live on Claude Code 2.1.311 (2026-11-11): a plugin's tool server is
 * one child process that Claude Code starts in the session's directory and
 * talks to over stdin and stdout, one JSON-RPC message per line. Before each
 * call of one of its tools Claude Code runs the plugin's `PreToolUse` hooks,
 * with the call's `tool_use_id`, and the `tools/call` that follows carries the
 * same id as `_meta["claudecode/toolUseId"]`. One server answers the session
 * and every subagent.
 *
 * So a call here is the real hook, run as a child process with the payload
 * Claude Code sends, and then the real server, run as a child process with
 * the messages Claude Code sends on its stdin. Nothing is mocked. The hook is
 * the one `test/lock-stand-in.mjs` starts for a locked harness: the real
 * `stateHook()`, told the harness is locked, so that a session that starts
 * here is not also told how to lock it.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { lockedHook } from '../lock-stand-in.mjs'
import { PLUGIN_ROOT } from './sandbox.mjs'

export const STATE_SERVER = join(PLUGIN_ROOT, 'servers', 'state.mjs')
export const STATE_HOOK = lockedHook()

/** What the tools are called to the model: `mcp__plugin_<plugin>_<server>__<tool>`, as seen live. */
export const TOOL_PREFIX = 'mcp__plugin_harness_state__'

export const SESSION = '44444444-5555-4666-8777-888888888888'

/** The first two messages Claude Code 2.1.311 sends a tool server (seen live). */
export const INITIALIZE = {
  method: 'initialize',
  params: {
    protocolVersion: '2025-11-25',
    capabilities: { roots: { listChanged: true }, elicitation: { form: {}, url: {} } },
    clientInfo: { name: 'claude-code', title: 'Claude Code', version: '2.1.311' },
  },
  jsonrpc: '2.0',
  id: 0,
}
export const INITIALIZED = { jsonrpc: '2.0', method: 'notifications/initialized' }

/**
 * Start the server in `cwd`, hand it `messages` on stdin, close stdin and
 * collect what it answered. Every line it wrote to stdout must be a JSON-RPC
 * message: stdout is the wire.
 */
export function serve(box, cwd, messages, { env = {}, server = STATE_SERVER } = {}) {
  standInForGitHub(box)
  const input = `${messages.map((message) => (typeof message === 'string' ? message : JSON.stringify(message))).join('\n')}\n`
  const run = spawnSync(process.execPath, [server], { cwd: existsSync(cwd) ? cwd : box.root, env: { ...box.env, ...env }, input, encoding: 'utf8', timeout: 60000 })
  const lines = run.stdout.split('\n').filter(Boolean)
  const responses = lines.map((line) => {
    const message = JSON.parse(line)
    assert.equal(message.jsonrpc, '2.0', `every line on stdout is a JSON-RPC message: ${line}`)
    return message
  })
  return { run, responses, answer: (id) => responses.find((response) => response.id === id) }
}

/**
 * The first record for an issue asks `gh` for its title (ruling of
 * 2026-11-11). The tests may not talk to GitHub, so a test that put no
 * stand-in for `gh` on PATH gets one that cannot read the issue.
 */
function standInForGitHub(box) {
  if (!existsSync(join(box.bin, 'gh'))) box.fakeGh({ issue: null })
}

let serial = 0

/** The payload Claude Code sends a `PreToolUse` hook for a call of a plugin tool (fields as seen live on 2.1.311). */
export function preToolUsePayload({ cwd, tool, args, toolUseId, sessionId = SESSION, transcriptPath, agentId = null, agentType = null }) {
  const payload = {
    session_id: sessionId,
    transcript_path: transcriptPath,
    cwd,
    prompt_id: 'prompt-under-test',
    permission_mode: 'bypassPermissions',
    effort: { level: 'medium' },
    hook_event_name: 'PreToolUse',
    tool_name: tool,
    tool_input: args,
    tool_use_id: toolUseId,
  }
  if (agentId) Object.assign(payload, { agent_id: agentId, agent_type: agentType ?? 'general-purpose' })
  if (tool.startsWith('mcp__')) payload.mcp_server = { name: 'plugin:harness:state', source: 'plugin' }
  return payload
}

/** How long a hook run by a test may take. The state hook answers in well under a second; the rest is room for a busy machine. */
export const HOOK_TIME_LIMIT_MS = 60000

/**
 * What a hook is run with: the payload on stdin, the environment of the
 * sandbox, the directory, and the time limit, after which it is ended with a
 * signal it cannot ignore. With no `timeLimitMs` the limit is the default
 * one, so every hook a test runs has one.
 */
export function hookRunOptions(box, payload, { env = {}, timeLimitMs = HOOK_TIME_LIMIT_MS } = {}) {
  return { input: JSON.stringify(payload), env: { ...box.env, ...env }, encoding: 'utf8', cwd: payload.cwd && existsSync(payload.cwd) ? payload.cwd : box.root, timeout: timeLimitMs, killSignal: 'SIGKILL' }
}

/**
 * Run the state hook the way Claude Code does: the payload on stdin, in
 * `cwd`. A hook that has not ended after `timeLimitMs` is ended, with a
 * signal it cannot ignore, so no test waits on one for good; the run then
 * holds `error.code` `ETIMEDOUT`.
 */
export function runHook(box, payload, { hook = STATE_HOOK, env, timeLimitMs } = {}) {
  standInForGitHub(box)
  return spawnSync(process.execPath, [hook], hookRunOptions(box, payload, { env, timeLimitMs }))
}

/**
 * One call of a state tool as Claude Code makes it: the hook that runs before
 * the call, then the call itself. `cwd` is the directory of the agent that
 * calls; `serverCwd` the directory the session started in, where Claude Code
 * started the server. With `ticket: false` the hook is not run, as when a
 * person has turned hooks off.
 *
 * Returns `{ text, isError, error }`: the text of the result, whether the
 * result is a refusal, and the JSON-RPC error when there was one instead of
 * a result.
 */
export function callTool(box, cwd, tool, args = {}, { sessionId = SESSION, transcriptPath = join(box.projects, 'project', `${sessionId}.jsonl`), agentId = null, agentType = null, ticket = true, serverCwd = cwd, hook = STATE_HOOK, server = STATE_SERVER, env = {} } = {}) {
  const toolUseId = `toolu_test_${process.pid}_${++serial}`
  if (ticket) {
    const before = runHook(box, preToolUsePayload({ cwd, tool: `${TOOL_PREFIX}${tool}`, args, toolUseId, sessionId, transcriptPath, agentId, agentType }), { hook, env })
    assert.equal(before.status, 0, `the hook before a call exits 0; stderr: ${before.stderr}`)
    assert.equal(before.stdout, '', 'and says nothing: it never decides whether the call may go ahead')
  }
  const call = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args, _meta: { 'claudecode/toolUseId': toolUseId, progressToken: 2 } } }
  const { run, answer } = serve(box, serverCwd, [INITIALIZE, INITIALIZED, call], { env, server })
  assert.equal(run.status, 0, `the server exits 0 once its stdin is closed; stderr: ${run.stderr}`)
  const response = answer(2)
  assert.ok(response, `the server answered the call; stdout: ${run.stdout}`)
  const text = response.result ? response.result.content.map((part) => part.text).join('\n') : null
  return { text, isError: response.result?.isError === true, error: response.error ?? null }
}

/** Record as an agent does, for a call that must succeed. */
export function recordState(box, cwd, kind, text, options) {
  const done = callTool(box, cwd, 'record', { kind, text }, options)
  assert.equal(done.error, null, `record ${kind}: ${JSON.stringify(done.error)}`)
  assert.equal(done.isError, false, `record ${kind} was refused: ${done.text}`)
  return done
}
