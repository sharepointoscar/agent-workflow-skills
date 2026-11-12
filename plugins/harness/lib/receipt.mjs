/**
 * The change receipt: one record per task of how its result was produced.
 *
 * A receipt is built from the transcripts Claude Code writes, never by the
 * model. Each agent that worked on the task contributes one entry, its "run":
 * the session's own agent, and every subagent. A run is rebuilt from its
 * transcript each time, so writing the receipt again changes nothing unless
 * the work did.
 *
 * Every count has one definition, stated where it is computed. A receipt holds
 * no cost, price or usage figure, and none may be added.
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { cdTargets, gitCommands, workTreeOf } from './git.mjs'
import { parseHandoff, totalHandoffs } from './handoff.mjs'
import { tildify } from './home.mjs'
import { taskFolder } from './receipt-place.mjs'
import { fileSafe } from './task.mjs'
import { testRunner, unknownResultReason } from './test-commands.mjs'
import { readTranscript } from './transcript.mjs'

export const SCHEMA = 'harness-receipt/1'

/** The file whose hash is the version of the global rules. */
export const RULES_PATH = '~/.claude/CLAUDE.md'

/** What Claude Code writes into a transcript when a person interrupts a turn. */
const INTERRUPT_MARKER = '[Request interrupted by user'

/** How a transcript records a person typing this plugin's receipt command. */
const RECEIPT_COMMAND = /<command-name>\/harness:receipt<\/command-name>/

/**
 * How Claude Code marks a tool call that a rule refused before it ran, with
 * no person asked: `toolDenialKind` is `permission-rule`. Seen live on Claude
 * Code 2.1.311 in a headless session (2026-11-11) for a hook's `deny`
 * (`permissionDecision.source` is `hook`) and for a deny rule of the
 * permission settings (`source` is `config`). The result is written as an
 * error, but the call did not run.
 */
const REFUSED_BY_A_RULE = 'permission-rule'

/**
 * What refuses a tool call without a person, among the refusals Claude Code
 * writes like a person's (`toolDenialKind` is `user-rejected`): the
 * permission settings (`config`, seen live on Claude Code 2.1.311 in a
 * headless session, where a call that needs approval has nobody to ask).
 * `permissionDecision` says who decided. Only a source seen in a real
 * transcript is listed: a refusal marked like a person's with any other
 * source is counted as a person's. How a gate set to `ask` is written when
 * nobody is there to answer was not seen, so it is not guessed.
 */
const NOT_A_PERSON = ['config']

/** Whether transcript line `entry` holds the result of a tool call that was refused, by a person or by a rule, and so did not run. */
const wasRefused = (entry) => entry.toolDenialKind === 'user-rejected' || entry.toolDenialKind === REFUSED_BY_A_RULE || entry.toolUseResult === 'User rejected tool use'

/** Whether the refusal on transcript line `entry` was made by a hook or by the settings, not by a person. */
const refusedByNobody = (entry) => entry.toolDenialKind === REFUSED_BY_A_RULE || (entry.permissionDecision?.decision === 'reject' && NOT_A_PERSON.includes(entry.permissionDecision.source))

const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const clip = (text, max = 300) => (text.length > max ? `${text.slice(0, max)}…` : text)
const sortKeys = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
const addOnce = (list, value) => {
  if (typeof value === 'string' && value && !list.includes(value)) list.push(value)
}
const stable = (value) =>
  JSON.stringify(value, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? sortKeys(v) : v))

/**
 * `<harness home>/receipts/<host>/<owner>/<repo>/<task>.json`, host, owner
 * and name in lower case, or `receipts/<folder>/<task>.json` for a
 * repository with no remote. `repoName` is the repository's name from
 * `repoContext()`. A folder made in mixed case before is still the one
 * (`taskFolder()`).
 */
export function receiptPath(home, repoName, taskKey) {
  const file = `${fileSafe(taskKey)}.json`
  return join(taskFolder(home, 'receipts', repoName, file), file)
}

/** The version of the global rules: the SHA-256 of `~/.claude/CLAUDE.md`, or `null` when there is no such file. */
export function rulesVersion() {
  try {
    return { path: RULES_PATH, sha256: sha256(readFileSync(join(homedir(), '.claude', 'CLAUDE.md'))) }
  } catch {
    return { path: RULES_PATH, sha256: null }
  }
}

/**
 * Where a git command moves HEAD to: a branch name; `HEAD` for a detached
 * HEAD; `null` when the command may change the branch and does not say to
 * which (`git checkout <name>`, where the name may be a file, and
 * `git checkout -`); `undefined` when it is not a change of branch at all.
 */
function switchTarget({ verb, args }) {
  if (verb !== 'checkout' && verb !== 'switch') return undefined
  const words = []
  let detached = false
  let tracking = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') {
      // `git checkout <branch> --` names a branch; anything after `--` is a file.
      return i === args.length - 1 && words.length === 1 ? words[0] : undefined
    }
    if (['-b', '-B', '-c', '-C', '--create', '--force-create', '--orphan'].includes(arg)) return typeof args[i + 1] === 'string' ? args[i + 1] : null
    if (arg === '--detach' || arg === '-d') detached = true
    else if (arg === '-t' || (typeof arg === 'string' && arg.startsWith('--track'))) tracking = true
    else if (arg === null || arg === '-') words.push(null)
    else if (!arg.startsWith('-')) words.push(arg)
  }
  if (detached) return 'HEAD'
  if (!words.length) return undefined
  if (tracking) return null // the branch is named after the remote one, which the line does not spell out
  if (verb === 'switch') return words[0]
  // `git checkout <name>` is a branch or a file; with more words it is files from a commit.
  return words.length === 1 ? null : undefined
}

/**
 * How many lines a command that may have changed branch is waited on for the
 * branch on the lines to bear it out. The recorded branch was seen to follow a
 * checkout one line late; after this many lines with no change, the command
 * changed nothing.
 */
const BORNE_OUT_WITHIN = 3

/**
 * Build one agent's run from its transcript.
 *
 * `role` is `main` for the session's own agent and `subagent` otherwise.
 * `agentType` and `effort` are what the hook was told; the transcript's own
 * record is used where the hook was told nothing. `lastMessage` is the
 * agent's final message as the hook was handed it, which reaches the
 * transcript only after the hook has run.
 *
 * Returns `{ found, cwd, run, … }`. `found` is false when the transcript does
 * not exist. `cwd` is the last working directory the transcript records, which
 * is where the agent's work belongs when nothing says otherwise.
 * `run.files_read` still holds absolute paths: pass the run to `localize()`
 * once the repository is known.
 *
 * What says otherwise is returned beside the run, for the hook to file it by:
 * `firstPrompt`, the text of the first prompt (a subagent's brief), whose
 * first line may be a `HARNESS-TASK` line; `shell`, every Bash command that
 * ran, with the directory it ran in and whether it failed; `touched`, the
 * paths its tools were pointed at; `startCwd`, the first directory recorded;
 * and `split()`, the same run cut by the branch that was checked out.
 */
export function buildRun({ transcriptPath, role, sessionId, agentId = null, agentType = null, effort = null, lastMessage = null }) {
  const spoke = [] // every reply of the agent: { at, model, effort }
  const requestedModels = []
  const requestedEfforts = []
  const calls = [] // every tool call, in order: { id, name, input, cwd, at, line }
  const seenCalls = new Set()
  const failed = new Map() // tool call id -> whether its result was an error
  const refused = new Set() // tool call ids that were refused, by a person, a hook or the settings, and so did not run
  const instructions = new Map()
  const prompts = new Map() // prompt id -> where its first line is
  const unnumberedPrompts = [] // where each prompt with no id is
  const stamps = [] // the branch recorded on each line: { at, branch }
  const interruptedAt = []
  const rejectedAt = []
  const correctedAt = []
  const open = [] // refusals not yet matched to the interrupt marker that follows them
  let attributedType = null
  let reported = null // the latest handoff line found in the transcript
  let cwd = null
  let startCwd = null
  let firstPrompt = null
  // Inside a turn that only prints the receipt. Such a turn is not part of the
  // work: nothing in it is counted, or reading a receipt would change it.
  let looking = false
  // Where in the transcript: one more for every line and for every tool call,
  // so what came before a call can be told from what came after it.
  let at = 0

  // A refused tool call and the "interrupted for tool use" marker written right
  // after it are one act by the person. A refusal with nothing after it (the
  // person refused and said why, and the turn went on) is a correction too.
  const settle = () => correctedAt.push(...open.splice(0))

  const stats = readTranscript(transcriptPath, (entry) => {
    if (role === 'main' && entry.isSidechain === true) return
    at += 1
    if (typeof entry.cwd === 'string' && entry.cwd) cwd = entry.cwd
    startCwd ??= cwd
    if (typeof entry.gitBranch === 'string' && entry.gitBranch) stamps.push({ at, branch: entry.gitBranch })

    if (entry.type === 'assistant') {
      if (looking) return
      settle()
      const line = at
      spoke.push({ at, model: entry.message?.model, effort: entry.effort })
      if (!attributedType && typeof entry.attributionAgent === 'string') attributedType = entry.attributionAgent
      for (const block of [].concat(entry.message?.content ?? [])) {
        // A message that ends a turn may end with the handoff line.
        if (block?.type === 'text' && entry.message?.stop_reason !== 'tool_use') reported = parseHandoff(block.text) ?? reported
        if (block?.type !== 'tool_use' || typeof block.name !== 'string' || seenCalls.has(block.id)) continue
        seenCalls.add(block.id)
        calls.push({ id: block.id, name: block.name, input: block.input ?? {}, cwd, at: ++at, line })
        // In auto mode a subagent delivers its report through this tool
        // instead of as text (Claude Code hooks reference; not seen live).
        if (block.name === 'SubagentHandback') reported = parseHandoff(block.input?.message) ?? reported
      }
      return
    }

    if (entry.type === 'user') {
      const content = entry.message?.content
      const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : [].concat(content ?? [])
      const results = blocks.filter((b) => b?.type === 'tool_result')
      if (results.length) {
        if (looking) return
        for (const result of results) failed.set(result.tool_use_id, result.is_error === true)
        if (wasRefused(entry)) {
          // Refused, so it did not run, whoever refused it.
          for (const result of results) refused.add(result.tool_use_id)
          if (refusedByNobody(entry)) {
            settle()
          } else {
            rejectedAt.push(at)
            open.push(at)
          }
        } else {
          settle()
        }
        return
      }
      const text = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n')
      if (entry.isMeta !== true) firstPrompt ??= text
      if (text.startsWith(INTERRUPT_MARKER)) {
        if (looking) return
        interruptedAt.push(at)
        correctedAt.push(at)
        if (text.includes('for tool use')) open.length = 0
        else settle()
        return
      }
      if (entry.isMeta === true) return
      settle()
      // A turn Claude Code starts itself is written as a user line too, with a
      // prompt id of its own: the notice that a background subagent finished
      // is one (seen live on 2.1.311). No person typed it, so it is not a
      // prompt; the work it sets off is work like any other.
      if (entry.promptSource === 'system' || entry.origin?.kind === 'task-notification') {
        looking = false
        return
      }
      looking = RECEIPT_COMMAND.test(text)
      if (looking) return
      // One prompt is one promptId, however many lines Claude Code writes for it.
      if (typeof entry.promptId !== 'string') unnumberedPrompts.push(at)
      else if (!prompts.has(entry.promptId)) prompts.set(entry.promptId, at)
      return
    }

    if (entry.type === 'attachment' && entry.attachment?.type === 'instructions') {
      for (const file of [].concat(entry.attachment.files ?? [])) {
        if (typeof file?.path !== 'string') continue
        instructions.set(tildify(file.path), { path: tildify(file.path), type: file.type ?? null, loaded_sha256: sha256(String(file.content ?? '')) })
      }
      return
    }

    // The request is recorded before the reply, so a turn whose reply has not
    // reached the transcript yet still names its model and effort.
    if (entry.type === 'api-request') {
      addOnce(requestedModels, entry.params?.model)
      addOnce(requestedEfforts, entry.params?.output_config?.effort)
    }
  })
  if (!stats.found) return { found: false, cwd: null, startCwd: null, firstPrompt: null, shell: [], touched: [], run: null, split: () => null }
  settle()

  // Test commands and retries look only at calls that ran and have a result.
  const ran = [] // what each such call adds: { at, test, key, tool, input, isRetry }
  const lastFailed = new Map()
  const shell = []
  const touched = []
  for (const call of calls) {
    // A refused call did not run: its path is no sign of where the agent
    // worked, and its command is neither a test run nor an attempt.
    if (refused.has(call.id)) continue
    for (const key of ['file_path', 'notebook_path', 'path']) if (typeof call.input[key] === 'string' && isAbsolute(call.input[key])) touched.push(call.input[key])
    if (!failed.has(call.id)) continue
    const didFail = failed.get(call.id)
    const command = call.name === 'Bash' && typeof call.input.command === 'string' ? call.input.command : null
    let test = null
    if (command) {
      shell.push({ command, cwd: call.cwd, failed: didFail, at: call.at, line: call.line })
      // A test command has one of three results. All a transcript records is
      // whether the whole command line failed, so the result is `unknown`,
      // with the reason, wherever that is not the test runner's own result.
      const runner = testRunner(command)
      const why = runner ? unknownResultReason(command) : null
      if (runner) test = why ? { command: clip(command), runner, result: 'unknown', why } : { command: clip(command), runner, result: didFail ? 'failed' : 'passed' }
    }
    // A retry is a call identical to the agent's previous attempt at the same
    // thing, made after that attempt failed. Bash calls are compared by their
    // command; other tools by their whole input.
    const text = command ?? stable(call.input)
    const key = `${call.name}\u0000${text}`
    ran.push({ at: call.at, test, key, tool: call.name, input: clip(text), isRetry: lastFailed.get(key) === true })
    lastFailed.set(key, didFail)
  }

  const named = (lines, pick) => {
    const names = []
    for (const line of lines) addOnce(names, pick(line))
    return names
  }
  const allModels = named(spoke, (line) => line.model)
  const allEfforts = named(spoke, (line) => line.effort)

  /**
   * The run made of what happened where `has(at)` holds. `isLast` is whether
   * that includes the end of the run: what belongs to the run as a whole (the
   * handoff line, the lines that could not be read) goes with its end.
   */
  const make = (has, isLast) => {
    // Tools used: every call the agent made, including ones that failed or were refused.
    const tools = {}
    const filesRead = {}
    for (const call of calls) {
      if (!has(call.at)) continue
      tools[call.name] = (tools[call.name] ?? 0) + 1
      // Files read as context: the files the Read tool was pointed at. A Read
      // the person refused never ran, so its file was not read.
      if (call.name === 'Read' && typeof call.input.file_path === 'string' && !refused.has(call.id)) filesRead[call.input.file_path] = (filesRead[call.input.file_path] ?? 0) + 1
    }
    const testCommands = []
    const attempts = new Map()
    for (const done of ran) {
      if (!has(done.at)) continue
      if (done.test) testCommands.push(done.test)
      const group = attempts.get(done.key) ?? { tool: done.tool, input: done.input, attempts: 0, retries: 0 }
      group.attempts += 1
      if (done.isRetry) group.retries += 1
      attempts.set(done.key, group)
    }
    const here = spoke.filter((line) => has(line.at))
    const models = named(here, (line) => line.model)
    const efforts = named(here, (line) => line.effort)
    const count = (places) => places.filter((place) => has(place)).length
    return {
      session_id: sessionId,
      agent_id: agentId,
      role,
      agent_type: agentType ?? attributedType ?? null,
      models: models.length ? models : allModels.length ? allModels : requestedModels,
      effort: efforts.length ? efforts : allEfforts.length ? allEfforts : requestedEfforts.length ? requestedEfforts : effort ? [effort] : [],
      tools: sortKeys(tools),
      files_read: filesRead,
      instructions: [...instructions.values()],
      test_commands: testCommands,
      retries: [...attempts.values()].filter((g) => g.retries > 0),
      // Prompts a person typed. A subagent is prompted by its parent, not by a person.
      user_prompts: role === 'main' ? count([...prompts.values(), ...unnumberedPrompts]) : 0,
      user_corrections: { interrupts: count(interruptedAt), rejected_tool_calls: count(rejectedAt), total: count(correctedAt) },
      // What the agent itself reported on the last line of its handoff, or null.
      handoff: isLast ? (parseHandoff(lastMessage) ?? reported) : null,
      malformed_lines: isLast ? stats.malformed : 0,
      transcript: tildify(transcriptPath),
    }
  }

  /**
   * The run cut by the branch that was checked out when each thing in it
   * happened, or `null` when the transcript records no branch.
   *
   * Two things in a transcript say which branch that was, and both are used.
   *
   * The branch recorded on every line says which branch. It is the branch of
   * the directory the session started in, whose work tree is `startRoot`, and
   * it follows a change a line or so late, so it does not say where exactly
   * the change was.
   *
   * The agent's own `git checkout` and `git switch` commands that ran in that
   * work tree say where. One that names the branch it makes or moves to cuts
   * the run right after that call. One that does not (`git checkout <name>`,
   * where the name may be a file) cuts it there only if the recorded branch
   * changes within the next lines. A change of the recorded branch with no
   * such command before it, made outside the session, cuts the run at the
   * first line that carries the new branch. The call that changes the branch
   * is itself counted under the branch it started on.
   *
   * `nowBranch` is the branch checked out there now, `HEAD` for none. It
   * settles the one change no line can show: a checkout that was the last
   * thing the run did.
   *
   * Returns `{ branches, final, hasWork(names), runFor(names, isLast) }`:
   * every branch the run was on in order, with `HEAD` for a detached HEAD;
   * the one it ended on; whether anything was done on the branches `names`, a
   * set; and the run made of what was done on them.
   */
  const split = ({ startRoot, nowBranch }) => {
    if (!stamps.length) return null
    const changes = [] // the agent's own commands that may have changed the branch: { at, line, to }
    for (const call of shell) {
      if (call.failed) continue
      for (const git of gitCommands(call.command, call.cwd)) {
        const to = switchTarget(git)
        if (to === undefined || (git.dir !== null && workTreeOf(git.dir) !== startRoot)) continue
        // A command whose directory the line does not spell out may have run anywhere.
        changes.push({ at: call.at, line: call.line, to: git.dir === null ? null : to })
      }
    }

    const cuts = [{ after: 0, branch: stamps[0].branch }]
    let current = stamps[0].branch
    let lastStamp = current
    let pending = null // the latest command that may have changed the branch, not yet borne out
    let waited = 0
    const cut = (after, branch) => {
      if (branch !== current) cuts.push({ after, branch })
      current = branch
      pending = null
    }
    const told = (change) => {
      if (change.to !== null) cut(change.at, change.to)
      else [pending, waited] = [change, 0]
    }
    let next = 0
    for (const stamp of stamps) {
      for (; next < changes.length && changes[next].line < stamp.at; next++) told(changes[next])
      if (stamp.branch === lastStamp) {
        if (pending && stamp.at > pending.line && ++waited >= BORNE_OUT_WITHIN) pending = null
        continue
      }
      lastStamp = stamp.branch
      if (stamp.branch === current) {
        pending = null
        continue
      }
      // The line that first carries the new branch may itself hold the command that changed it.
      const own = changes.slice(next).filter((change) => change.line === stamp.at)
      cut(own.length ? own.at(-1).at : pending ? pending.at : stamp.at - 1, stamp.branch)
      next += own.length
    }
    for (; next < changes.length; next++) told(changes[next])
    if (pending && nowBranch && nowBranch !== current) cut(pending.at, nowBranch)

    const branchAt = (place) => {
      let branch = cuts[0].branch
      for (const { after, branch: to } of cuts) if (place > after) branch = to
      return branch
    }
    const on = (names) => (place) => names.has(branchAt(place))
    const places = [...calls.map((call) => call.at), ...(role === 'main' ? [...prompts.values(), ...unnumberedPrompts] : []), ...correctedAt]
    return {
      branches: [...new Set(cuts.map(({ branch }) => branch))],
      final: current,
      hasWork: (names) => places.some(on(names)),
      runFor: (names, isLast) => make(on(names), isLast),
    }
  }

  return { found: true, cwd, startCwd, firstPrompt, shell, touched, run: make(() => true, true), split }
}

/**
 * The text of the first prompt in the transcript at `transcriptPath` and the
 * first directory it records, read from its first lines only. `text` is
 * `null` when the transcript is missing or holds no prompt yet.
 */
export function firstPromptOf(transcriptPath) {
  const first = { text: null, cwd: null }
  readTranscript(transcriptPath, (entry) => {
    if (entry.isSidechain === true) return
    if (typeof entry.cwd === 'string' && entry.cwd) first.cwd ??= entry.cwd
    if (entry.type !== 'user' || entry.isMeta === true) return
    const content = entry.message?.content
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : [].concat(content ?? [])
    if (blocks.some((b) => b?.type === 'tool_result')) return
    first.text = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n')
    return false
  })
  return first
}

/**
 * The directories in which the run made a commit, oldest first: every
 * `git commit` in a Bash command that did not fail, where the command line
 * itself says which directory it ran in.
 */
export function commitDirs(built) {
  return built.shell.filter((call) => !call.failed).flatMap((call) => gitCommands(call.command, call.cwd).filter((git) => git.verb === 'commit' && git.dir).map((git) => git.dir))
}

/**
 * Every directory the run can be seen to have worked in, the most telling
 * first: where it committed (the latest first), where it ran git, where it
 * moved to with `cd`, the files its tools were pointed at, and the
 * directories its transcript records.
 */
export function workedDirs(built) {
  const ranGit = built.shell.flatMap((call) => gitCommands(call.command, call.cwd).map((git) => git.dir))
  const movedTo = built.shell.flatMap((call) => cdTargets(call.command, call.cwd))
  return [...new Set([...commitDirs(built).reverse(), ...ranGit.reverse(), ...movedTo.reverse(), ...built.touched.map((path) => dirname(path)), built.cwd, built.startCwd].filter(Boolean))]
}

/** Whether a run holds any work: a prompt from a person or a tool call. */
export function didWork(run) {
  return run.user_prompts > 0 || Object.keys(run.tools).length > 0
}

/**
 * Name the files a run read the way a person would: relative to the
 * repository when inside it, from `~` when under the home directory.
 */
export function localize(run, repoRoot) {
  const named = {}
  for (const [path, count] of Object.entries(run.files_read)) {
    const inside = isAbsolute(path) && repoRoot ? relative(repoRoot, path) : path
    const outside = !inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)
    const name = outside ? tildify(path) : inside.split(sep).join('/')
    named[name] = (named[name] ?? 0) + count
  }
  run.files_read = sortKeys(named)
  return run
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** What a test command's `result` can be. */
const TEST_RESULTS = ['passed', 'failed', 'unknown']

/** Whether `run` holds everything the totals and the summary are computed from. */
const isRun = (run) =>
  isRecord(run) &&
  typeof run.session_id === 'string' &&
  typeof run.role === 'string' &&
  ['models', 'effort', 'instructions', 'test_commands', 'retries'].every((key) => Array.isArray(run[key])) &&
  run.test_commands.every((test) => isRecord(test) && TEST_RESULTS.includes(test.result)) &&
  ['tools', 'files_read', 'user_corrections'].every((key) => isRecord(run[key])) &&
  ['user_prompts', 'malformed_lines'].every((key) => typeof run[key] === 'number') &&
  typeof run.user_corrections.total === 'number'

/**
 * Whether `value` is a receipt this version wrote and can read: the schema it
 * names, its totals, and every agent whole. A file that is JSON but is not
 * this is damaged, and is rebuilt rather than added to.
 */
export function isReceipt(value) {
  return isRecord(value) && value.schema === SCHEMA && isRecord(value.counts) && isRecord(value.tools) && isRecord(value.rules) && Array.isArray(value.agents) && value.agents.every(isRun)
}

/** How an entry came to be filed in its receipt, `filed_by`, in the order shown, and the words for each. */
const FILED_BY = { own_line: 'own HARNESS-TASK line', session_line: "session's HARNESS-TASK line", commits: 'commits', directory: 'directory' }

/**
 * One line that says how the agents of `receipt` came to be filed in it,
 * for the receipt view: how many by their own `HARNESS-TASK` line, by their
 * session's line, by where their commits landed and by the directory they
 * worked in, and how many of them under a host that only the harness home
 * told. Beside a line, how many of its agents had no checkout of the
 * repository among the directories they worked in: their work there is
 * claimed, not seen. An entry written before this was recorded is counted
 * as not recorded. Counts and fixed words only, like the rest of the
 * summary, of which it is the last line (`renderSummary()`).
 */
export function filedLine(receipt) {
  const count = (pick) => receipt.agents.filter(pick).length
  const claimed = (how) => count((agent) => agent.filed_by === how && agent.checkout === 'not_found')
  const ways = Object.entries(FILED_BY).map(([how, words]) => [words, count((agent) => agent.filed_by === how), claimed(how)])
  ways.push(['not recorded', count((agent) => !Object.hasOwn(FILED_BY, agent.filed_by ?? '')), 0])
  const said = ways.filter(([, n]) => n > 0).map(([words, n, unseen]) => `${words} ×${n}${unseen ? ` (${unseen} claimed, no checkout seen)` : ''}`)
  const lookedUp = count((agent) => agent.host_from === 'harness_home')
  return `- Filed by: ${said.length ? said.join(', ') : 'no agent recorded'}${lookedUp ? `; host taken from the harness home ×${lookedUp}` : ''}`
}

/** What tells one agent's entry in a receipt from another's: its session and, for a subagent, its own id. */
export const runKey = (run) => `${run.session_id}\u0000${run.agent_id ?? ''}`

/** Whether two entries say the same of an agent's run. */
export const isSameRun = (a, b) => stable(a) === stable(b)

const total = (agents, pick) => agents.reduce((sum, agent) => sum + pick(agent), 0)

/**
 * The totals across every run: the block two receipts are compared by.
 * The keys and their order are fixed, so two receipts line up count for count.
 */
export function countsOf(agents) {
  const tests = agents.flatMap((a) => a.test_commands)
  return {
    sessions: new Set(agents.map((a) => a.session_id)).size,
    agents: agents.length,
    subagents: agents.filter((a) => a.role === 'subagent').length,
    tool_calls: total(agents, (a) => Object.values(a.tools).reduce((x, y) => x + y, 0)),
    files_read: new Set(agents.flatMap((a) => Object.keys(a.files_read))).size,
    test_commands: tests.length,
    tests_passed: tests.filter((t) => t.result === 'passed').length,
    tests_failed: tests.filter((t) => t.result === 'failed').length,
    tests_unknown: tests.filter((t) => t.result === 'unknown').length,
    retries: total(agents, (a) => a.retries.reduce((x, r) => x + r.retries, 0)),
    user_prompts: total(agents, (a) => a.user_prompts),
    user_corrections: total(agents, (a) => a.user_corrections.total),
    ...totalHandoffs(agents.map((a) => a.handoff)),
    malformed_lines: total(agents, (a) => a.malformed_lines),
  }
}

/** What follows from a receipt's entries: its sessions, its totals and its tools. */
function totalsOf(agents) {
  const tools = {}
  for (const agent of agents) for (const [name, count] of Object.entries(agent.tools)) tools[name] = (tools[name] ?? 0) + count
  return { session_ids: [...new Set(agents.map((a) => a.session_id))], counts: countsOf(agents), tools: sortKeys(tools) }
}

/**
 * `receipt` holding `agents` in place of its own entries, with the totals that
 * follow from them. What it says of the task, the repository and its commits
 * is kept: an entry that is carried in from another file, or taken out to be
 * filed elsewhere, changes none of that.
 */
export function withAgents(receipt, agents, now) {
  return { ...receipt, updated_at: now, ...totalsOf(agents), agents }
}

/**
 * Fold freshly built runs into the task's receipt and return the new receipt.
 *
 * A run replaces the earlier entry for the same agent of the same session, in
 * place; any other entry is kept as it was. What only the hook is told (the
 * agent type, the effort, a handoff line not yet in the transcript) survives
 * a rebuild that was told nothing.
 *
 * `ctx.root` is `null` for work filed by a `HARNESS-TASK` line whose
 * repository was not found on this machine. Nothing is known about a branch
 * or a commit then, so what an earlier stop recorded about them is kept.
 */
export function mergeReceipt(existing, { ctx, task, runs, rules, rollback, uncommitted, check, rounds, now }) {
  const entries = new Map((isReceipt(existing) ? existing.agents : []).map((run) => [runKey(run), run]))
  for (const run of runs) {
    const before = entries.get(runKey(run))
    entries.set(runKey(run), {
      ...run,
      agent_type: run.agent_type ?? before?.agent_type ?? null,
      effort: run.effort.length ? run.effort : (before?.effort ?? []),
      handoff: run.handoff ?? before?.handoff ?? null,
    })
  }
  const agents = [...entries.values()]

  const known = ctx.root === null && isReceipt(existing) ? existing : null
  return {
    schema: SCHEMA,
    task: task.key,
    issue: task.issue,
    feature: task.feature ?? null,
    host: known ? (known.host ?? null) : (ctx.host ?? null),
    repo: known ? known.repo : ctx.name,
    remote: known ? known.remote : ctx.remote,
    branch: known ? known.branch : ctx.branch,
    updated_at: now,
    rules,
    accepted_commit: known ? known.accepted_commit : ctx.head,
    rollback_commit: known ? known.rollback_commit : rollback.sha,
    rollback_basis: known ? known.rollback_basis : rollback.basis,
    uncommitted_files: known ? known.uncommitted_files : uncommitted,
    // What the check of the task showed when this was written (`checkResult()` in `lib/check-state.mjs`), or `null` for a task with none. A stop that could not work it out hands none, and what the receipt has is kept.
    check: check !== undefined ? check : isReceipt(existing) ? (existing.check ?? null) : null,
    // The repair rounds of the task when this was written (`roundsResult()` in `lib/rounds.mjs`): how many QA failed and the work changed after, the limit, and each round a person released. Kept, as the check is, when a stop hands none.
    rounds: rounds !== undefined ? rounds : isReceipt(existing) ? (existing.rounds ?? null) : null,
    ...totalsOf(agents),
    agents,
  }
}
