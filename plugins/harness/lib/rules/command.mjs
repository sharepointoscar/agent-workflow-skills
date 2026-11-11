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
/** The options git takes ahead of its command whose value may be the next word (git 2.50 manual; `--super-prefix` for older gits). */
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--attr-source', '--super-prefix'])

/**
 * One simple command of a line: a program and its words, in command position.
 *
 * @typedef {object} Command
 * @property {string | null} program  the program's name, without the directory it was found in: `git`, `npm`, `rm`. `null` when the line names it at run time, as in `"$TOOL" destroy`
 * @property {string | null} subcommand  for git, its command word (`add`, `commit`) when that is literal; otherwise `null`
 * @property {import('./shell.mjs').Word[]} args  every word after the program. For git, the options it takes ahead of its command are set aside: its `args` are the command word and everything after it
 * @property {string} dir  the directory it runs in: the last one that could be read off the line
 * @property {boolean} dirRead  false when the line moves somewhere it does not spell out, such as `cd "$DIR"`
 * @property {string} shown  the command as it was typed, for quoting back to an agent or a person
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
 * programs that only run another (`env`, `rtk`, `command`, `exec`, `time` and
 * the like). Text that is only written down is never a command: a quoted
 * string, a comment, the body of a here-document.
 *
 * A shell that is handed a script is reported, and the commands of the script
 * after it. A command that only looks a program up (`command -v git`) runs
 * nothing and is not reported. It never throws on a line it cannot make sense
 * of: what it can read is reported and the rest is left out.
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

/** Follow the steps of a line, moving `place` as the line does and collecting commands. */
function walk(steps, place, commands) {
  const outer = [] // the places to come back to when a subshell or a substitution ends
  for (const step of steps) {
    if (step.type === 'enter') outer.push({ ...place })
    else if (step.type === 'leave') Object.assign(place, outer.pop())
    else run(unwrap(step.words), place, commands)
  }
}

/** One simple command, already unwrapped: `words[0]` is the program. */
function run(words, place, commands) {
  if (!words.length) return
  const program = words[0].exact ? programName(words[0]) : null
  const args = words.slice(1)

  if (program === 'git') commands.push(gitCall(words, place))
  else commands.push({ program, subcommand: null, args, dir: place.dir, dirRead: place.dirRead, shown: shown(words) })

  if (program === 'cd' || program === 'pushd') {
    Object.assign(place, moved(place, args, program))
  } else if (program === 'popd') {
    place.dirRead = false
  } else if (program === 'eval') {
    // eval runs its words in the shell itself, so a cd inside it stays.
    walk(readLine(args.map((arg) => arg.text).join(' ')), place, commands)
  } else if (SHELLS.has(program)) {
    const flag = args.findIndex((arg) => /^-[A-Za-z]*c$/.test(arg.text))
    if (flag !== -1 && args[flag + 1]) walk(readLine(args[flag + 1].text), { ...place }, commands)
  }
}

const programName = (word) => (word.text.includes('/') ? basename(word.text) : word.text)

/**
 * The words of a simple command from its program on, with what stands in front
 * of the program removed: shell keywords, the `function name` that opens a
 * function, assignments, and the programs that only run another (`env`,
 * `rtk`, `command`, `exec`, `time` and the like).
 * Empty when nothing is run: `command -v git` looks a program up, `done`
 * closes a loop, and `for f in a b` names what a loop goes through.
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
    } else {
      return words.slice(i)
    }
  }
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
function gitCall(words, place) {
  let at = { dir: place.dir, dirRead: place.dirRead }
  let i = 1
  while (words[i]?.text.startsWith('-')) {
    const option = words[i].text
    if (option === '-C' && words[i + 1]) at = step(at, words[i + 1])
    i += GIT_OPTIONS_WITH_VALUE.has(option) ? 2 : 1
  }
  const command = words[i]
  return { program: 'git', subcommand: command?.exact ? command.text : null, args: words.slice(i), ...at, shown: shown(words) }
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** The command as typed, one space between words, with long words and long commands cut short. */
function shown(words) {
  return clip(words.map((word) => clip(word.raw.replace(/\s+/g, ' '), 80)).join(' '), 240)
}
