/**
 * Which commands a Bash command line would run, and where.
 *
 * `readCommands` is the one reading of a command line that every hook shares.
 * A hook that judges a command has to find it wherever it sits: after
 * `cd x &&`, behind `rtk` or `env A=b`, in a chain, in a subshell, inside
 * `bash -c`. It also has to leave alone a line that only mentions the command.
 * Both come from reading the line the way a shell does (`shell.mjs`) and then
 * looking at the program each simple command starts.
 *
 * What is seen is the command line of the Bash call and nothing behind it: not
 * what a script, a Makefile target or a git alias goes on to run, and not a
 * script handed to a shell on its standard input.
 */

import { homedir } from 'node:os'
import { basename, isAbsolute, resolve } from 'node:path'
import { readLine } from './shell.mjs'

const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/
/** Words a shell reads ahead of a command that are not the command. */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}'])
/** Words that close a construct, or open one whose own words are not a command: `for f in a b`. */
const NOT_A_COMMAND = new Set(['fi', 'done', 'esac', 'for', 'select', 'case'])
/** Programs that run the rest of their words as a command, after options of their own. */
const PREFIXES = new Set(['command', 'exec', 'builtin', 'noglob', 'nocorrect', 'nohup', 'time'])
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh'])
const ENV_OPTIONS_WITH_VALUE = new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string', '-P'])
/**
 * The programs that run the command that follows their own options. For each:
 * the one-letter options that take a value (`letters`) and the long ones
 * (`names`), so that the value is not taken for the command; the options that
 * make it run nothing (`nothing`); and how many words of its own it takes
 * before the command (`operands`: the time `timeout` waits).
 */
const WRAPPERS = {
  sudo: { letters: 'ughpCDRTUrt', names: ['user', 'group', 'host', 'prompt', 'close-from', 'chdir', 'chroot', 'command-timeout', 'other-user', 'role', 'type'], nothing: ['e', 'edit', 'l', 'list'] },
  nice: { letters: 'n', names: ['adjustment'] },
  timeout: { letters: 'sk', names: ['signal', 'kill-after'], operands: 1 },
  stdbuf: { letters: 'ioe', names: ['input', 'output', 'error'] },
  caffeinate: { letters: 'tw', names: [] },
}
/** The options of macOS `arch` that take a value. Its others are one word each, such as `-arm64`. */
const ARCH_OPTIONS_WITH_VALUE = new Set(['-arch', '-e', '-d'])
/** The options of `xargs` that take a value: BSD and GNU. `-I` and `-J` name the placeholder. */
const XARGS = { letters: 'IJELnPsRSad', names: ['arg-file', 'delimiter', 'max-args', 'max-procs', 'max-chars', 'process-slot-var'] }
/** What `find` runs a command with. The two that end in `dir` run it in the directory of each file found. */
const FIND_RUNS = new Set(['-exec', '-execdir', '-ok', '-okdir'])
/** The options git takes ahead of its command whose value may be the next word (git 2.50 manual; `--super-prefix` for older gits). */
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--attr-source', '--super-prefix'])

/**
 * One simple command of a line: a program and its words, in command position.
 *
 * @typedef {object} Command
 * @property {string | null} program  the program's name, without the directory it was found in: `git`, `npm`, `rm`. `null` when the line names it at run time, as in `"$TOOL" destroy`
 * @property {string | null} subcommand  for git, its command word (`add`, `commit`) when that is literal; otherwise `null`. `git --help <command>` and `git -h <command>` are `git help <command>`, and their command word is `help`
 * @property {import('./shell.mjs').Word[]} args  every word after the program. For git, the options it takes ahead of its command are set aside: its `args` are the command word and everything after it
 * @property {string} dir  the directory it runs in: the last one that could be read off the line
 * @property {boolean} dirRead  false when the line moves somewhere it does not spell out, such as `cd "$DIR"`
 * @property {string} shown  the command as it was typed, for quoting back to an agent or a person
 * @property {string[]} input  the text the line itself hands it on its standard input: a here-document, a here-string, or what an `echo`, `printf` or `cat` before a `|` writes. Empty when it reads nothing the line spells out
 * @property {number} id  its place in the list `readCommands` returns
 * @property {Set<number>} after  the commands (by `id`) that are sure to have run and succeeded whenever this one runs: those it follows through `&&` alone. After `;`, a new line, `||`, `&` or a pipe, nothing before is sure. A pipeline or a subshell succeeds when its last command does; a substitution, and a script handed to a shell, start from what held for the command they run in
 *
 * @typedef {Command} Invocation  a command whose program is `git` or `gh`
 */

/**
 * Every command `line` would run, in the order a shell would start it. `cwd`
 * is the directory the line starts in.
 *
 * This is the reading to build a hook on. It follows the line through chains
 * (`&&`, `||`, `;`, a new line), pipes, subshells, command substitutions,
 * shell functions and the script handed to `bash -c` or `eval`. What stands in
 * front of a program is set aside: assignments, shell keywords, and the
 * programs that only run another (`env`, `rtk`, `command`, `exec`, `time`,
 * `sudo`, `nice`, `timeout`, `stdbuf`, `caffeinate`, `arch`). Text that is
 * only written down is never a command: a quoted string, a comment, the body
 * of a here-document.
 *
 * A shell that is handed a script is reported, and the commands of the script
 * after it: the script after `-c`, or the one the line hands it on its input
 * (`bash <<EOF`, `sh <<< '…'`, `echo '…' | sh`) when it names no script file.
 * So are `xargs` and `find`, and after them the command they are told to run:
 * what `xargs` adds from its input is not on the line, and a placeholder
 * (`{}`, or the one `-I` names) is marked as not known. A command that only
 * looks a program up (`command -v git`) runs nothing and is not reported.
 *
 * It never throws on a line it cannot make sense of: what it can read is
 * reported and the rest is left out.
 *
 * @returns {Command[]}
 */
export function readCommands(line, cwd) {
  const commands = []
  walk(readLine(line), { dir: cwd, dirRead: true }, commands)
  return commands
}

/**
 * Every `git` and `gh` command in `line`, in the order it would run: the
 * commands `readCommands` reports, with every other program left out.
 * @returns {Invocation[]}
 */
export function invocations(line, cwd) {
  return readCommands(line, cwd).filter((command) => command.program === 'git' || command.program === 'gh')
}

/**
 * What is sure to have succeeded when a step runs that is `joined` to the step
 * before it, `previous` (`{ id, after, joined }`, `id` null for a step that
 * ran no command), in a list where `base` holds throughout. Only `&&` carries
 * the one before on, and only when that one itself ran for sure: after
 * `x || previous`, `previous` is skipped whenever `x` succeeds.
 */
function sureAfter(joined, previous, base) {
  if (joined !== '&&' || !previous || previous.joined === '||') return base
  return previous.id === null ? previous.after : new Set([...previous.after, previous.id])
}

/**
 * Follow the steps of a line, moving `place` as the line does and collecting
 * commands. `base` is what is sure to have succeeded whenever any of them runs.
 */
function walk(steps, place, commands, base = new Set()) {
  const outer = [] // what to come back to when a subshell or a substitution ends
  let piped = null // what the command before a `|` writes, when the line spells it out
  let previous = null // the step before, in this list: `{ id, after, joined }`
  for (const step of steps) {
    if (step.type === 'enter') {
      outer.push({ place: { ...place }, piped, previous, base, step })
      base = sureAfter(step.joined, previous, base)
      previous = null
    } else if (step.type === 'leave') {
      const back = outer.pop()
      if (back) {
        Object.assign(place, back.place)
        piped = back.piped
        // A subshell is a step of the list it is in, and succeeds when its last command does. A substitution is part of a command still to come.
        previous = back.step.group ? { id: previous?.id ?? null, after: previous?.after ?? base, joined: back.step.joined } : back.previous
        base = back.base
      }
    } else {
      const input = step.input.map((given) => given.text)
      if (step.fromPipe && piped !== null) input.push(piped)
      const after = sureAfter(step.joined, previous, base)
      const command = run(unwrap(step.words), place, commands, input, after)
      piped = step.pipe && command ? writes(command) : null
      previous = { id: command ? command.id : null, after, joined: step.joined }
    }
  }
}

/**
 * One simple command, already unwrapped: `words[0]` is the program. `after`
 * is what is sure to have succeeded when it runs. Returns the command, or
 * null when there is none.
 */
function run(words, place, commands, input = [], after = new Set()) {
  if (!words.length) return null
  const program = words[0].exact ? programName(words[0]) : null
  const args = words.slice(1)

  const read = program === 'git' ? gitCall(words, place, input) : { program, subcommand: null, args, dir: place.dir, dirRead: place.dirRead, shown: shown(words), input }
  const command = { ...read, id: commands.length, after }
  commands.push(command)

  if (program === 'cd' || program === 'pushd') {
    Object.assign(place, moved(place, args, program))
  } else if (program === 'popd') {
    place.dirRead = false
  } else if (program === 'eval') {
    // eval runs its words in the shell itself, so a cd inside it stays.
    walk(readLine(args.map((arg) => arg.text).join(' ')), place, commands, after)
  } else if (SHELLS.has(program)) {
    // The script runs in a shell of its own, so where it goes the rest of the line does not follow.
    const flag = args.findIndex((arg) => /^-[A-Za-z]*c$/.test(arg.text))
    if (flag !== -1) {
      if (args[flag + 1]) walk(readLine(args[flag + 1].text), { ...place }, commands, after)
    } else if (scriptOnInput(args)) {
      for (const script of input) walk(readLine(script), { ...place }, commands, after)
    }
  } else if (program === 'xargs') {
    run(unwrap(xargsRuns(args)), { ...place }, commands, [], after)
  } else if (program === 'find') {
    for (const { words: template, there } of findRuns(args)) run(unwrap(template), { dir: place.dir, dirRead: place.dirRead && !there }, commands, [], after)
  }
  return command
}

/**
 * Whether a shell started with these words, and no `-c`, reads its script
 * from its input: it is told to with `-s`, or names no script file. The
 * options that take a value (`-o pipefail`, `--rcfile x`) are read past.
 */
function scriptOnInput(args) {
  for (let i = 0; i < args.length; i += 1) {
    const { text } = args[i]
    if (text === '--' || text === '-') return i + 1 >= args.length // after it, a word names the script file
    if (text.startsWith('--')) {
      if (text === '--rcfile' || text === '--init-file') i += 1
    } else if (/^[-+][A-Za-z]+$/.test(text)) {
      if (text[0] === '-' && text.includes('s')) return true
      if (/[oO]$/.test(text)) i += 1
    } else {
      return false // the first word that is not an option names the script file
    }
  }
  return true
}

const ESCAPES = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', e: '\x1b', '\\': '\\' }

/** `printf`'s output for a format and its arguments: the format is used again while arguments are left. */
function printf(format, args) {
  let out = ''
  let next = 0
  for (;;) {
    let used = false
    out += format.replace(/%(%|[-+ #0-9.]*[A-Za-z])|\\(.)/gs, (all, spec, escaped) => {
      if (escaped !== undefined) return ESCAPES[escaped] ?? all
      if (spec === '%') return '%'
      used = true
      return args[next++] ?? ''
    })
    if (!used || next >= args.length) return out
  }
}

/**
 * What a command writes, when the line spells it out: `echo` and `printf`
 * with their words, and `cat` with no file, which writes what it is handed.
 * `null` for anything else. Escapes are read the way `echo -e` and zsh's
 * `echo` read them, so a line split with `\n` is read as two.
 */
function writes({ program, args, input }) {
  const texts = args.map((arg) => arg.text)
  if (program === 'echo') {
    let i = 0
    while (/^-[neE]+$/.test(texts[i] ?? '')) i += 1
    return texts.slice(i).join(' ').replace(/\\(.)/gs, (all, c) => ESCAPES[c] ?? all)
  }
  if (program === 'printf') {
    const from = texts[0] === '--' ? 1 : 0
    if (texts[0] === '-v' || texts[from] === undefined) return null // `printf -v name` writes to a variable
    return printf(texts[from], texts.slice(from + 1))
  }
  if (program === 'cat') return texts.every((text) => text === '-' || /^-[A-Za-z]+$/.test(text)) ? input.join('\n') : null
  return null
}

const programName = (word) => (word.text.includes('/') ? basename(word.text) : word.text)

/**
 * The words of a simple command from its program on, with what stands in front
 * of the program removed: shell keywords, the `function name` that opens a
 * function, assignments, and the programs that only run another (`env`,
 * `rtk`, `command`, `exec`, `time`, `sudo`, `timeout` and the like).
 * Empty when nothing is run: `command -v git` looks a program up, `sudo -l`
 * lists, `done` closes a loop, and `for f in a b` names what a loop goes
 * through.
 */
function unwrap(words) {
  let i = 0
  for (;;) {
    const word = words[i]
    if (!word) return []
    if (ASSIGNMENT.test(word.text)) {
      i += 1
      continue
    }
    if (!word.exact) return words.slice(i) // the program is named at run time
    const program = programName(word)

    if (KEYWORDS.has(program)) {
      i += 1
    } else if (NOT_A_COMMAND.has(program)) {
      return []
    } else if (program === 'function') {
      i += 2 // `function name { … }`: the word after it is the name, and the body follows
    } else if (program === 'env') {
      i += 1
      while (words[i] && (words[i].text.startsWith('-') || ASSIGNMENT.test(words[i].text))) {
        const option = words[i].text
        i += ENV_OPTIONS_WITH_VALUE.has(option) ? 2 : 1
        if (option === '--') break
      }
    } else if (program === 'rtk') {
      i += 1
      while (words[i]?.text.startsWith('-')) i += 1
      if (words[i]?.text === 'proxy') i += 1
    } else if (PREFIXES.has(program)) {
      i += 1
      while (words[i]?.text.startsWith('-')) {
        if (program === 'command' && /^-[vV]/.test(words[i].text)) return []
        i += 1
      }
    } else if (Object.hasOwn(WRAPPERS, program)) {
      const wrapper = WRAPPERS[program]
      const own = ownOptions(words, i + 1, wrapper)
      if (wrapper.nothing?.some((option) => own.seen.has(option))) return []
      i = own.next + (wrapper.operands ?? 0)
    } else if (program === 'arch') {
      i += 1
      while (words[i]?.text.startsWith('-')) i += ARCH_OPTIONS_WITH_VALUE.has(words[i].text) ? 2 : 1
    } else {
      return words.slice(i)
    }
  }
}

/**
 * Read past the options a program takes for itself, from `words[i]` on.
 * `letters` are its one-letter options that take a value and `names` its long
 * ones: the value is the rest of the word, or the next word. Returns where the
 * options end (`next`), the options that were seen without their values
 * (`seen`), and the value each option that takes one was given (`values`).
 */
function ownOptions(words, i, { letters = '', names = [] }) {
  const seen = new Set()
  const values = new Map()
  for (;;) {
    const text = words[i]?.text
    if (text === undefined || !text.startsWith('-') || text === '-') break
    i += 1
    if (text === '--') break
    if (text.startsWith('--')) {
      const [name, value] = text.slice(2).split(/=(.*)/s, 2)
      seen.add(name)
      if (names.includes(name)) values.set(name, value ?? words[i]?.text ?? '')
      if (value === undefined && names.includes(name)) i += 1
      continue
    }
    for (let k = 1; k < text.length; k += 1) {
      seen.add(text[k])
      if (!letters.includes(text[k])) continue
      const attached = text.slice(k + 1)
      values.set(text[k], attached || (words[i]?.text ?? ''))
      if (!attached) i += 1
      break
    }
  }
  return { next: i, seen, values }
}

/** A word that holds `marker`, marked as made at run time: the marker is replaced when the command runs. */
const withPlaceholder = (marker) => (word) => (marker && word.text.includes(marker) ? { ...word, exact: false } : word)

/** The command `xargs` is told to run: the words after its own options. */
function xargsRuns(args) {
  const own = ownOptions(args, 0, XARGS)
  // GNU `-i` and `--replace` use `{}` unless they name another placeholder.
  const marker = own.values.get('I') ?? own.values.get('J') ?? (own.seen.has('i') || own.seen.has('replace') ? '{}' : null)
  return args.slice(own.next).map(withPlaceholder(marker))
}

/**
 * The commands `find` is told to run: the words after each `-exec`, `-execdir`,
 * `-ok` or `-okdir`, up to the `;` that ends them, or the `+` after `{}`.
 * `there` is true when the command runs in the directory of each file found.
 */
function findRuns(args) {
  const found = []
  for (let i = 0; i < args.length; i += 1) {
    if (!args[i].exact || !FIND_RUNS.has(args[i].text)) continue
    let end = i + 1
    while (end < args.length && !(args[end].exact && (args[end].text === ';' || (args[end].text === '+' && args[end - 1].text === '{}')))) end += 1
    found.push({ words: args.slice(i + 1, end).map(withPlaceholder('{}')), there: args[i].text.endsWith('dir') })
    i = end
  }
  return found
}

/**
 * Where a path typed on the line leads from `place`. Not read when the path is
 * made at run time, names another user's home, or holds a pattern. A relative
 * path is as well known as the place it starts from.
 */
function step(place, word) {
  if (!word.exact || /[*?[]/.test(word.text)) return { dir: place.dir, dirRead: false }
  let path = word.text
  if (path === '~' || path.startsWith('~/')) path = homedir() + path.slice(1)
  else if (path.startsWith('~')) return { dir: place.dir, dirRead: false }
  if (isAbsolute(path)) return { dir: resolve(path), dirRead: true }
  return { dir: resolve(place.dir, path), dirRead: place.dirRead }
}

/** Where `cd` or `pushd` with these arguments leaves the line. */
function moved(place, args, program) {
  let i = 0
  while (args[i]?.exact && /^-[LPe@]+$/.test(args[i].text)) i += 1
  if (args[i]?.exact && args[i].text === '--') i += 1
  const to = args[i]
  if (!to) return program === 'cd' ? { dir: homedir(), dirRead: true } : { dir: place.dir, dirRead: false }
  // `cd -` goes back to wherever the shell was before, and `pushd +1` turns its stack.
  if (to.exact && /^(?:-|[+-]\d+)$/.test(to.text)) return { dir: place.dir, dirRead: false }
  return step(place, to)
}

/** A git command: the options git takes before its command are read and set aside. */
function gitCall(words, place, input) {
  let at = { dir: place.dir, dirRead: place.dirRead }
  let help = null
  let i = 1
  while (words[i]?.text.startsWith('-')) {
    const option = words[i].text
    if (option === '-C' && words[i + 1]) at = step(at, words[i + 1])
    if (option === '--help' || option === '-h') help = words[i]
    i += GIT_OPTIONS_WITH_VALUE.has(option) ? 2 : 1
  }
  // `git --help commit` and `git -h commit` are `git help commit`: they show the manual and run nothing.
  if (help) return { program: 'git', subcommand: 'help', args: [{ ...help, text: 'help', exact: true }, ...words.slice(i)], ...at, shown: shown(words), input }
  const command = words[i]
  return { program: 'git', subcommand: command?.exact ? command.text : null, args: words.slice(i), ...at, shown: shown(words), input }
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** The command as typed, one space between words, with long words and long commands cut short. */
function shown(words) {
  return clip(words.map((word) => clip(word.raw.replace(/\s+/g, ' '), 80)).join(' '), 240)
}
