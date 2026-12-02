/**
 * The topics hook and the detail files it reads, for the tests of
 * #12 · [Task] The global rules load as a short map, with detail on demand:
 * every session starts with a short guide holding the rules that apply to
 * every message, and the harness loads the rest when the work calls for it.
 *
 * The detail files here are made up. No rule a person keeps is ever copied
 * into this repository: each fixture says what it is for and nothing else.
 *
 * The hook is run the way Claude Code runs it: the payload on stdin, with
 * HOME and HARNESS_HOME inside the sandbox, so the detail folder it reads is
 * the sandbox's `~/.claude/rules-detail/`. Around a tool call, the agent's
 * transcript is written as Claude Code writes it: the call before its hooks
 * run, and the hook's refusal after it, when the call is held back.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PLUGIN_ROOT } from './sandbox.mjs'

export const TOPICS_HOOK = join(PLUGIN_ROOT, 'hooks', 'topics.mjs')
export const SESSION = '12121212-1111-4222-8333-444444444444'
export const AGENT = 'a1212121212121212'

/** A made-up detail file about commits and branches. Its body says only that it is a fixture. */
export const COMMITS = {
  file: 'branches-and-commits.md',
  topic: 'branches-and-commits',
  title: 'Branches and commits',
  front: ['topic: branches-and-commits', 'title: Branches and commits', 'commands:', '  - git commit', '  - git checkout -b', 'prompts:', '  - commit*', '  - branch*'],
  body: '- FIXTURE-COMMITS-7731: a made-up rule about commits, for the tests of the topics hook.\n- FIXTURE-COMMITS-7731, second line: it holds no rule a person keeps.',
}

/** A made-up detail file about pull requests, found by a command and by a phrase. */
export const PULLS = {
  file: 'pull-requests.md',
  topic: 'pull-requests',
  title: 'Pull requests',
  front: ['topic: pull-requests', 'title: Pull requests', 'commands: [gh pr, git push]', 'prompts: [PR, pull request*]'],
  body: '- FIXTURE-PULLS-2208: a made-up rule about pull requests.',
}

/** A made-up detail file found by a tool and by a path a file tool writes. */
export const AGENTS = {
  file: 'agents.md',
  topic: 'agents',
  title: 'Agents',
  front: ['topic: agents', 'title: Agents', 'tools:', '  - Agent', 'paths:', '  - "**/docs/**"'],
  body: '- FIXTURE-AGENTS-4410: a made-up rule about subagents and docs.',
}

/** The folder the hook reads detail files from, in the sandbox's home. */
export const detailDir = (box) => join(box.home, '.claude', 'rules-detail')

/** Write `fixture` as a detail file in the sandbox's detail folder, with its frontmatter. Returns its path. */
export function writeDetail(box, fixture) {
  const dir = detailDir(box)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, fixture.file)
  writeFileSync(path, `---\n${fixture.front.join('\n')}\n---\n${fixture.body}\n`)
  return path
}

/**
 * The transcript Claude Code keeps for the agent a call is from: the
 * session's `transcript_path`, or for a subagent `subagents/agent-<id>.jsonl`
 * beside it, as the 2026-11-14 probe found. `null` when the payload names no
 * transcript, or an agent id that is not a plain file name.
 */
export function transcriptOfCall(payload) {
  const main = payload.transcript_path
  if (typeof main !== 'string' || main === '') return null
  if (typeof payload.agent_id !== 'string' || payload.agent_id === '') return main
  if (!/^[A-Za-z0-9_-]+$/.test(payload.agent_id)) return null
  return join(main.replace(/\.jsonl$/, ''), 'subagents', `agent-${payload.agent_id}.jsonl`)
}

let written = 0

function writeEntry(path, payload, entry) {
  mkdirSync(dirname(path), { recursive: true })
  written += 1
  const line = { parentUuid: null, isSidechain: path !== payload.transcript_path, uuid: `uuid_topics_${process.pid}_${written}`, timestamp: new Date(Date.parse('2026-11-14T07:00:00.000Z') + written * 1000).toISOString(), userType: 'external', entrypoint: 'sdk-cli', cwd: payload.cwd, sessionId: payload.session_id, version: '2.1.311', ...(path !== payload.transcript_path ? { agentId: payload.agent_id } : {}), ...entry }
  appendFileSync(path, `${JSON.stringify(line)}\n`)
}

/** Write the call `payload` into its agent's transcript, as Claude Code does before it runs the call's `PreToolUse` hooks. */
export function writeCall(path, payload) {
  // A subagent's hooks are sent the session's transcript path, and the session has a transcript there.
  if (path !== payload.transcript_path && !existsSync(payload.transcript_path)) writeEntry(payload.transcript_path, payload, { type: 'user', message: { role: 'user', content: 'start the subagent' } })
  writeEntry(path, payload, { type: 'assistant', message: { id: `msg_topics_${process.pid}_${written + 1}`, type: 'message', role: 'assistant', content: [{ type: 'tool_use', id: payload.tool_use_id, name: payload.tool_name, input: payload.tool_input, caller: { type: 'direct' } }], stop_reason: 'tool_use' } })
}

/** Write the result Claude Code records for the call `payload`, denied by a `PreToolUse` hook with `reason`. */
export function writeRefusal(path, payload, reason) {
  const text = `PreToolUse:${payload.tool_name} hook error: ${reason}`
  writeEntry(path, payload, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: text, is_error: true, tool_use_id: payload.tool_use_id }] }, toolUseResult: `Error: ${text}`, toolDenialKind: 'permission-rule', permissionDecision: { decision: 'reject', source: 'hook', reasonType: 'hook', reasonCode: 'hook:PreToolUse' } })
}

/**
 * Run the topics hook as Claude Code does. Returns what it answered, read into
 * its parts. For a tool call, the call is written into its agent's transcript
 * first, and the refusal after it when the hook holds the call back; a test
 * that writes the transcript itself, to set its order, passes
 * `{ transcript: false }`.
 */
export function runTopicsHook(box, payload, { transcript = true } = {}) {
  const calls = transcript && payload.hook_event_name === 'PreToolUse' && typeof payload.tool_use_id === 'string' && payload.tool_use_id !== ''
  const conversation = calls ? transcriptOfCall(payload) : null
  if (conversation) writeCall(conversation, payload)
  const run = spawnSync(process.execPath, [TOPICS_HOOK], { input: JSON.stringify(payload), env: box.env, encoding: 'utf8', cwd: payload.cwd && existsSync(payload.cwd) ? payload.cwd : box.root, timeout: 60000, killSignal: 'SIGKILL' })
  assert.equal(run.status, 0, `the topics hook exits 0 whatever it decides; stderr: ${run.stderr}`)
  const answer = run.stdout ? JSON.parse(run.stdout) : null
  const out = answer?.hookSpecificOutput ?? {}
  const denied = out.permissionDecision === 'deny' ? out.permissionDecisionReason : null
  if (conversation && denied !== null) writeRefusal(conversation, payload, denied)
  return {
    answer,
    context: out.hookEventName === 'UserPromptSubmit' ? (out.additionalContext ?? null) : null,
    denied,
    toldPerson: answer?.systemMessage ?? null,
  }
}

/** The payload of a prompt, as Claude Code sends it to a `UserPromptSubmit` hook. */
export function promptPayload({ cwd, prompt, sessionId = SESSION, agentId = null }) {
  return {
    session_id: sessionId,
    transcript_path: join(cwd, '.transcript.jsonl'),
    cwd,
    prompt_id: `prompt-${Math.random().toString(36).slice(2)}`,
    permission_mode: 'bypassPermissions',
    hook_event_name: 'UserPromptSubmit',
    prompt,
    ...(agentId ? { agent_id: agentId, agent_type: 'general-purpose' } : {}),
  }
}

let serial = 0

/** The payload of a tool call before it runs, as Claude Code sends it to a `PreToolUse` hook. */
export function callPayload({ cwd, tool, input, sessionId = SESSION, agentId = null, toolUseId = `toolu_topics_${process.pid}_${++serial}` }) {
  return {
    session_id: sessionId,
    transcript_path: join(cwd, '.transcript.jsonl'),
    cwd,
    permission_mode: 'bypassPermissions',
    hook_event_name: 'PreToolUse',
    tool_name: tool,
    tool_input: input,
    tool_use_id: toolUseId,
    ...(agentId ? { agent_id: agentId, agent_type: 'general-purpose' } : {}),
  }
}

/** A Bash call of `command` before it runs. */
export const bashPayload = (cwd, command, options = {}) => callPayload({ cwd, tool: 'Bash', input: { command, description: 'run a command' }, ...options })

/** The payload of a session starting, compacted or cleared, as Claude Code sends it to a `SessionStart` hook. */
export function sessionStartPayload({ cwd, source, sessionId = SESSION }) {
  return { session_id: sessionId, transcript_path: join(cwd, '.transcript.jsonl'), cwd, hook_event_name: 'SessionStart', source }
}

/** The lines the topics hook wrote to the error log. */
export function topicsErrors(box) {
  const file = join(box.harnessHome, 'logs', 'errors.log')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.hook === 'topics')
}
