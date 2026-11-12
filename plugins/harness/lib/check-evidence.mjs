/**
 * What the transcripts show of a check: the proof, read from outside the
 * model.
 *
 * A transcript records every tool call an agent made and what came back.
 * From the session's transcript and those of its subagents this reads the
 * Bash commands that ran, with their exit codes, and the edits the file tools
 * made, in the order they happened. Nothing an agent wrote in a message is
 * read at all: a statement is never evidence.
 *
 * Three runs make the proof of a check: the declared test command exiting
 * non-zero before the first edit to a declared file, the same command exiting
 * zero after the last edit, and the suite command exiting zero after the last
 * edit. Everything is counted from the moment the check was declared: what
 * ran before that is proof of nothing.
 *
 * What a transcript cannot show is not guessed. A command whose exit status
 * is not the declared command's own (piped, followed by `||`, by `;` or by
 * another command) has an unknown result and is never a pass or a failure.
 * An edit made by a shell command (`sed -i`, a redirection) is not seen as an
 * edit, so the moment of it is not known here; the file it changed still
 * shows in the diff, which is checked apart from this.
 */

import { isAbsolute, relative } from 'node:path'
import { inFiles } from './check.mjs'
import { walked } from './gates/reach.mjs'
import { shellWords, splitCommands } from './test-commands.mjs'
import { listSubagents, readTranscript } from './transcript.mjs'

/** The tools that edit a file, and where the input of each names it. */
const EDITS = { Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' }
const COMMAND_SHOWN = 240
const clip = (text) => (text.length > COMMAND_SHOWN ? `${text.slice(0, COMMAND_SHOWN - 1)}…` : text)
const spaced = (text) => text.trim().replace(/\s+/g, ' ')

/** Whether two simple commands are the same command: the same words once the shell has read them, however they are quoted and spaced. */
function sameCommand(a, b) {
  const [wordsA, wordsB] = [shellWords(a), shellWords(b)]
  // A word made when the line runs is not known: such commands are the same only as they are typed.
  if (wordsA.includes(null) || wordsB.includes(null)) return spaced(a) === spaced(b)
  return wordsA.length === wordsB.length && wordsA.every((word, i) => word === wordsB[i])
}

const WHY_UNKNOWN = {
  '|': "its output is piped into another command, so the exit status is that command's",
  '||': 'a command joined to it by || runs when it fails, so its failure does not show in the exit status',
  '&': 'it is run in the background, so the line does not wait for its result',
  ';': "another command runs after it, so the exit status is not its own",
  '&&': "another command runs after it, so the exit status is not its own",
}

/**
 * Whether the Bash line `line` runs the declared command `declared`, and
 * whether the exit status of the line is that command's own:
 * `{ runs, known, why }`.
 *
 * The line and the declared command are read as the simple commands a shell
 * would run (`splitCommands`, `shellWords`), so quoting and spacing do not
 * matter. The result is known when the declared command is the last thing
 * the line runs and what stands before it is joined by `&&` or `;`:
 * `cd api && npm test`. Anywhere else on a line the command ran, and its
 * result is unknown.
 */
export function runOf(line, declared) {
  const [on, wanted] = [splitCommands(line), splitCommands(declared)]
  if (!wanted.length || on.length < wanted.length) return { runs: false, known: false }
  const startsAt = (i) => wanted.every((command, j) => sameCommand(on[i + j].text, command.text) && (j === wanted.length - 1 || on[i + j].then === '&&'))
  let found = -1
  for (let i = on.length - wanted.length; i >= 0 && found < 0; i--) if (startsAt(i)) found = i
  if (found < 0) return { runs: false, known: false }
  const after = on[found + wanted.length - 1].then
  if (after !== null) return { runs: true, known: false, why: WHY_UNKNOWN[after] ?? WHY_UNKNOWN[';'] }
  const before = found > 0 ? on[found - 1].then : null
  if (before === '||') return { runs: true, known: false, why: 'it runs only when the command before it fails' }
  if (before === '|') return { runs: true, known: false, why: 'it reads the output of another command, and the line is not the declared command alone' }
  return { runs: true, known: true }
}

/** The text of a tool result, which Claude Code writes as a string or as blocks of text. */
function resultText(content) {
  if (typeof content === 'string') return content
  return [].concat(content ?? []).map((block) => (typeof block?.text === 'string' ? block.text : '')).join('\n')
}

/**
 * Every tool call of one transcript that ran and came back, in order:
 * `{ id, name, input, started, finished, failed, exit, session_id, agent_id }`.
 * `exit` is the exit code of a Bash call: 0 when it did not fail, the code
 * Claude Code wrote in front of its output when it did, and `null` when it
 * failed with none (stopped, timed out, or not run at all). A call a person
 * refused never ran and is left out.
 */
export function callsOf(path, { sessionId = null, agentId = null } = {}) {
  const open = new Map()
  const done = []
  let clock = 0
  readTranscript(path, (entry) => {
    // A session's own transcript may hold lines of its subagents: they are read from the subagents' own files.
    if (agentId === null && entry.isSidechain === true) return
    const at = Date.parse(entry.timestamp)
    if (Number.isFinite(at)) clock = at
    const blocks = [].concat(entry.message?.content ?? [])
    if (entry.type === 'assistant') {
      for (const block of blocks) {
        if (block?.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string' && !open.has(block.id)) open.set(block.id, { id: block.id, name: block.name, input: block.input ?? {}, started: clock })
      }
    } else if (entry.type === 'user' && typeof entry.message?.content !== 'string') {
      const refused = entry.toolDenialKind === 'user-rejected' || entry.toolUseResult === 'User rejected tool use'
      for (const block of blocks) {
        const call = block?.type === 'tool_result' ? open.get(block.tool_use_id) : null
        if (!call || call.finished !== undefined) continue
        call.finished = clock
        if (refused) continue
        const failed = block.is_error === true
        const code = failed ? /^\s*(?:Error:\s*)?Exit code (\d+)/.exec(resultText(block.content))?.[1] : '0'
        done.push({ ...call, failed, exit: code === undefined ? null : Number(code), session_id: typeof entry.sessionId === 'string' ? entry.sessionId : sessionId, agent_id: agentId })
      }
    }
  })
  return done
}

/** Every tool call of the sessions whose transcripts are given, and of their subagents. */
function allCalls(transcripts) {
  const calls = []
  const seen = new Set()
  for (const { session_id: sessionId, path } of transcripts) {
    if (typeof path !== 'string' || seen.has(path)) continue
    seen.add(path)
    calls.push(...callsOf(path, { sessionId }))
    for (const sub of listSubagents(path)) calls.push(...callsOf(sub.path, { sessionId, agentId: sub.agentId }))
  }
  return calls
}

/** `path` from the top of the repository at `root`, or `null` when it is not inside it. */
function inRepo(root, path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return null
  for (const [from, to] of [[root, path], [walked(root) ?? root, walked(path) ?? path]]) {
    const rel = relative(from, to)
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return rel
  }
  return null
}

const iso = (ms) => new Date(ms).toISOString()
const who = ({ session_id, agent_id }) => ({ session_id, agent_id })
const asRun = (call) => ({ tool_use_id: call.id, ...who(call), command: clip(call.input.command), exit: call.exit, started: iso(call.started), at: iso(call.finished) })

/**
 * What the transcripts show for `contract` in the repository at `root`, from
 * `since` (the time the check was declared) on.
 *
 * - `red`: the last run of the test command that exited non-zero before the
 *   first edit to a declared file, or `null`.
 * - `green`: the last run of the test command, when it exited zero and
 *   started after the last edit; else `null`. `last_test` is that last run
 *   whatever its result, and `unknown_test` the last run whose result could
 *   not be told, with `why`.
 * - `suite`, `last_suite`, `unknown_suite`: the same for the suite command.
 * - `cannot_fail`: the first run of the test command, when it exited zero
 *   with no edit to a declared file before it. A test that passes on the
 *   code as it was cannot show the change works.
 * - `first_edit`, `last_edit`: the first edit to a declared file, and the
 *   last edit to any file of the repository.
 * - `builders`: every agent that edited a file of the repository or made the
 *   red run, as `{ session_id, agent_id }`: the agents that built the work.
 */
export function evidenceOf({ contract, since, root, transcripts }) {
  const from = Date.parse(since)
  const calls = allCalls(transcripts)
    .filter((call) => !(call.started < from))
    .sort((a, b) => a.finished - b.finished || a.started - b.started)

  const runs = { test: [], suite: [] }
  const unknown = { test: null, suite: null }
  const edits = []
  for (const call of calls) {
    if (call.name === 'Bash' && typeof call.input.command === 'string') {
      for (const [kind, declared] of [['test', contract.test_command], ['suite', contract.suite_command]]) {
        const run = runOf(call.input.command, declared)
        if (!run.runs) continue
        if (run.known && call.exit !== null) runs[kind].push(call)
        else unknown[kind] = { ...asRun(call), why: run.known ? 'the call failed with no exit code: it was stopped, timed out or not run' : run.why }
      }
    } else if (EDITS[call.name] && !call.failed) {
      const file = root ? inRepo(root, call.input[EDITS[call.name]]) : null
      if (file) edits.push({ ...call, file })
    }
  }

  const asEdit = (edit) => (edit ? { file: edit.file, tool_use_id: edit.id, ...who(edit), started: iso(edit.started), at: iso(edit.finished) } : null)
  const firstOwned = edits.filter((edit) => inFiles(contract.files, edit.file)).sort((a, b) => a.started - b.started)[0] ?? null
  const lastEdit = edits.at(-1) ?? null
  const beforeWork = (run) => !firstOwned || run.finished <= firstOwned.started
  const afterWork = (run) => !lastEdit || run.started >= lastEdit.finished

  const first = [...runs.test].sort((a, b) => a.started - b.started)[0] ?? null
  const red = runs.test.filter((run) => run.exit !== 0 && beforeWork(run)).at(-1) ?? null
  const lastTest = runs.test.at(-1) ?? null
  const lastSuite = runs.suite.at(-1) ?? null

  const builders = []
  for (const call of [...edits, ...(red ? [red] : [])].sort((a, b) => a.started - b.started)) {
    if (!builders.some((known) => known.session_id === call.session_id && known.agent_id === call.agent_id)) builders.push(who(call))
  }

  return {
    red: red ? asRun(red) : null,
    green: lastTest && lastTest.exit === 0 && afterWork(lastTest) ? asRun(lastTest) : null,
    suite: lastSuite && lastSuite.exit === 0 && afterWork(lastSuite) ? asRun(lastSuite) : null,
    last_test: lastTest ? asRun(lastTest) : null,
    last_suite: lastSuite ? asRun(lastSuite) : null,
    unknown_test: unknown.test,
    unknown_suite: unknown.suite,
    cannot_fail: first && first.exit === 0 && beforeWork(first) ? asRun(first) : null,
    first_edit: asEdit(firstOwned),
    last_edit: asEdit(lastEdit),
    builders,
  }
}
