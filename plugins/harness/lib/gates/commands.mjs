/**
 * Every program a Bash command line would start, and where.
 *
 * The gates hold programs the mechanical rules know nothing of: `terraform`,
 * `kubectl`, whatever a repository lists as a production command. They also
 * need two things the rules' reader (`lib/rules/command.mjs`) sets aside: the
 * variables typed in front of a command, and the options git takes before its
 * own command. So the line is read here once more, with the same shell reader
 * (`lib/rules/shell.mjs`) and the same idea of what stands in front of a
 * program, which must be kept in step with that file: `cd`, chains, `env`,
 * `rtk`, `command`, `time`, `bash -c`, `eval`, substitutions and subshells.
 *
 * What is seen is the command line of the Bash call and nothing behind it: not
 * what a script, a Makefile target or an alias goes on to run, not a program
 * started by `xargs`, `sudo` or `ssh`, not a script handed to a shell on its
 * standard input, and not a program whose name is made when the line runs.
 */

import { homedir } from 'node:os'
import { basename, isAbsolute, resolve } from 'node:path'
import { readLine } from '../rules/shell.mjs'

const ASSIGNMENT = /^([A-Za-z_]\w*)\+?=/
/** Words a shell reads ahead of a command that are not the command. */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}'])
/** Programs that run the rest of their words as a command, after options of their own. */
const PREFIXES = new Set(['command', 'exec', 'builtin', 'noglob', 'nocorrect', 'nohup', 'time'])
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh'])
const ENV_OPTIONS_WITH_VALUE = new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string', '-P'])
/** The options of a shell whose next word is their value, not a script. */
const SHELL_OPTIONS_WITH_VALUE = new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file'])

/**
 * @typedef {import('../rules/shell.mjs').Word} Word
 * @typedef {object} Command
 * @property {string} program  the program's name without its directory: `terraform` for `/opt/bin/terraform`
 * @property {Word[]} words    the program as typed and every word after it
 * @property {Word[]} args     every word after the program
 * @property {Map<string, { text: string, exact: boolean }>} env  the variables typed in front of it, by name
 * @property {string} dir      the directory it runs in: the last one that could be read off the line
 * @property {boolean} dirRead false when the line moves somewhere it does not spell out, such as `cd "$DIR"`
 * @property {string} shown    the command as it was typed, for quoting back to a person
 */

/**
 * Every program `line` would start, in the order it would run. `cwd` is the
 * directory the line starts in. Never throws.
 * @returns {Command[]}
 */
export function commands(line, cwd) {
  const found = []
  walk(readLine(line), { dir: cwd, dirRead: true }, found)
  return found
}

/** Follow the steps of a line, moving `place` as the line does and collecting commands. */
function walk(steps, place, found) {
  const outer = [] // the places to come back to when a subshell or a substitution ends
  for (const step of steps) {
    if (step.type === 'enter') outer.push({ ...place })
    else if (step.type === 'leave') Object.assign(place, outer.pop())
    else run(unwrap(step.words), place, found)
  }
}

/** One simple command, already unwrapped: `words[0]` is the program. */
function run({ words, env }, place, found) {
  if (!words.length) return
  const program = programName(words[0])
  const args = words.slice(1)

  if (program === 'cd' || program === 'pushd') {
    Object.assign(place, moved(place, args, program))
  } else if (program === 'popd') {
    place.dirRead = false
  } else if (program === 'eval') {
    // eval runs its words in the shell itself, so a cd inside it stays.
    walk(readLine(args.map((arg) => arg.text).join(' ')), place, found)
  } else if (SHELLS.has(program)) {
    const flag = args.findIndex((arg) => /^-[A-Za-z]*c$/.test(arg.text))
    if (flag !== -1) {
      if (args[flag + 1]) walk(readLine(args[flag + 1].text), { ...place }, found)
    } else {
      // No `-c`: the first word that is not an option is a script, and the script is what runs.
      let i = 0
      while (args[i] && /^[-+]/.test(args[i].text)) i += SHELL_OPTIONS_WITH_VALUE.has(args[i].text) ? 2 : 1
      add(args.slice(i), env, place, found)
    }
  } else if (program === 'source' || program === '.') {
    add(args, env, place, found)
  } else {
    add(words, env, place, found)
  }
}

/** Record a command, unless there is none or its program is named only when the line runs. */
function add(words, env, place, found) {
  if (!words[0]?.exact) return
  found.push({ program: programName(words[0]), words, args: words.slice(1), env, dir: place.dir, dirRead: place.dirRead, shown: shown(words) })
}

const programName = (word) => (word.text.includes('/') ? basename(word.text) : word.text)

/**
 * A simple command with what stands in front of its program removed: shell
 * keywords, assignments, and the programs that only run another (`env`, `rtk`,
 * `command`, `exec`, `time` and the like). The assignments are kept as `env`.
 * `words` is empty when the program is named by a variable, or when nothing is
 * run (`command -v terraform` looks a program up).
 */
function unwrap(words) {
  const env = new Map()
  const assign = (word) => {
    const name = ASSIGNMENT.exec(word.text)[1]
    env.set(name, { text: word.text.slice(word.text.indexOf('=') + 1), exact: word.exact })
  }
  const nothing = { words: [], env }

  let i = 0
  for (;;) {
    const word = words[i]
    if (!word) return nothing
    if (ASSIGNMENT.test(word.text)) {
      assign(word)
      i += 1
      continue
    }
    if (!word.exact) return nothing
    const program = programName(word)

    if (KEYWORDS.has(program)) {
      i += 1
    } else if (program === 'env') {
      i += 1
      while (words[i] && (words[i].text.startsWith('-') || ASSIGNMENT.test(words[i].text))) {
        const option = words[i].text
        if (ASSIGNMENT.test(option)) assign(words[i])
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
        if (program === 'command' && /^-[vV]/.test(words[i].text)) return nothing
        i += 1
      }
    } else {
      return { words: words.slice(i), env }
    }
  }
}

/**
 * Where a path typed on the line leads from `place`. Not read when the path is
 * made at run time, names another user's home, or holds a pattern. A relative
 * path is as well known as the place it starts from.
 */
export function step(place, word) {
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

/**
 * What is typed of a word before its first variable or substitution, with the
 * quoting removed: `-var-file=` for `-var-file="$ENV.tfvars"`, nothing for
 * `"$FLAGS"`. All of the word when it is typed in full.
 */
export function typedStart(word) {
  if (word.exact) return word.text
  const cut = word.raw.search(/[$`]|[<>]\(/)
  return (cut === -1 ? '' : word.raw.slice(0, cut)).replace(/["'\\]/g, '')
}

/**
 * Whether `word` may be one of `candidates` once the line runs. A word typed
 * in full is one of them or is not. A word made in part when the line runs is
 * known only as far as it is typed, and may be any candidate that begins that
 * way. An unquoted variable that holds several words is not accounted for.
 */
export function mayBe(word, candidates) {
  if (word.exact) return candidates.includes(word.text)
  const typed = typedStart(word)
  return candidates.some((candidate) => candidate.startsWith(typed))
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** Words as typed, one space between them, with long words and long commands cut short. */
export function shown(words) {
  return clip(words.map((word) => clip(word.raw.replace(/\s+/g, ' '), 80)).join(' '), 240)
}
