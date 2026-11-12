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
 * Read through here as well, because a gate is an authorization check and
 * these are what an agent puts in front of a long or a privileged command:
 * `timeout`, `nice`, `caffeinate`, `stdbuf`, `arch`, `ionice`, `setsid`, and
 * the command any program is handed after `--` (`aws-vault exec prod --
 * terraform destroy`).
 *
 * A script handed to a shell on its standard input is part of the line when
 * the line spells it out, and is read like one: a here-document
 * (`bash <<EOF`), a here-string (`bash <<< "…"`), and what an `echo` or a
 * `printf` on the line prints (`echo "…" | sh`).
 *
 * What is seen is the command line of the Bash call and nothing behind it: not
 * what a script file, a Makefile target or an alias goes on to run, not a
 * program started by `xargs`, `sudo` or `ssh`, not a script a shell reads
 * from a file or from another program (`bash < deploy.sh`, `curl … | sh`),
 * and not a program whose name is made when the line runs.
 *
 * A shell handed a script that only exists once the line runs cannot be
 * read at all: `sh -c "$(cat deploy.sh)"`, `bash -c "$CMD"`, `eval "$CMD"`,
 * `bash <(…)`, and a here-document, a here-string or an `echo` that the outer
 * shell fills in before a shell reads it. Each is handed on as a command with
 * `unread` set, for the production gate to hold: see `unreadScriptGate`.
 *
 * A word the shell would build from braces (`{main,}`, `{1..3}`) is not the
 * word that is typed, so it is handed on as a word made when the line runs:
 * known to be there, and not known to say what it seems to.
 */

import { homedir } from 'node:os'
import { basename, isAbsolute, resolve } from 'node:path'
import { readLine } from '../rules/shell.mjs'

const ASSIGNMENT = /^([A-Za-z_]\w*)\+?=/
/** Words a shell reads ahead of a command that are not the command. */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}'])
/** Programs that run the rest of their words as a command, after options of their own. */
const PREFIXES = new Set(['command', 'exec', 'builtin', 'noglob', 'nocorrect', 'nohup', 'time'])
/**
 * Programs that run the rest of their words as a command after options of
 * their own, some of which take the next word as a value, and for `timeout`
 * after a duration. An option joined to its value (`-n10`, `--signal=KILL`,
 * `-oL`) is one word and needs no entry.
 */
const WRAPPERS = {
  nice: { valued: ['-n', '--adjustment'] },
  timeout: { valued: ['-s', '--signal', '-k', '--kill-after'], operands: 1 },
  gtimeout: { valued: ['-s', '--signal', '-k', '--kill-after'], operands: 1 },
  stdbuf: { valued: ['-i', '-o', '-e', '--input', '--output', '--error'] },
  caffeinate: { valued: ['-t', '-w'] },
  arch: { valued: ['-arch', '--arch', '-e', '-d'] },
  ionice: { valued: ['-c', '--class', '-n', '--classdata'] },
  setsid: { valued: [] },
}
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh'])
/** Programs whose words after `--` are file names, never a command. */
const NAMES_FILES_AFTER_DASHES = new Set(['git', 'grep', 'rg', 'ls', 'rm', 'cat', 'ag'])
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
 * @property {Map<string, { text: string, exact: boolean }>} set  the variables the line sets or exports before it runs (`export A=b; …`, `A=b; …`), by name, each with its last value
 * @property {string} dir      the directory it runs in: the last one that could be read off the line
 * @property {boolean} dirRead false when the line moves somewhere it does not spell out, such as `cd "$DIR"`
 * @property {string[]} stood  the directories the line stood in before it moved to `dir`, first to last: where the command runs instead when a `cd` on the way fails
 * @property {string} shown    the command as it was typed, for quoting back to a person
 * @property {boolean} [unread]  true for a shell handed a script made when the line runs: `program` is then `''`, and only the production gate looks at it
 * @property {boolean} alone   true when this is the one command of its line, after at most one `cd <dir> &&`: see `aloneOn`
 */

/**
 * Every program `line` would start, in the order it would run. `cwd` is the
 * directory the line starts in. Never throws.
 * @returns {Command[]}
 */
export function commands(line, cwd) {
  return readCommands(line, cwd).commands
}

/**
 * What `line` would start, read once: `commands`, every program it would
 * start, as `commands()` gives them, and `unnamed`, every command whose
 * program is named only when the line runs. That is a program word with a
 * variable or a substitution in it, one the shell builds from braces, and
 * one with an unquoted `*`, `?` or `[` (see `patterned`): the shell fills
 * each in, so what it starts cannot be read off the line. An unnamed command
 * has `program` `''` and `madeName` set. One with a pattern is among
 * `commands` as well, as the text it is typed as. Never throws.
 * @returns {{ commands: Command[], unnamed: Command[] }}
 */
export function readCommands(line, cwd) {
  const found = []
  const fed = [] // where a shell is started with no script of its own, so that it reads one from its input
  const walked = [] // every step read, in a script a shell is handed as well as on the line itself
  const unnamed = []
  walk(readLine(line), { dir: cwd, dirRead: true, stood: [], set: new Map(), walked, unnamed }, found, fed)
  // Which script goes to which shell is not read off the line, so each shell is taken to be handed each of them.
  if (fed.length) {
    const scripts = scriptsOn(line, found)
    const files = scriptFilesOn(line, found)
    // A script the outer shell fills in before a shell reads it is not the text on the line.
    if (filledIn(line, found)) for (const place of fed) addUnread(place.words, place.env, place, found)
    for (const place of fed) {
      for (const script of scripts) walk(readLine(script), within(place), found, [])
      // A file the shell reads on its input is the script that runs, and the words after `-s` are the script's.
      for (const file of files) add([file, ...place.params], place.env, place, found)
    }
  }
  const alone = aloneOn(walked, found)
  for (const command of found) command.alone = alone
  return { commands: found, unnamed }
}

/**
 * Whether the line holds one command and nothing else, after at most one
 * `cd <dir> &&`: `walked` is every step read, in the scripts shells are
 * handed too, and `found` every command recorded. A subshell, a
 * substitution, a pipe, a second command anywhere, or a program a command
 * hands another (`… -- deploy`) makes it not alone. So does a `cd` joined by
 * anything but `&&`, and a second `cd`.
 */
function aloneOn(walked, found) {
  if (found.length !== 1 || walked.some((step) => step.type !== 'command')) return false
  if (walked.length === 1) return true
  if (walked.length !== 2) return false
  const [first, second] = walked
  const program = unwrap(first.words.map(asRun)).words[0]
  return program?.exact === true && programName(program) === 'cd' && second.joined === '&&' && !first.pipe
}

/** A place of its own for what runs inside a subshell or another shell: what it sets and where it moves stay inside. */
const within = (place) => ({ ...place, set: new Map(place.set) })
/** The shell's own words for setting a variable. Whether the variable reaches the programs started after it is not told apart: it may. */
const SETTERS = new Set(['export', 'declare', 'typeset', 'readonly', 'local'])

const HERE_DOCUMENT = /(?<!<)<<(?!<)(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z_][\w.-]*))/g
const HERE_STRING = /<<<[ \t]*(?:'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"|([^\s;&|<>()]+))/g
/** Programs that print their words, which a pipe may carry into a shell. */
const PRINTERS = new Set(['echo', 'printf'])

/**
 * The text on `line` that a shell reading its standard input may be handed as
 * a script: the body of every here-document, every here-string, and what
 * each `echo` or `printf` among `found` prints, word by word and as a whole.
 */
function scriptsOn(line, found) {
  const scripts = []
  for (const opener of line.matchAll(HERE_DOCUMENT)) {
    const [, strip, single, double, bare] = opener
    const delimiter = single ?? double ?? bare
    const start = line.indexOf('\n', opener.index)
    if (start === -1) continue
    const body = []
    for (const text of line.slice(start + 1).split('\n')) {
      const row = text.replace(/\r$/, '')
      if ((strip ? row.replace(/^\t+/, '') : row) === delimiter) break
      body.push(row)
    }
    scripts.push(body.join('\n'))
  }
  for (const [, single, double, bare] of line.matchAll(HERE_STRING)) scripts.push(single ?? double?.replace(/\\(["\\$`])/g, '$1') ?? bare)
  for (const command of found) {
    if (!PRINTERS.has(command.program)) continue
    scripts.push(command.args.map((arg) => arg.text).join(' '), ...command.args.map((arg) => arg.text))
  }
  return scripts
}

/** A variable or a substitution the outer shell would fill in: `$…` or a backtick, not escaped. */
const FILLED_IN = /(?<!\\)[$`]/

/**
 * Whether a script on `line` that a shell may be handed on its input is made
 * in part when the line runs: a here-string that is not in single quotes, a
 * here-document whose delimiter is not quoted, or what an `echo` or `printf`
 * prints, with a variable or a substitution in it.
 */
function filledIn(line, found) {
  for (const [, , double, bare] of line.matchAll(HERE_STRING)) if (FILLED_IN.test(double ?? bare ?? '')) return true
  for (const opener of line.matchAll(HERE_DOCUMENT)) {
    const [whole, strip, single, double, delimiter] = opener
    if (single !== undefined || double !== undefined || whole.includes('\\')) continue // a quoted delimiter: the shell that reads the script fills it in itself
    const start = line.indexOf('\n', opener.index)
    if (start === -1) continue
    for (const text of line.slice(start + 1).split('\n')) {
      const row = text.replace(/\r$/, '')
      if ((strip ? row.replace(/^\t+/, '') : row) === delimiter) break
      if (FILLED_IN.test(row)) return true
    }
  }
  return found.some((command) => PRINTERS.has(command.program) && command.args.some((arg) => !arg.exact))
}

/** A file a command takes as its input: `< path`, and not `<<`, `<<<`, `<(…)` or `<&3`. */
const INPUT_FILE = /(?<![<>&\d])<(?![<(&])[ \t]*(?:'([^'\n]+)'|"([^"\n$`]+)"|([^\s;&|<>()'"$`]+))/g

/**
 * The files on `line` that a shell reading its standard input may be handed
 * as its script, each as the word that would start it: every file a command
 * takes as its input with `<`, and every file a `cat` among `found` prints.
 * Which of them reaches which shell is not read off the line.
 */
function scriptFilesOn(line, found) {
  const paths = []
  for (const [, single, double, bare] of line.matchAll(INPUT_FILE)) paths.push(single ?? double ?? bare)
  for (const command of found) {
    if (command.program !== 'cat') continue
    for (const arg of command.args) if (arg.exact && !arg.text.startsWith('-')) paths.push(command.dirRead ? resolve(command.dir, arg.text) : arg.text)
  }
  // A file is started from where it is, never looked up on PATH, so a bare name is written as a path.
  return paths.map((path) => (path.includes('/') ? path : `./${path}`)).map((text) => ({ text, exact: true, raw: text }))
}

/**
 * Whether a word as typed holds braces the shell would expand: `{a,b}` or
 * `{1..3}`, outside quotes and not after `$`. `{}`, `HEAD@{1}` and `${NAME}`
 * do not.
 */
function braced(raw) {
  let quote = null
  for (let i = 0; i < raw.length; i += 1) {
    const char = raw[i]
    if (quote === "'") {
      if (char === "'") quote = null
    } else if (char === '\\') {
      i += 1
    } else if (quote === '"') {
      if (char === '"') quote = null
    } else if (char === "'" || char === '"') {
      quote = char
    } else if (char === '{' && raw[i - 1] !== '$' && splitsBefore(raw, i + 1)) {
      return true
    }
  }
  return false
}

/** Whether the braces opened just before `from` close with a `,` or a `..` between them, at their own depth and outside quotes. */
function splitsBefore(raw, from) {
  let depth = 1
  let splits = false
  for (let i = from; i < raw.length; i += 1) {
    const char = raw[i]
    if (char === '\\') {
      i += 1
    } else if (char === "'" || char === '"') {
      const end = raw.indexOf(char, i + 1)
      if (end === -1) return false
      i = end
    } else if (char === '{') {
      depth += 1
    } else if (char === '}') {
      depth -= 1
      if (depth === 0) return splits
    } else if (depth === 1 && (char === ',' || (char === '.' && raw[i + 1] === '.'))) {
      splits = true
    }
  }
  return false
}

/** A word as the gates may trust it: one the shell would build from braces is made when the line runs. */
const asRun = (word) => (word.exact && braced(word.raw) ? { ...word, exact: false } : word)

/**
 * Follow the steps of a line, moving `place` as the line does and collecting
 * commands in `found`, and in `fed` each place a shell is started to read a
 * script from its input.
 */
function walk(steps, place, found, fed) {
  const outer = [] // the places to come back to when a subshell or a substitution ends
  for (const step of steps) {
    if (step.type !== 'leave') place.walked.push(step)
    if (step.type === 'enter') outer.push(within(place))
    else if (step.type === 'leave') Object.assign(place, outer.pop())
    else run(unwrap(step.words.map(asRun)), place, found, fed)
  }
}

/** One simple command, already unwrapped: `words[0]` is the program. */
function run({ words, env, unnamed }, place, found, fed) {
  if (unnamed) addUnnamed(unnamed, env, place)
  if (!words.length) {
    // `A=b` with no command after it sets `A` for the rest of the line.
    for (const [name, value] of env) place.set.set(name, value)
    return
  }
  const program = programName(words[0])
  const args = words.slice(1)
  if (SETTERS.has(program)) for (const arg of args) if (ASSIGNMENT.test(arg.text)) place.set.set(ASSIGNMENT.exec(arg.text)[1], { text: arg.text.slice(arg.text.indexOf('=') + 1), exact: arg.exact })

  if (program === 'cd' || program === 'pushd') {
    const before = place.dir
    Object.assign(place, moved(place, args, program))
    if (place.dir !== before) place.stood = [...place.stood, before]
  } else if (program === 'popd') {
    place.dirRead = false
  } else if (program === 'eval') {
    if (args.some((arg) => !arg.exact)) addUnread(words, env, place, found)
    // eval runs its words in the shell itself, so a cd inside it stays.
    walk(readLine(args.map((arg) => arg.text).join(' ')), place, found, fed)
  } else if (SHELLS.has(program)) {
    const flag = args.findIndex((arg) => /^-[A-Za-z]*c$/.test(arg.text))
    if (flag !== -1) {
      // What is typed of the script is still read: a command spelled out in it is judged as itself.
      if (args[flag + 1] && !args[flag + 1].exact) addUnread(words, env, place, found)
      if (args[flag + 1]) walk(readLine(args[flag + 1].text), within(place), found, fed)
    } else {
      // No `-c`: the first word that is not an option is a script, and the script is what runs.
      // With `-s`, or with no script named, the shell reads its script from its input.
      let i = 0
      let fromInput = false
      while (args[i] && /^[-+]/.test(args[i].text)) {
        if (/^-[A-Za-z]*s[A-Za-z]*$/.test(args[i].text)) fromInput = true
        i += SHELL_OPTIONS_WITH_VALUE.has(args[i].text) ? 2 : 1
      }
      if (fromInput || !args[i]) fed.push({ ...within(place), params: args.slice(i), env, words })
      // `bash <(cat deploy.sh)`: the script is what a command prints when the line runs.
      else if (/^[<=]\(/.test(args[i].raw)) addUnread(words, env, place, found)
      else add(args.slice(i), env, place, found)
    }
  } else if (program === 'source' || program === '.') {
    add(args, env, place, found)
  } else {
    add(words, env, place, found)
    // `aws-vault exec prod -- terraform destroy`: what follows `--` is a command of its own for any program that runs one.
    const dashes = args.findIndex((arg) => arg.exact && arg.text === '--')
    if (dashes !== -1 && args[dashes + 1] && !NAMES_FILES_AFTER_DASHES.has(program)) run(unwrap(args.slice(dashes + 1)), within(place), found, fed)
  }
}

/** Record a command, unless there is none or its program is named only when the line runs, which is recorded as unnamed. */
function add(words, env, place, found) {
  if (!words[0]) return
  if (!words[0].exact || patterned(words[0].raw)) addUnnamed(words, env, place)
  if (!words[0].exact) return
  found.push({ program: programName(words[0]), words, args: words.slice(1), env, set: new Map(place.set), dir: place.dir, dirRead: place.dirRead, stood: place.stood, shown: shown(words) })
}

/** Record a shell that is handed a script made when the line runs. `words` are the shell's own, for quoting back. */
function addUnread(words, env, place, found) {
  found.push({ program: '', words, args: words.slice(1), env, set: new Map(place.set), dir: place.dir, dirRead: place.dirRead, stood: place.stood, shown: shown(words), unread: true })
}

/** Record a command whose program is named only when the line runs. */
function addUnnamed(words, env, place) {
  place.unnamed.push({ program: '', words, args: words.slice(1), env, set: new Map(place.set), dir: place.dir, dirRead: place.dirRead, stood: place.stood, shown: shown(words), madeName: true })
}

/** Whether a word as typed holds a pattern the shell fills in from file names: `*`, `?` or `[`, outside quotes and not escaped. */
function patterned(raw) {
  let quote = null
  for (let i = 0; i < raw.length; i += 1) {
    const char = raw[i]
    if (quote === "'") {
      if (char === "'") quote = null
    } else if (char === '\\') {
      i += 1
    } else if (quote === '"') {
      if (char === '"') quote = null
    } else if (char === "'" || char === '"') {
      quote = char
    } else if (char === '*' || char === '?' || char === '[') {
      return true
    }
  }
  return false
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
    if (!word.exact) return { ...nothing, unnamed: words.slice(i) }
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
    } else if (Object.hasOwn(WRAPPERS, program)) {
      const { valued, operands = 0 } = WRAPPERS[program]
      i += 1
      while (words[i]?.text.startsWith('-')) i += valued.includes(words[i].text) ? 2 : 1
      i += operands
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
  // A variable or a substitution ends what is typed, and so do braces the shell would expand: nothing after them is as it looks.
  const cut = word.raw.search(/[$`]|[<>]\(/)
  const typed = cut === -1 ? (braced(word.raw) ? word.raw.slice(0, word.raw.indexOf('{')) : '') : word.raw.slice(0, cut)
  return (braced(typed) ? typed.slice(0, typed.indexOf('{')) : typed).replace(/["'\\]/g, '')
}

/**
 * Whether `word` may be one of `candidates` once the line runs. A word typed
 * in full is one of them or is not. A word made in part when the line runs is
 * known only as far as it is typed, and may be any candidate that begins that
 * way. An unquoted variable that holds several words is not accounted for.
 */
/** A word in double quotes from end to end is one word when the line runs, whatever it holds: the shell does not split it. Any other word with a variable in it may become several. */
export const oneWord = (word) => /^"(?:[^"\\]|\\[\s\S])*"$/.test(word.raw)

export function mayBe(word, candidates) {
  if (word.exact) return candidates.includes(word.text)
  const typed = typedStart(word)
  return candidates.some((candidate) => candidate.startsWith(typed))
}

/**
 * Whether the word at `at` among a program's `args` is read by the program
 * as a flag of its own, for a program that takes its flags the usual way.
 * It is when every word up to it is typed in full, none of them is `--`,
 * which ends the flags, and the word before it is not a flag that may take
 * it as its value. A flag takes no value from the next word when it carries
 * one after `=`, or is among `alone`, the flags known to stand alone.
 * Anything short of that is not known, and the answer is no.
 */
export function standsAlone(args, at, alone = new Set()) {
  for (let i = 0; i <= at; i += 1) if (!args[i].exact || (i < at && args[i].text === '--')) return false
  const before = args[at - 1]
  return !before || !before.text.startsWith('-') || before.text === '-' || before.text.includes('=') || alone.has(before.text)
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** Words as typed, one space between them, with long words and long commands cut short. */
export function shown(words) {
  return clip(words.map((word) => clip(word.raw.replace(/\s+/g, ' '), 80)).join(' '), 240)
}
