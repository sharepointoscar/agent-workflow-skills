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
 *
 * A file is edited by a file tool, or by a shell command whose line spells
 * the write out: a redirection, `sed -i`, `tee`, `cp`, `mv`, `rm`,
 * `git checkout -- <file>`, `git restore`, `git mv`, `git rm`. Whether any
 * other command (a script, `git apply`, a code generator) wrote a declared
 * file is not guessed from its line. The hook notes the declared files
 * before every run of the test and of the suite (`lib/check-tree.mjs`), and
 * a file that differs from one note to the next, with no edit seen in
 * between, changed between those two runs: it counts as an edit that
 * happened somewhere between them.
 */

import { statSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { inFiles, quoted } from './check.mjs'
import { treeChanges } from './check-tree.mjs'
import { commands } from './gates/commands.mjs'
import { reach, samePlace, walked } from './gates/reach.mjs'
import { readLine } from './rules/shell.mjs'
import { listSubagents, readTranscript } from './transcript.mjs'

/** The tools that edit a file, and where the input of each names it. */
const EDITS = { Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' }
const COMMAND_SHOWN = 240
const clip = (text) => (text.length > COMMAND_SHOWN ? `${text.slice(0, COMMAND_SHOWN - 1)}…` : text)
const spaced = (text) => text.trim().replace(/\s+/g, ' ')

/** A variable set in front of a command: `CI=1`. */
const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/
/** The shells whose `-c` script is read as the line it is. */
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh'])

const WHY_UNKNOWN = {
  '|': "its output is piped into another command, so the exit status is that command's",
  '||': 'a command joined to it by || runs when it fails, so its failure does not show in the exit status',
  '&': 'it is run in the background, so the line does not wait for its result',
  ';': 'another command runs after it, so the exit status is not its own',
  '&&': 'another command runs after it, so the exit status is not its own',
}

/** Why a run with a variable set in front of the command, or of the shell that runs it, does not count. */
const NOT_EXACT = 'it does not have exactly the declared words: with a variable set in front of it, by itself or through env, or one left out that the declared command has, it is not the declared command. A run counts only as the command is declared, so declare it exactly as it will be run'
/** Why a run that shares its parentheses or its script with something else does not count. */
const NOT_ALONE = 'something else runs inside the parentheses or the script it is in, and a run there counts only when the declared command is all that is inside'

/** Whether two words are the same once the shell has read them. A word made when the line runs is the same only as it is typed. */
const sameWord = (a, b) => (a.exact && b.exact ? a.text === b.text : a.raw === b.raw)
const sameWords = (a, b) => a.length === b.length && a.every((word, i) => sameWord(word, b[i]))

/** The words of a command without the variables set in front of it, by themselves or through `env`. */
function withoutVariables(words) {
  let i = 0
  if (words[0]?.exact && words[0].text === 'env') i = 1
  while (i < words.length - 1 && words[i].exact && ASSIGNMENT.test(words[i].text)) i += 1
  return i > 0 && (words[0].text !== 'env' || i > 1 || words.length > 1) ? words.slice(i) : words
}

/** The script a shell is handed with `-c`, when it is typed in full and nothing follows it; else `null`. */
function scriptOf(words) {
  if (!words[0]?.exact || !SHELLS.has(words[0].text.split('/').at(-1))) return null
  let i = 1
  while (words[i]?.exact && /^-[A-Za-z]+$/.test(words[i].text) && !words[i].text.endsWith('c')) i += 1
  if (!words[i]?.exact || !/^-[A-Za-z]*c$/.test(words[i].text)) return null
  const script = words[i + 1]
  return script?.exact && words.length === i + 2 ? script.text : null
}

/** Whether `text` runs something in the background: an `&` that ends a line or a subshell. */
const backgrounded = (text) => /(?<![&>|])&[ \t]*(?:\)|$)/m.test(text)

/**
 * A line as the list of things it runs, in order: commands, and the groups
 * that hold lists of their own, which are a subshell in parentheses and the
 * script of a `bash -c`. What a substitution runs is left out: its result is
 * a word of another command, never the exit status of the line.
 */
function listOf(line) {
  const root = []
  const open = [root]
  let skipped = 0
  for (const step of readLine(line)) {
    if (step.type === 'enter') {
      if (skipped || !step.group) skipped += 1
      else {
        const group = { group: true, joined: step.joined, list: [], background: false }
        open.at(-1).push(group)
        open.push(group.list)
      }
    } else if (step.type === 'leave') {
      if (skipped) skipped -= 1
      else if (open.length > 1) open.pop()
    } else if (!skipped) {
      const words = withoutVariables(step.words)
      const script = scriptOf(words)
      if (script === null) open.at(-1).push({ group: false, joined: step.joined, words: step.words, bare: words })
      else open.at(-1).push({ group: true, joined: step.joined, list: listOf(script), background: backgrounded(script), prefixed: words.length !== step.words.length })
    }
  }
  return root
}

const STEP_SHOWN = 80

/** A step of a line as it is named in a reason: the command as it was typed, cut short and quoted. */
function shownStep(item) {
  if (item.group) return 'a subshell or a script'
  const typed = spaced(item.words.map((word) => word.raw).join(' '))
  return quoted(typed.length > STEP_SHOWN ? `${typed.slice(0, STEP_SHOWN - 1)}…` : typed)
}

/** The folder a step of a line changes to, when the step is `cd <folder>` with the folder typed out; else `null`. */
function cdOf(item) {
  const words = item.group ? [] : item.words
  const typed = words.length === 2 && words.every((word) => word.exact) && words[0].text === 'cd' && words[1].text !== '' && !/^[-~]/.test(words[1].text)
  return typed ? words[1].text : null
}

/**
 * Why a run of the declared command does not count where it stands on its
 * line, or `null` when it does. `front` is every step the line runs before
 * it, in its own list and in each list around it, as `{ item, then }`:
 * `then` is what joins the next step to it.
 *
 * Only a `cd` may stand in front. Anything else that runs first can be what
 * failed (`false && npm test`), can change what the command's words run (a
 * shell function, an alias, `export PATH=…`), or can decide the exit status
 * of the line (`trap`, `ulimit`): the result is then not known to be the
 * declared command's own.
 *
 * And the command must run at the top of the checkout at `root`, where the
 * files of the task are: a test that fails in another folder or in another
 * checkout shows nothing about them. `cwd` is the folder the call was made
 * in, and each `cd` in front is followed from there. One that leads to a
 * folder that is not there did not move the shell, and joined by `&&` it
 * ended the line before the command ran, so its line is not judged at all.
 */
function misplaced(front, { cwd, root }) {
  let dir = cwd
  for (const { item, then } of front) {
    const to = cdOf(item)
    if (to === null) return `${shownStep(item)} runs before it on the same line, so the result of the line may not be the declared command's own: only a cd may stand in front of it, to a folder that is typed out`
    if (then !== '&&' && then !== ';') return `the cd in front of it (${shownStep(item)}) is piped, put in the background or joined by ||, so where the command ran is not known`
    // Not tidied: `a/missing/..` is a folder to a program that tidies paths, and to the shell it is not there.
    const next = isAbsolute(to) ? to : `${dir}/${to}`
    if (!isDirectory(next)) return `the cd in front of it (${shownStep(item)}) leads to what is not a folder that is there, so whether the command ran, and where, is not known`
    dir = next
  }
  if (!samePlace(reach(dir), reach(root))) return `it ran in ${quoted(resolve(dir))}, and a declared command counts only at the top of the checkout, ${quoted(root)}: a run anywhere else shows nothing about the files of this task`
  return null
}

/**
 * Whether the Bash line `line` runs the declared command `declared`, and
 * whether the exit status of the line is that command's own:
 * `{ runs, known, why }`.
 *
 * The line is read as the commands a shell would run (`lib/rules/shell.mjs`),
 * so quoting and spacing do not matter. The declared command is recognised
 * by itself, inside parentheses, and as the script of `bash -c '…'`. Its
 * result is known when it is the last thing its list runs, each subshell or
 * script it is in is the last thing of the list that one is in, and what
 * stands before it is joined by `&&` or `;`: `cd api && npm test`. Anywhere
 * else on a line the command ran, and its result is unknown: piped, followed
 * by another command, run in the background, or run only when another
 * command fails.
 *
 * A run counts only when its words are exactly the declared ones. The
 * command with a variable set in front of it (`CI=1 npm test`,
 * `env CI=1 npm test`, `PATH= npm test`), or with one in front of the shell
 * that runs it, is seen as a run and is not the declared command: an emptied
 * `PATH` fails without running the test. And inside parentheses or a script
 * the declared command must be all there is: `(cd api && npm test)` is not a
 * run that counts. A command that needs a variable or a folder is declared
 * with it.
 *
 * With `at`, `{ cwd, root }`, the line is judged as a run for a task made
 * in the folder `cwd` for the checkout at `root`: what stands in front of the
 * declared command is judged too, and where the command ran
 * (`misplaced()`). Without it only the shape of the line is read.
 */
export function runOf(line, declared, at = null) {
  const wanted = listOf(declared)
  if (!wanted.length || wanted.some((command) => command.group)) return { runs: false, known: false }
  // The declared command whatever variables are set in front of either one: seen as a run, and counted only when the words are the same too.
  const alike = (command, want) => !command.group && sameWords(command.bare, want.bare)
  const exact = (command, want) => sameWords(command.words, want.words)
  const found = []
  // `tail` is why the result of this list is not the result of the line, or `null` when it is; `front` is what the line runs
  // before this list; `wrap` is `null` for the line itself, and for the list of a subshell or a script `{ other }`: why what is
  // around it makes this not the declared command, or `null`.
  const search = (list, tail, front, wrap) => {
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i]
      const next = list[i + 1]
      const before = () => [...front, ...list.slice(0, i).map((step, k) => ({ item: step, then: list[k + 1].joined }))]
      if (item.group) {
        const why = tail ?? (item.background ? WHY_UNKNOWN['&'] : next ? WHY_UNKNOWN[next.joined] ?? WHY_UNKNOWN[';'] : item.joined === '||' ? 'it runs only when the command before it fails' : item.joined === '|' ? 'it reads the output of another command, and the line is not the declared command alone' : null)
        const other = wrap?.other ?? (item.prefixed ? NOT_EXACT : null) ?? (wrap && list.length > 1 ? NOT_ALONE : null)
        search(item.list, why, before(), { other })
        continue
      }
      if (i + wanted.length > list.length) continue
      if (!wanted.every((want, j) => alike(list[i + j], want) && (j === 0 || list[i + j].joined === '&&'))) continue
      const after = list[i + wanted.length]
      const why =
        (after ? WHY_UNKNOWN[after.joined] ?? WHY_UNKNOWN[';'] : null) ??
        (item.joined === '||' ? 'it runs only when the command before it fails' : item.joined === '|' ? 'it reads the output of another command, and the line is not the declared command alone' : null) ??
        tail
      const other = (wanted.every((want, j) => exact(list[i + j], want)) ? null : NOT_EXACT) ?? wrap?.other ?? (wrap && list.length > wanted.length ? NOT_ALONE : null)
      found.push({ why, other, front: before() })
    }
  }
  search(listOf(line), backgrounded(line) ? WHY_UNKNOWN['&'] : null, [], null)
  if (!found.length) return { runs: false, known: false }
  // The last time the line runs it decides: a run whose result is the line's own is the last thing the line does.
  const last = found.at(-1)
  const why = last.why ?? last.other ?? (at ? misplaced(last.front, at) : null)
  return why === null ? { runs: true, known: true } : { runs: true, known: false, why }
}

/** The text of a tool result, which Claude Code writes as a string or as blocks of text. */
function resultText(content) {
  if (typeof content === 'string') return content
  return [].concat(content ?? []).map((block) => (typeof block?.text === 'string' ? block.text : '')).join('\n')
}

/**
 * Every tool call of one transcript that ran and came back, in order:
 * `{ id, name, input, started, finished, failed, exit, cwd, session_id, agent_id }`.
 * `cwd` is the directory the transcript says the agent was in.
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
        if (block?.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string' && !open.has(block.id)) open.set(block.id, { id: block.id, name: block.name, input: block.input ?? {}, started: clock, cwd: typeof entry.cwd === 'string' && entry.cwd ? entry.cwd : null })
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

/**
 * What the transcripts given, and those of their subagents, hold of tool
 * call `id`: `{ name, result, decided, refused }`, where `name` is the tool,
 * `result` whether its result was written, `decided` the `permissionDecision`
 * on the line of the result (who let the call through, or refused it) or
 * `null` when there is none, and `refused` whether that line marks the call
 * as refused. `null` when no transcript holds a call with that id. A refused
 * call is kept: it is what shows that nobody approved it.
 */
export function callRecordOf(transcripts, id) {
  let found = null
  const seen = new Set()
  const read = (path) => {
    if (typeof path !== 'string' || seen.has(path)) return
    seen.add(path)
    readTranscript(path, (entry) => {
      const blocks = [].concat(entry.message?.content ?? [])
      if (!found && entry.type === 'assistant') {
        const use = blocks.find((block) => block?.type === 'tool_use' && block.id === id && typeof block.name === 'string')
        if (use) found = { name: use.name, input: use.input ?? null, result: false, decided: null, refused: false }
      } else if (found && entry.type === 'user' && blocks.some((block) => block?.type === 'tool_result' && block.tool_use_id === id)) {
        const decided = entry.permissionDecision
        Object.assign(found, { result: true, decided: decided && typeof decided === 'object' && !Array.isArray(decided) ? decided : null, refused: entry.toolDenialKind === 'user-rejected' || entry.toolUseResult === 'User rejected tool use' })
        return false
      }
      return undefined
    })
  }
  for (const { path } of transcripts) {
    if (found?.result) break
    read(path)
    for (const sub of typeof path === 'string' ? listSubagents(path) : []) {
      if (found?.result) break
      read(sub.path)
    }
  }
  return found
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

/**
 * The words after `>`, `>>` and `&>` on a line, outside quotes: the files a
 * redirection writes. Not `>&2`, not `>(…)`, not `/dev/null`, and not a
 * target made when the line runs.
 */
function redirectTargets(line) {
  const targets = []
  let quote = null
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i]
    if (quote) {
      if (c === '\\' && quote === '"') i += 1
      else if (c === quote) quote = null
      continue
    }
    if (c === '\\') i += 1
    else if (c === "'" || c === '"') quote = c
    if (c !== '>') continue
    let j = i + 1
    if (line[j] === '>') j += 1
    if (line[j] === '|') j += 1
    if (line[j] === '&' || line[j] === '(') {
      i = j
      continue
    }
    while (line[j] === ' ' || line[j] === '\t') j += 1
    let word = ''
    let made = false
    for (; j < line.length; j += 1) {
      const d = line[j]
      if (d === "'") {
        const close = line.indexOf("'", j + 1)
        const end = close === -1 ? line.length : close
        word += line.slice(j + 1, end)
        j = end
      } else if (d === '"') {
        for (j += 1; j < line.length && line[j] !== '"'; j += 1) {
          if (line[j] === '\\') j += 1
          else if (line[j] === '$' || line[j] === '`') made = true
          word += line[j] ?? ''
        }
      } else if (d === '\\') {
        word += line[j + 1] ?? ''
        j += 1
      } else if (/[\s;&|<>()]/.test(d)) {
        break
      } else {
        if (d === '$' || d === '`') made = true
        word += d
      }
    }
    if (word && !made && word !== '/dev/null') targets.push(word)
    i = j - 1
  }
  return targets
}

/** The options of `sed` that take the next word as their value. */
const SED_VALUED = new Set(['-e', '--expression', '-f', '--file', '-l', '--line-length'])
/** The options of git that stand before its command and take the next word as their value. */
const GIT_VALUED = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path'])
const isDirectory = (path) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * The files the Bash line `line`, run in `cwd`, spells out a write to, as
 * absolute paths, in the order the line names them: where a redirection
 * points, and what `sed -i`, `tee`, `cp`, `mv`, `rm`, `truncate`,
 * `git checkout -- <file>`, `git restore`, `git mv` and `git rm` are handed.
 * A path made when the line runs, or one that starts from a directory the
 * line does not spell out, is left out: what such a command changed is found
 * by comparing the declared files between runs, not guessed.
 */
export function writesOf(line, cwd) {
  const run = commands(line, cwd)
  const paths = []
  const typed = (word) => word.exact && word.text !== '' && !/^~|[*?[]/.test(word.text)
  const at = (command, word) => (typed(word) && (isAbsolute(word.text) || command.dirRead) ? resolve(command.dir, word.text) : null)
  const add = (command, words) => {
    for (const word of words) {
      const path = at(command, word)
      if (path) paths.push(path)
    }
  }
  const operands = (args, valued = new Set()) => {
    const out = []
    let ended = false
    for (let i = 0; i < args.length; i += 1) {
      const text = args[i].text
      if (!ended && text === '--') ended = true
      else if (!ended && args[i].exact && text.startsWith('-') && text !== '-') i += valued.has(text) ? 1 : 0
      else out.push(args[i])
    }
    return out
  }
  /** `cp a b`, `mv a b`: the last operand is written, or the files of that name inside it when it is a folder. */
  const copied = (command, words, moved) => {
    if (words.length < 2) return
    const [sources, to] = [words.slice(0, -1), at(command, words.at(-1))]
    if (moved) add(command, sources)
    if (!to) return
    if (isDirectory(to)) for (const source of sources) if (typed(source)) paths.push(join(to, basename(source.text)))
    if (!isDirectory(to)) paths.push(to)
  }

  for (const command of run) {
    const { program, args } = command
    if (program === 'sed' || program === 'gsed') {
      const inPlace = args.findIndex((arg) => arg.exact && /^(?:-[A-Za-z]*i|--in-place)/.test(arg.text))
      if (inPlace === -1) continue
      // BSD sed takes the backup suffix as a word of its own: `sed -i '' …`.
      const rest = args.filter((arg, i) => !(i === inPlace + 1 && args[inPlace].text === '-i' && arg.raw !== arg.text && arg.text === ''))
      const files = operands(rest, SED_VALUED)
      const scripted = rest.some((arg) => arg.exact && /^(?:-[A-Za-z]*[ef]$|--expression|--file)/.test(arg.text))
      add(command, scripted ? files : files.slice(1))
    } else if (program === 'tee') {
      add(command, operands(args))
    } else if (program === 'cp' || program === 'mv' || program === 'install') {
      copied(command, operands(args), program === 'mv')
    } else if (program === 'rm' || program === 'unlink' || program === 'truncate') {
      add(command, operands(args, new Set(['-s', '--size'])))
    } else if (program === 'git') {
      let i = 0
      let moved = false
      while (args[i]?.exact && args[i].text.startsWith('-')) {
        if (args[i].text === '-C' || args[i].text.startsWith('--work-tree') || args[i].text.startsWith('--git-dir')) moved = true
        i += GIT_VALUED.has(args[i].text) ? 2 : 1
      }
      if (moved || !args[i]?.exact) continue // which checkout it writes in is not read off the line
      const [sub, rest] = [args[i].text, args.slice(i + 1)]
      const dashes = rest.findIndex((arg) => arg.exact && arg.text === '--')
      if (sub === 'checkout' && dashes !== -1) add(command, rest.slice(dashes + 1))
      else if (sub === 'restore') add(command, operands(rest, new Set(['-s', '--source'])))
      else if (sub === 'rm') add(command, operands(rest))
      else if (sub === 'mv') copied(command, operands(rest), true)
    }
  }

  // A redirection belongs to one command of the line; which is not read, so it is tried from every directory the line runs a command in.
  const dirs = [...new Set(run.filter((command) => command.dirRead).map((command) => command.dir))]
  for (const target of redirectTargets(line)) {
    if (/^~/.test(target)) continue
    if (isAbsolute(target)) paths.push(resolve(target))
    else for (const dir of dirs.length ? dirs : run.length ? [] : [cwd]) paths.push(resolve(dir, target))
  }
  return [...new Set(paths)]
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
 *   last edit to any file of the repository. One with `unseen` was found by
 *   comparing the notes of the declared files: `trees` are the notes kept in
 *   the check file, and `current` the declared files as they are now.
 * - `builders`: every agent that edited a file of the repository, with a
 *   file tool or a write its shell command spells out, or made the red run,
 *   as `{ session_id, agent_id }`: the agents that built the work.
 */
export function evidenceOf({ contract, since, root, transcripts, trees = [], current = null }) {
  const from = Date.parse(since)
  const calls = allCalls(transcripts)
    .filter((call) => !(call.started < from))
    .sort((a, b) => a.finished - b.finished || a.started - b.started)

  const runs = { test: [], suite: [] }
  const unknown = { test: null, suite: null }
  const edits = []
  for (const call of calls) {
    if (call.name === 'Bash' && typeof call.input.command === 'string') {
      let ran = false
      for (const [kind, declared] of [['test', contract.test_command], ['suite', contract.suite_command]]) {
        const run = runOf(call.input.command, declared, root ? { cwd: call.cwd ?? root, root } : null)
        if (!run.runs) continue
        ran = true
        if (run.known && call.exit !== null) runs[kind].push(call)
        else unknown[kind] = { ...asRun(call), why: run.known ? 'the call failed with no exit code: it was stopped, timed out or not run' : run.why }
      }
      // What the line spells out a write to is edited by it. On a line that also runs the declared test, the write came first: a run whose result is known is the last thing its line does.
      for (const path of root ? writesOf(call.input.command, call.cwd ?? root) : []) {
        const file = inRepo(root, path)
        if (file) edits.push({ ...call, file, finished: ran ? call.started : call.finished })
      }
    } else if (EDITS[call.name] && !call.failed) {
      const file = root ? inRepo(root, call.input[EDITS[call.name]]) : null
      if (file) edits.push({ ...call, file })
    }
  }

  // A declared file that differs from one note to the next, with no edit seen in between, changed between the two: after the run the first note was made before, and before the run of the second.
  const byId = new Map(calls.map((call) => [call.id, call]))
  const marks = []
  for (const tree of trees) {
    if (tree.tool_use_id === null) marks.push({ started: from, finished: from, files: tree.files })
    else if (byId.has(tree.tool_use_id)) marks.push({ started: byId.get(tree.tool_use_id).started, finished: byId.get(tree.tool_use_id).finished, files: tree.files })
  }
  marks.sort((a, b) => a.started - b.started)
  if (current && marks.length) marks.push({ started: Infinity, finished: Infinity, files: current, now: true })
  const unseen = []
  for (let i = 1; i < marks.length; i += 1) {
    const [a, b] = [marks[i - 1], marks[i]]
    for (const file of treeChanges(a.files, b.files)) {
      if (edits.some((edit) => edit.file === file && edit.started >= a.started && edit.started < b.started)) continue
      unseen.push({ file, id: null, session_id: null, agent_id: null, started: a.finished, finished: b.now ? Math.max(Date.now(), a.finished + 1) : b.started, unseen: true })
    }
  }
  const seenBy = [...edits]
  edits.push(...unseen)
  edits.sort((a, b) => a.finished - b.finished || a.started - b.started)

  const asEdit = (edit) => (edit ? { file: edit.file, tool_use_id: edit.id, ...who(edit), started: iso(edit.started), at: iso(edit.finished), ...(edit.unseen ? { unseen: true } : {}) } : null)
  const firstOwned = edits.filter((edit) => inFiles(contract.files, edit.file)).sort((a, b) => a.started - b.started)[0] ?? null
  const lastEdit = edits.at(-1) ?? null
  const beforeWork = (run) => !firstOwned || run.finished <= firstOwned.started
  const afterWork = (run) => !lastEdit || run.started >= lastEdit.finished

  const first = [...runs.test].sort((a, b) => a.started - b.started)[0] ?? null
  const red = runs.test.filter((run) => run.exit !== 0 && beforeWork(run)).at(-1) ?? null
  const lastTest = runs.test.at(-1) ?? null
  const lastSuite = runs.suite.at(-1) ?? null

  const builders = []
  for (const call of [...seenBy, ...(red ? [red] : [])].sort((a, b) => a.started - b.started)) {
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
