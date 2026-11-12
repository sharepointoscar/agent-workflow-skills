/**
 * The check tools, the check hook and a builder's session, for the tests of
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing.
 *
 * A call of a check tool is made the way Claude Code makes it (seen live on
 * 2.1.311 for the state server, which is started the same way): the plugin's
 * `PreToolUse` hook runs first with the call's `tool_use_id`, and the
 * `tools/call` that follows carries the same id. When the hook answers that
 * the call is held for a person, the call reaches the server only when the
 * test says a person approved it. Nothing is mocked.
 *
 * A call that was held is also written into the transcript of the agent that
 * made it, as Claude Code writes it: the `tool_use`, and the line of its
 * result with `permissionDecision`, which says who let the call through. An
 * agreement counts only when that line says a person approved the call.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PLUGIN_ROOT, stopPayload, subagentStopPayload } from './sandbox.mjs'
import { INITIALIZE, INITIALIZED, preToolUsePayload, serve } from './state-server.mjs'
import { Transcript, transcriptPaths } from './transcript.mjs'

export const CHECK_SERVER = join(PLUGIN_ROOT, 'servers', 'check.mjs')
export const CHECK_HOOK = join(PLUGIN_ROOT, 'hooks', 'check.mjs')
export const CHECK_COMMAND = join(PLUGIN_ROOT, 'scripts', 'check.mjs')
export const CHECK_PREFIX = 'mcp__plugin_harness_check__'
export const SESSION = '77777777-1111-4222-8333-444444444444'
export const OTHER_SESSION = '88888888-1111-4222-8333-444444444444'
const AUTHOR = ['-c', 'user.name=Test Author', '-c', 'user.email=author@example.invalid']

/** A hook that gets no answer from git within five seconds gives up, and a busy machine can take that long. */
const PATIENT = { HARNESS_GIT_TIMEOUT_MS: '60000' }

export const transcriptOf = (box, sessionId = SESSION) => join(box.projects, 'project', `${sessionId}.jsonl`)

/**
 * What Claude Code 2.1.311 writes as `permissionDecision` on the line of a
 * tool call's result, each seen in a real transcript: a call a person
 * approved at the prompt (interactive session, 2026-11-12), one the
 * permission mode let through, one the classifier let through, and one a
 * person refused. `NOBODY` is the refusal of a call that needed approval in a
 * headless session with nobody to ask, as `lib/receipt.mjs` records it was
 * seen. `ALWAYS` and `NO_SCOPE` were not seen: they are a person's approval
 * with a `grantScope` other than `once`, as a grant that outlives the call
 * would be, which must not count as an approval of this call until its real
 * shape is seen and ruled on. Only `grantScope` differs from `PERSON_ONCE`.
 */
export const DECIDED = {
  PERSON_ONCE: { decision: 'accept', source: 'user_temporary', grantScope: 'once', reasonCode: 'unknown' },
  MODE: { decision: 'accept', source: 'config', reasonType: 'mode' },
  CLASSIFIER: { decision: 'accept', source: 'config', reasonType: 'classifier' },
  PERSON_REFUSED: { decision: 'reject', source: 'user_reject' },
  NOBODY: { decision: 'reject', source: 'config' },
  ALWAYS: { decision: 'accept', source: 'user_temporary', grantScope: 'session', reasonCode: 'unknown' },
  NO_SCOPE: { decision: 'accept', source: 'user_temporary', reasonCode: 'unknown' },
}

/**
 * Write a call of a check tool into the transcript of the agent that made
 * it, in the shape Claude Code gives a tool call: the assistant line with the
 * `tool_use`, and the user line with its result and `decided` as
 * `permissionDecision`. `text` is what the server answered, or `null` for a
 * call that was refused and never made.
 */
export function recordCall(box, { cwd, sessionId = SESSION, agentId = null }, { toolUseId, tool, args = {}, text = null, isError = false, decided }) {
  const paths = transcriptPaths(join(box.projects, 'project'), sessionId)
  const path = agentId ? paths.subagent(agentId) : paths.main
  box.clock = Math.max(box.clock ?? 0, Date.now()) + 1000
  const line = (at) => ({ parentUuid: null, isSidechain: agentId !== null, uuid: `uuid_check_${process.pid}_${++serial}`, timestamp: new Date(at).toISOString(), userType: 'external', entrypoint: 'sdk-cli', cwd, sessionId, version: '2.1.311', gitBranch: 'feat/14-proof', ...(agentId ? { agentId } : {}) })
  const call = { ...line(box.clock), type: 'assistant', message: { role: 'assistant', type: 'message', content: [{ type: 'tool_use', id: toolUseId, name: `${CHECK_PREFIX}${tool}`, input: args, caller: { type: 'direct' } }], stop_reason: 'tool_use' } }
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

/** Run the check hook the way Claude Code does: the payload on stdin. Returns its parsed answer, or `null` for none. */
export function runCheckHook(box, payload) {
  const run = spawnSync(process.execPath, [CHECK_HOOK], { input: JSON.stringify(payload), env: { ...box.env, ...PATIENT }, encoding: 'utf8', cwd: payload.cwd && existsSync(payload.cwd) ? payload.cwd : box.root })
  assert.equal(run.status, 0, `the check hook exits 0 whatever it decides; stderr: ${run.stderr}`)
  const answer = run.stdout ? JSON.parse(run.stdout) : null
  const decided = answer?.hookSpecificOutput?.permissionDecision ?? null
  return {
    answer,
    held: decided === 'ask' ? answer.hookSpecificOutput.permissionDecisionReason : null,
    denied: decided === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason : null,
    sentBack: answer?.decision === 'block' ? answer.reason : null,
    toldPerson: answer?.systemMessage ?? null,
  }
}

let serial = 0

/**
 * One call of a check tool. `person` says what the person does when the hook
 * holds the call for them: `'approves'`, or `'absent'` for a run with nobody
 * there, in which Claude Code does not make the call. Returns `{ text,
 * isError, held }`: `held` is what the person was shown, or `null` when the
 * call was not held; `text` is `null` when the call never reached the server.
 * `between` runs after the hook and before the call arrives, as something
 * another agent does while the call waits at the prompt. With `hook: false`
 * the hook is not run, as when hooks are turned off.
 *
 * A held call is written into the transcript of the calling agent
 * (`recordCall()`): approved, as a person's approval of that one call;
 * with nobody there, as the refusal Claude Code writes. `decided` puts
 * another `permissionDecision` on an approved call, as when the permission
 * mode let it through; `decided: null` writes the call with no
 * `permissionDecision` at all, and `decided: false` leaves the call out of
 * the transcript altogether. The id of the call is returned as `toolUseId`.
 */
export function callCheck(box, cwd, tool, args = {}, { sessionId = SESSION, agentId = null, agentType = null, person = 'approves', hook = true, between = null, decided = undefined } = {}) {
  const toolUseId = `toolu_check_${process.pid}_${++serial}`
  let held = null
  if (hook) {
    const payload = preToolUsePayload({ cwd, tool: `${CHECK_PREFIX}${tool}`, args, toolUseId, sessionId, transcriptPath: transcriptOf(box, sessionId), agentId, agentType })
    payload.mcp_server = { name: 'plugin:harness:check', source: 'plugin' }
    const before = runCheckHook(box, payload)
    assert.equal(before.denied, null, `the hook refuses no check tool: ${before.denied}`)
    held = before.held
    if (held !== null && person !== 'approves') {
      if (decided !== false) recordCall(box, { cwd, sessionId, agentId }, { toolUseId, tool, args, decided: decided === undefined ? DECIDED.NOBODY : decided })
      return { text: null, isError: false, held, toolUseId }
    }
  }
  between?.() // what happens while the call waits at the prompt
  const call = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args, _meta: { 'claudecode/toolUseId': toolUseId, progressToken: 2 } } }
  const { run, answer } = serve(box, cwd, [INITIALIZE, INITIALIZED, call], { server: CHECK_SERVER, env: PATIENT })
  assert.equal(run.status, 0, `the server exits 0 once its stdin is closed; stderr: ${run.stderr}`)
  const response = answer(2)
  assert.ok(response, `the server answered the call; stdout: ${run.stdout}`)
  assert.ok(response.result, `the call got a result, not a protocol error: ${JSON.stringify(response.error)}`)
  const text = response.result.content.map((part) => part.text).join('\n')
  const isError = response.result.isError === true
  if (held !== null && decided !== false) recordCall(box, { cwd, sessionId, agentId }, { toolUseId, tool, args, text, isError, decided: decided === undefined ? DECIDED.PERSON_ONCE : decided })
  return { text, isError, held, toolUseId }
}

/**
 * Wait until the time of day has passed everything the agents of `box` did.
 * A transcript built here moves its clock on a second for every line, so it
 * runs ahead of the time of day; a check declared after the wait is declared
 * after all of it, as it would be in a live session.
 */
export function catchUp(box) {
  const ahead = (box.clock ?? 0) - Date.now()
  if (ahead >= 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ahead + 50)
}

/** A contract as an agent declares it. */
export const CONTRACT = {
  test_command: 'node --test test/total.test.mjs',
  suite_command: 'npm test',
  files: ['src/**', 'test/**'],
  checks: [
    { id: 'total-shown', action: 'Open the basket with two items in it', observation: 'The total is the sum of the two prices' },
    { id: 'empty-basket', action: 'Open the basket with nothing in it', observation: 'The total reads 0.00' },
  ],
}

/** Declare `contract` and have a person agree it. */
export function agreedCheck(box, repo, contract = CONTRACT, options = {}) {
  const declared = callCheck(box, repo, 'declare', contract, options)
  assert.equal(declared.isError, false, `declare was refused: ${declared.text}`)
  const agreed = callCheck(box, repo, 'agree', {}, options)
  assert.ok(agreed.held, 'agree is held for a person')
  assert.equal(agreed.isError, false, `agree was refused: ${agreed.text}`)
}

/** The file the check of `task` in the repository `repo` (a folder with no remote) is kept in. */
export const checkFile = (box, repo, task) => join(box.harnessHome, 'check', repo, `${task}.json`)
export const readCheckFile = (box, repo, task) => JSON.parse(readFileSync(checkFile(box, repo, task), 'utf8'))

/**
 * One agent's transcript, written as the agent works. Its clock starts now,
 * so what it does comes after a check that was declared before it was made,
 * and never runs behind another agent's of the same sandbox.
 * The files it edits are really written, and `commit()` really commits them.
 */
export class Work {
  constructor(box, repo, { sessionId = SESSION, agentId = null, agentType = 'general-purpose', branch = 'feat/14-proof', prompt = 'do the work' } = {}) {
    Object.assign(this, { box, repo, sessionId, agentId, agentType })
    const paths = transcriptPaths(join(box.projects, 'project'), sessionId)
    this.path = agentId ? paths.subagent(agentId) : paths.main
    this.t = new Transcript({ sessionId, cwd: repo, branch, agentId, agentType: agentId ? agentType : null })
    this.t.clock = Date.now()
    this.#next()
    this.t.prompt(prompt)
    this.#save()
  }

  /** The agents of one sandbox share a clock: what one does next comes after what any of them did before. */
  #next() {
    this.t.clock = Math.max(this.t.clock, this.box.clock ?? 0, Date.now())
  }

  #save() {
    // What the file already holds stays: a check-tool call this agent made before its first line here is in it (`recordCall()`).
    if (this.t.written === undefined && existsSync(this.path)) this.t.written = 0
    if (this.t.written === undefined) this.t.write(this.path)
    else this.t.flush(this.path)
    this.box.clock = this.t.clock
    return this
  }

  /** The id of the tool call made last. */
  get lastCall() {
    for (let i = this.t.lines.length - 1; i >= 0; i--) {
      const line = JSON.parse(this.t.lines[i])
      const use = line.type === 'assistant' ? [].concat(line.message?.content ?? []).find((block) => block?.type === 'tool_use') : null
      if (use) return use.id
    }
    return null
  }

  /** A Bash command and whether it failed (exit code 1) or passed. */
  run(command, { ok = true, result = '' } = {}) {
    this.#next()
    this.t.bash(command, { ok, result })
    return this.#save()
  }

  /**
   * A Bash command as a live session runs it: the check hook runs before it,
   * as Claude Code runs it before every Bash call, and `wrote`, what the
   * command itself changes on disk, happens after the hook. The transcript
   * names the call first here only because it is what gives the call its id.
   */
  shell(command, { ok = true, result = '', wrote = null } = {}) {
    this.run(command, { ok, result })
    const payload = preToolUsePayload({ cwd: this.repo, tool: 'Bash', args: { command }, toolUseId: this.lastCall, sessionId: this.sessionId, transcriptPath: transcriptOf(this.box, this.sessionId), agentId: this.agentId, agentType: this.agentId ? this.agentType : null })
    const before = runCheckHook(this.box, payload)
    assert.equal(before.held, null, `the hook holds no such command: ${before.held}`)
    wrote?.()
    return this
  }

  /** Write `file` of the repository without a file tool, as a shell command or a script does. */
  write(file, text = `${Date.now()}-${++serial}\n`) {
    const path = join(this.repo, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
    return this
  }

  /** An edit with the Edit tool: the file is written in the repository too. */
  edit(file, text = `${Date.now()}-${++serial}\n`) {
    this.#next()
    const path = join(this.repo, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
    this.t.tool('Edit', { file_path: path, old_string: 'before', new_string: 'after' }, { result: `The file ${path} has been updated.`, toolUseResult: { filePath: path, oldString: 'before', newString: 'after' } })
    return this.#save()
  }

  /** Commit everything, so the tree is clean. Returns the commit. */
  commit(message = 'feat: the work') {
    this.box.git(this.repo, 'add', '-A')
    this.box.git(this.repo, ...AUTHOR, 'commit', '-q', '-m', message)
    return this.box.git(this.repo, 'rev-parse', 'HEAD')
  }

  say(text) {
    this.#next()
    this.t.say(text)
    return this.#save()
  }

  /** End this agent's turn with `message` and return what the check hook answered. */
  stop(message, { again = false } = {}) {
    const main = transcriptOf(this.box, this.sessionId)
    const payload = this.agentId
      ? subagentStopPayload({ sessionId: this.sessionId, transcriptPath: main, agentTranscriptPath: this.path, cwd: this.repo, agentId: this.agentId, agentType: this.agentType, lastMessage: message })
      : stopPayload({ sessionId: this.sessionId, transcriptPath: main, cwd: this.repo, lastMessage: message })
    payload.stop_hook_active = again
    return runCheckHook(this.box, payload)
  }

  /** Call a check tool as this agent. */
  call(tool, args = {}, options = {}) {
    return callCheck(this.box, this.repo, tool, args, { sessionId: this.sessionId, agentId: this.agentId, agentType: this.agentId ? this.agentType : null, ...options })
  }
}
