/**
 * Builds transcript files for the tests.
 *
 * Every line shape here is copied from transcripts that Claude Code 2.1.311
 * wrote during live probes on 2026-11-10: one JSON object per line, one content
 * block per assistant line, tool results as `user` lines, and a good deal of
 * bookkeeping (`attachment`, `api-request`, `api-request-blob`, `cost-state`,
 * `queue-operation`) between them. The bookkeeping is kept on purpose: an
 * `api-request-blob` carries `message.role: "user"` with the prompt text, and a
 * receipt that mistook it for a prompt would count every prompt twice.
 *
 * Models, ids, paths and text are invented. Nothing here comes from a real
 * session.
 */

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const MODEL = 'claude-test-model-1'
export const INTERRUPT_FOR_TOOL_USE = '[Request interrupted by user for tool use]'
export const INTERRUPT = '[Request interrupted by user]'
const REJECTED =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed."

let serial = 0
const id = (prefix) => `${prefix}_test_${String(++serial).padStart(5, '0')}`

export class Transcript {
  /**
   * @param {object} o
   * @param {string} o.sessionId
   * @param {string} o.cwd       working directory recorded on every line
   * @param {string} o.branch    git branch recorded on every line
   * @param {string} [o.agentId] set for a subagent transcript
   * @param {string} [o.agentType] the subagent's type, as `attributionAgent`
   */
  constructor({ sessionId, cwd, branch, agentId = null, agentType = null, model = MODEL, effort = 'medium' }) {
    Object.assign(this, { sessionId, cwd, branch, agentId, agentType, model, effort })
    this.lines = []
    this.promptId = null
    this.turn = 0
    this.lastUuid = null
    this.clock = Date.parse('2026-11-10T12:00:00.000Z')
  }

  #common() {
    this.clock += 1000
    const uuid = id('uuid')
    const line = {
      parentUuid: this.lastUuid,
      isSidechain: this.agentId !== null,
      uuid,
      timestamp: new Date(this.clock).toISOString(),
      userType: 'external',
      entrypoint: 'sdk-cli',
      cwd: this.cwd,
      sessionId: this.sessionId,
      version: '2.1.311',
      gitBranch: this.branch,
    }
    if (this.agentId) line.agentId = this.agentId
    this.lastUuid = uuid
    return line
  }

  #push(line) {
    this.lines.push(JSON.stringify(line))
    return this
  }

  /** The bookkeeping Claude Code writes around a request. None of it is a message. */
  noise(promptText = '') {
    this.#push({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(this.clock).toISOString(), sessionId: this.sessionId, content: promptText })
    this.#push({ ...this.#common(), type: 'attachment', attachment: { type: 'environment', snapshot: { workingDirectory: this.cwd, isGitRepo: true } } })
    this.#push({
      type: 'api-request-blob',
      hash: id('hash'),
      message: { role: 'user', content: [{ type: 'text', text: '<system-reminder>context</system-reminder>' }, { type: 'text', text: promptText }] },
      sessionId: this.sessionId,
    })
    this.#push({
      type: 'api-request',
      id: id('req'),
      querySource: 'sdk',
      params: { model: this.model, max_tokens: 128000, output_config: { effort: this.effort }, thinking: { type: 'adaptive' } },
      sessionId: this.sessionId,
      timestamp: new Date(this.clock).toISOString(),
      version: '2.1.311',
    })
    return this
  }

  /** The running session totals Claude Code keeps in the transcript. Must never reach a receipt. */
  costState() {
    return this.#push({
      type: 'cost-state',
      sessionId: this.sessionId,
      totalCostUSD: 1.25,
      totalAPIDuration: 1800,
      modelUsage: { [this.model]: { inputTokens: 16, outputTokens: 1048, costUSD: 1.25 } },
    })
  }

  /** The instruction files loaded into the session, as the `instructions` attachment records them. */
  instructions(files) {
    return this.#push({ ...this.#common(), type: 'attachment', attachment: { type: 'instructions', files } })
  }

  /** A prompt a person typed. */
  prompt(text) {
    this.promptId = id('prompt')
    this.turn += 1
    const line = { ...this.#common(), type: 'user', promptId: this.promptId, message: { role: 'user', content: text } }
    if (!this.agentId) {
      Object.assign(line, {
        permissionMode: 'bypassPermissions',
        promptSource: 'sdk',
        turnOrigin: 'sdk',
        turnPosition: { promptIndex: 0, turnIndex: this.turn },
      })
    }
    this.#push(line)
    return this.noise(text)
  }

  /**
   * A slash command a person typed, as seen live for `/harness:receipt`: one
   * line naming the command and its arguments, then a meta line carrying the
   * command's body, both under one prompt id.
   */
  slashCommand(name, args = '', body = 'Run this command with the Bash tool.') {
    this.promptId = id('prompt')
    this.turn += 1
    const text = `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>\n<command-args>${args}</command-args>`
    this.#push({ ...this.#common(), type: 'user', promptId: this.promptId, message: { role: 'user', content: text }, turnOrigin: 'sdk', turnPosition: { promptIndex: 0, turnIndex: this.turn } })
    this.#push({ ...this.#common(), type: 'user', promptId: this.promptId, isMeta: true, turnCompanion: true, message: { role: 'user', content: [{ type: 'text', text: body }] } })
    return this.noise(text)
  }

  #assistant(content, stopReason) {
    const line = {
      ...this.#common(),
      type: 'assistant',
      message: {
        model: this.model,
        id: id('msg'),
        type: 'message',
        role: 'assistant',
        content,
        stop_reason: stopReason,
        stop_sequence: null,
        usage: { input_tokens: 2, cache_creation_input_tokens: 78586, cache_read_input_tokens: 11364, output_tokens: 84 },
      },
      apiBlockIndex: 0,
      requestId: id('req'),
      requestedModel: this.model,
      effort: this.effort,
      perTurnEffort: this.effort,
    }
    if (this.agentId) line.attributionAgent = this.agentType
    this.#push(line)
    return line
  }

  /** One tool call and its result. `ok: false` records the failure the way Claude Code does. */
  tool(name, input, { ok = true, result = '', toolUseResult, extra = {} } = {}) {
    const toolUseId = id('toolu')
    const call = this.#assistant([{ type: 'tool_use', id: toolUseId, name, input, caller: { type: 'direct' } }], 'tool_use')
    this.#push({
      ...this.#common(),
      type: 'user',
      promptId: this.promptId,
      message: { role: 'user', content: [{ tool_use_id: toolUseId, type: 'tool_result', content: ok ? result : `Exit code 1\n${result}`, is_error: !ok }] },
      toolUseResult: toolUseResult ?? (ok ? { stdout: result, stderr: '', interrupted: false, isImage: false, noOutputExpected: false } : `Error: Exit code 1\n${result}`),
      sourceToolAssistantUUID: call.uuid,
      permissionDecision: { decision: 'accept', source: 'config', reasonType: 'mode' },
      ...extra,
    })
    return this
  }

  bash(command, opts) {
    return this.tool('Bash', { command, description: 'run a command' }, opts)
  }

  read(filePath) {
    return this.tool('Read', { file_path: filePath }, {
      result: '1\tcontents\n',
      toolUseResult: { type: 'text', file: { filePath, content: 'contents\n', numLines: 1, startLine: 1, totalLines: 1 } },
    })
  }

  /**
   * The parent's side of a subagent that runs in the background, as seen live
   * on 2.1.311: the Agent tool call returns at once with a launch notice, and
   * the report arrives later as a task notification.
   */
  backgroundAgent({ agentId, agentType, prompt = 'do the work' }) {
    return this.tool('Agent', { description: 'delegate', subagent_type: agentType, prompt }, {
      result: `Async agent launched successfully.\nagentId: ${agentId}\nThe agent is working in the background. You will be notified automatically when it completes.`,
      toolUseResult: { isAsync: true, status: 'async_launched', agentId, description: 'delegate', prompt },
    })
  }

  /**
   * The notice Claude Code writes when a background subagent finishes, as seen
   * live on 2.1.311. It is a `user` line with a prompt id of its own, and it
   * starts a new turn, but no person typed it: Claude Code marks it
   * `promptSource: "system"` and gives it a task-notification origin.
   */
  taskNotification({ agentId, report = 'done' }) {
    this.promptId = id('prompt')
    this.turn += 1
    const text = `<task-notification>\n<task-id>${agentId}</task-id>\n<status>completed</status>\n<summary>Agent "delegate" finished</summary>\n<result>${report}</result>\n</task-notification>`
    this.#push({
      ...this.#common(),
      type: 'user',
      promptId: this.promptId,
      message: { role: 'user', content: text },
      permissionMode: 'bypassPermissions',
      origin: { kind: 'task-notification', producer: 'session-task', runId: id('run') },
      promptSource: 'system',
      turnOrigin: 'task_notification',
      turnPosition: { promptIndex: 0, turnIndex: this.turn },
      queueSkipAttachments: true,
    })
    return this.noise(text)
  }

  /** The parent's side of a subagent: the Agent tool call and the report that came back. */
  agent({ agentId, agentType, prompt = 'do the work', report = 'done' }) {
    return this.tool('Agent', { description: 'delegate', subagent_type: agentType, prompt, run_in_background: false }, {
      result: `[Subagent hand-back] ${report}`,
      toolUseResult: { status: 'completed', prompt, agentId, agentType, toolsUsed: ['Bash'], content: [{ type: 'text', text: report }], resolvedModel: this.model, totalToolUseCount: 1 },
    })
  }

  /** A tool call the person refused, followed by the marker Claude Code writes after it. */
  rejectedTool(name, input) {
    const toolUseId = id('toolu')
    const call = this.#assistant([{ type: 'tool_use', id: toolUseId, name, input, caller: { type: 'direct' } }], 'tool_use')
    this.#push({
      ...this.#common(),
      type: 'user',
      promptId: this.promptId,
      message: { role: 'user', content: [{ type: 'tool_result', content: REJECTED, is_error: true, tool_use_id: toolUseId }] },
      toolUseResult: 'User rejected tool use',
      toolDenialKind: 'user-rejected',
      sourceToolAssistantUUID: call.uuid,
    })
    return this.interrupt(INTERRUPT_FOR_TOOL_USE)
  }

  /**
   * A Bash call refused before it ran with no person asked: by a hook's
   * `deny` (`by: 'hook'`) or by a deny rule of the permission settings
   * (`by: 'rule'`). Both lines are as Claude Code 2.1.311 wrote them in a
   * headless session on 2026-11-11, when this plugin's rules hook refused
   * `git add -A` and a project deny rule refused `rm -rf notes`: the result
   * is an error, the line is marked `toolDenialKind: "permission-rule"`,
   * `permissionDecision` says who decided, and no interrupt marker follows.
   */
  deniedBash(command, { by = 'hook' } = {}) {
    const toolUseId = id('toolu')
    const call = this.#assistant([{ type: 'tool_use', id: toolUseId, name: 'Bash', input: { command, description: 'run a command' }, caller: { type: 'direct' } }], 'tool_use')
    const said =
      by === 'hook'
        ? `PreToolUse:Bash hook error: Refused by the harness: this command was not run.\n\nRule \`git-add-all\`: "Files are added by explicit path."\nFound: ${command}`
        : `Permission to use Bash with command ${command} has been denied.`
    const decidedBy =
      by === 'hook'
        ? { decision: 'reject', source: 'hook', reasonType: 'hook', reasonCode: 'hook:PreToolUse' }
        : { decision: 'reject', source: 'config', reasonType: 'rule', ruleSource: 'projectSettings', reasonCode: 'rule:projectSettings' }
    return this.#push({
      ...this.#common(),
      type: 'user',
      promptId: this.promptId,
      message: { role: 'user', content: [{ type: 'tool_result', content: said, is_error: true, tool_use_id: toolUseId }] },
      toolUseResult: `Error: ${said}`,
      toolDenialKind: 'permission-rule',
      permissionDecision: decidedBy,
      sourceToolAssistantUUID: call.uuid,
    })
  }

  /** The marker Claude Code writes when a person interrupts a turn. */
  interrupt(text = INTERRUPT) {
    return this.#push({ ...this.#common(), type: 'user', promptId: this.promptId, message: { role: 'user', content: [{ type: 'text', text }] } })
  }

  /**
   * Text an agent writes before it goes on to call a tool. As seen live on
   * 2.1.311, such a line carries the stop reason of the message it belongs
   * to, `tool_use`: it does not end the turn.
   */
  narrate(text) {
    this.#assistant([{ type: 'text', text }], 'tool_use')
    return this
  }

  /** The message that ends a turn. */
  say(text) {
    this.#assistant([{ type: 'text', text }], 'end_turn')
    return this
  }

  /** Anything at all, written as is. Used for lines that are not JSON. */
  raw(text) {
    this.lines.push(text)
    return this
  }

  text() {
    return this.lines.map((l) => `${l}\n`).join('')
  }

  /** Write everything so far to `path`. */
  write(path) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, this.text())
    this.written = this.lines.length
    return path
  }

  /** Append what was added since the last write, as a later turn would. */
  flush(path) {
    appendFileSync(path, this.lines.slice(this.written).map((l) => `${l}\n`).join(''))
    this.written = this.lines.length
    return path
  }
}

/** Where Claude Code keeps a session's transcript and its subagents', given a projects directory. */
export function transcriptPaths(projectDir, sessionId) {
  return {
    main: join(projectDir, `${sessionId}.jsonl`),
    subagent: (agentId) => join(projectDir, sessionId, 'subagents', `agent-${agentId}.jsonl`),
    subagentMeta: (agentId) => join(projectDir, sessionId, 'subagents', `agent-${agentId}.meta.json`),
  }
}
