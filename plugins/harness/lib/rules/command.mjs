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
 * What is seen is the command line of the Bash call, and what git says one of
 * its aliases stands for. Not what a script file or a Makefile target goes on
 * to run, and not a program the line names at run time (`$GIT add .`).
 */

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, resolve } from 'node:path'
import { ask, GitSilent } from './ask.mjs'
import { aboutClaudeSession } from './claude-session.mjs'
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
 * git's own commands, as `git --list-cmds=main` lists them in git 2.50.1. Git
 * runs one of these whatever an alias of the same name says, so only a word
 * that is not one of them is looked up as an alias.
 */
const GIT_COMMANDS = new Set(
  'add am annotate apply archive backfill bisect blame branch bugreport bundle cat-file check-attr check-ignore check-mailmap check-ref-format checkout checkout--worker checkout-index cherry cherry-pick clean clone column commit commit-graph commit-tree config count-objects credential credential-cache credential-cache--daemon credential-osxkeychain credential-store daemon describe diagnose diff diff-files diff-index diff-pairs diff-tree difftool difftool--helper fast-export fast-import fetch fetch-pack filter-branch fmt-merge-msg for-each-ref for-each-repo format-patch fsck fsck-objects fsmonitor--daemon gc get-tar-commit-id grep gui--askpass hash-object help hook http-backend http-fetch http-push imap-send index-pack init init-db interpret-trailers log ls-files ls-remote ls-tree mailinfo mailsplit maintenance merge merge-base merge-file merge-index merge-octopus merge-one-file merge-ours merge-recursive merge-recursive-ours merge-recursive-theirs merge-resolve merge-subtree merge-tree mergetool mktag mktree multi-pack-index mv name-rev notes p4 pack-objects pack-redundant pack-refs patch-id pickaxe prune prune-packed pull push quiltimport range-diff read-tree rebase receive-pack reflog refs remote remote-ext remote-fd remote-ftp remote-ftps remote-http remote-https repack replace replay request-pull rerere reset restore rev-list rev-parse revert rm send-email send-pack sh-i18n--envsubst shell shortlog show show-branch show-index show-ref sparse-checkout stage stash status stripspace submodule submodule--helper subtree switch symbolic-ref tag unpack-file unpack-objects update-index update-ref update-server-info upload-archive upload-archive--writer upload-pack var verify-commit verify-pack verify-tag version web--browse whatchanged worktree write-tree'.split(' '),
)
/** How many aliases deep an alias is followed, as git itself stops an alias that names itself. */
const ALIAS_DEPTH = 10

/**
 * One simple command of a line: a program and its words, in command position.
 *
 * @typedef {object} Command
 * @property {string | null} program  the program's name, without the directory it was found in: `git`, `npm`, `rm`. `null` when the line names it at run time, as in `"$TOOL" destroy`
 * @property {import('./shell.mjs').Word} programWord  the word that names the program, as the line gives it: with its directory, and marked not exact when it is made at run time
 * @property {import('./shell.mjs').Word[]} env  the assignments the program is started with, `NAME=value`: those in front of it on the line, and those `env` is given. A variable named at run time keeps its name, as in `NAME="$VALUE"`
 * @property {string | null} subcommand  for git, its command word (`add`, `commit`) when that is literal; otherwise `null`. `git --help <command>` and `git -h <command>` are `git help <command>`, and their command word is `help`
 * @property {import('./shell.mjs').Word[]} args  every word after the program. For git, the options it takes ahead of its command are set aside: its `args` are the command word and everything after it
 * @property {string} dir  the directory it runs in: the last one that could be read off the line
 * @property {boolean} dirRead  false when the line moves somewhere it does not spell out, such as `cd "$DIR"`
 * @property {string} shown  the command as it was typed, for quoting back to an agent or a person
 * @property {string[]} input  the text the line itself hands it on its standard input: a here-document, a here-string, or what an `echo`, `printf` or `cat` before a `|` writes. Empty when it reads nothing the line spells out
 * @property {number} id  its place in the list `readCommands` returns
 * @property {Set<number>} after  the commands (by `id`) that are sure to have run and succeeded whenever this one runs: those it follows through `&&` alone. After `;`, a new line, `||`, `&` or a pipe, nothing before is sure. A pipeline or a subshell succeeds when its last command does; a substitution, and a script handed to a shell, start from what held for the command they run in
 * @property {string} [unresolved]  for git, why the alias its command word may be could not be read: git gave no answer. Its `subcommand` is then `null`, and what it runs is not known
 *
 * @typedef {Command} Invocation  a command a rule is about: its program is `git` or `gh`, or it may start a Claude session without the harness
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
 * `sudo`, `nice`, `timeout`, `stdbuf`, `caffeinate`, `arch`): `env -S '…'` is
 * read as the words it splits its value into, and the name `exec -a` is given
 * is not the program. Text that is only written down is never a command: a
 * quoted string, a comment, the body of a here-document.
 *
 * A git command whose word is not one of git's own commands is looked up as an
 * alias (`git config --get alias.<word>`, or `-c alias.<word>=…` on the line)
 * and read as what it stands for: `git ci -m x` with `alias.ci = commit -v` is
 * `git commit -v -m x`, still shown as typed and with the alias named. An
 * alias that starts with `!` runs a shell command, and that command is read
 * as a script, run where git runs it, at the top of the work tree. Pass
 * `{ aliases: false }` to leave aliases unread; then git is never asked.
 *
 * A shell that is handed a script is reported, and the commands of the script
 * after it: the script after `-c`, or the one the line hands it on its input
 * (`bash <<EOF`, `sh <<< '…'`, `echo '…' | sh`) when it names no script file.
 * So are `npx` and `npm exec` told to run a script with `-c` (`--call`).
 * So are `xargs` and `find`, and after them the command they are told to run:
 * what `xargs` adds from its input is read when the line hands it that input
 * (`echo . | xargs git add` is `git add .`) and left out otherwise, and a
 * placeholder (`{}`, or the one `-I` names) is marked as not known. A command that only
 * looks a program up (`command -v git`) runs nothing and is not reported.
 *
 * It never throws on a line it cannot make sense of: what it can read is
 * reported and the rest is left out.
 *
 * @returns {Command[]}
 */
export function readCommands(line, cwd, { aliases = true } = {}) {
  const reading = { commands: [], aliases }
  walk(readLine(line), { dir: cwd, dirRead: true }, reading)
  return reading.commands
}

/**
 * Every command in `line` a rule is about, in the order it would run: the
 * commands `readCommands` reports that run `git` or `gh`, and those that may
 * start a Claude session without the harness (`claude-session.mjs`), with
 * every other command left out.
 * @returns {Invocation[]}
 */
export function invocations(line, cwd, options) {
  return readCommands(line, cwd, options).filter((command) => command.program === 'git' || command.program === 'gh' || aboutClaudeSession(command))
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
function walk(steps, place, reading, base = new Set()) {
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
      const command = run(unwrap(step.words), place, reading, input, after)
      piped = step.pipe && command ? writes(command) : null
      previous = { id: command ? command.id : null, after, joined: step.joined }
    }
  }
}

/**
 * One simple command, already unwrapped: `words[0]` is the program and `env`
 * the assignments it is started with. `after` is what is sure to have
 * succeeded when it runs. Returns the command, or null when there is none.
 */
function run({ words, env }, place, reading, input = [], after = new Set()) {
  if (!words.length) return null
  const program = words[0].exact ? programName(words[0]) : null
  const args = words.slice(1)

  const { script, ...read } = program === 'git' ? gitCall(words, place, input, reading) : { program, subcommand: null, args, dir: place.dir, dirRead: place.dirRead, shown: shown(words), input }
  const command = { ...read, programWord: words[0], env, id: reading.commands.length, after }
  reading.commands.push(command)
  if (script) {
    // An alias that starts with `!`: its shell command is what runs, at the top of the work tree.
    const from = reading.commands.length
    walk(readLine(script.text), { dir: script.dir, dirRead: place.dirRead }, reading, after)
    for (const inner of reading.commands.slice(from)) inner.shown = `${command.shown} (the alias \`${script.name}\` runs \`${inner.shown}\`)`
  }

  if (program === 'cd' || program === 'pushd') {
    Object.assign(place, moved(place, args, program))
  } else if (program === 'popd') {
    place.dirRead = false
  } else if (program === 'eval') {
    // eval runs its words in the shell itself, so a cd inside it stays.
    walk(readLine(args.map((arg) => arg.text).join(' ')), place, reading, after)
  } else if (SHELLS.has(program)) {
    // The script runs in a shell of its own, so where it goes the rest of the line does not follow.
    const flag = args.findIndex((arg) => /^-[A-Za-z]*c$/.test(arg.text))
    if (flag !== -1) {
      if (args[flag + 1]) walk(readLine(args[flag + 1].text), { ...place }, reading, after)
    } else if (scriptOnInput(args)) {
      for (const script of input) walk(readLine(script), { ...place }, reading, after)
    }
  } else if (program === 'xargs') {
    run(unwrap(xargsRuns(args, input)), { ...place }, reading, [], after)
  } else if (program === 'find') {
    for (const { words: template, there } of findRuns(args)) run(unwrap(template), { dir: place.dir, dirRead: place.dirRead && !there }, reading, [], after)
  } else if (program === 'npx' || (program === 'npm' && npmExec(args) !== -1)) {
    // `npx -c '…'` and `npm exec -c '…'` (`--call`) run the script in a shell of its own.
    const script = calledScript(args, program === 'npm' ? npmExec(args) + 1 : 0)
    if (script !== null) walk(readLine(script), { ...place }, reading, after)
  }
  return command
}

/** Where `exec` (or `x`) is among npm's words, when it is npm's command: its first word that is not an option. -1 otherwise. */
function npmExec(args) {
  const i = args.findIndex((arg) => !arg.text.startsWith('-'))
  return i !== -1 && args[i].exact && (args[i].text === 'exec' || args[i].text === 'x') ? i : -1
}

/**
 * The script `npx` or `npm exec` is told to run with `-c` or `--call`, when it
 * is spelled out on the line; null otherwise. `from` is where its options
 * start. Only its own options count: those ahead of the package it runs, so
 * `npx prettier -c .` is prettier's `-c`.
 */
function calledScript(args, from) {
  for (let i = from; i < args.length; i += 1) {
    const { text, exact } = args[i]
    if (text === '--' || !text.startsWith('-')) return null // the package, and its own words after it
    if (!exact) continue
    if (text === '-c' || text === '--call') return args[i + 1]?.exact ? args[i + 1].text : null
    if (text.startsWith('--call=')) return text.slice('--call='.length)
    if (text === '-p' || text === '--package') i += 1
  }
  return null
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
 * The words of a simple command from its program on (`words`), with what
 * stands in front of the program removed: shell keywords, the `function name`
 * that opens a function, assignments, and the programs that only run another
 * (`env`, `rtk`, `command`, `exec`, `time`, `sudo`, `timeout` and the like).
 * The assignments are kept apart, as the `env` the program is started with.
 * `words` is empty when nothing is run: `command -v git` looks a program up,
 * `sudo -l` lists, `done` closes a loop, and `for f in a b` names what a loop
 * goes through.
 */
function unwrap(words) {
  const env = []
  const nothing = { words: [], env }
  let i = 0
  for (;;) {
    const word = words[i]
    if (!word) return nothing
    if (ASSIGNMENT.test(word.text)) {
      env.push(word)
      i += 1
      continue
    }
    if (!word.exact) return { words: words.slice(i), env } // the program is named at run time
    const program = programName(word)

    if (KEYWORDS.has(program)) {
      i += 1
    } else if (NOT_A_COMMAND.has(program)) {
      return nothing
    } else if (program === 'function') {
      i += 2 // `function name { … }`: the word after it is the name, and the body follows
    } else if (program === 'env') {
      i += 1
      while (words[i] && (words[i].text.startsWith('-') || ASSIGNMENT.test(words[i].text))) {
        const option = words[i].text
        if (ASSIGNMENT.test(option)) env.push(words[i])
        const split = splitString(words, i)
        if (split) {
          // `env -S 'a b'` splits its value into words of its own, which env then reads as it reads the rest.
          words = [...split.words, ...words.slice(split.next)]
          i = 0
          continue
        }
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
        // `exec -a name`: the name is what the program is told it is called, not the program.
        i += program === 'exec' && /^-[cl]*a$/.test(words[i].text) ? 2 : 1
      }
    } else if (Object.hasOwn(WRAPPERS, program)) {
      const wrapper = WRAPPERS[program]
      const own = ownOptions(words, i + 1, wrapper)
      if (wrapper.nothing?.some((option) => own.seen.has(option))) return nothing
      i = own.next + (wrapper.operands ?? 0)
    } else if (program === 'arch') {
      i += 1
      while (words[i]?.text.startsWith('-')) i += ARCH_OPTIONS_WITH_VALUE.has(words[i].text) ? 2 : 1
    } else {
      return { words: words.slice(i), env }
    }
  }
}

/**
 * The words `env -S` (`--split-string`) makes of its value, when `words[i]` is
 * that option and the value is spelled out on the line, and where the words
 * after the value start (`next`). Null for any other option, and for a value
 * made at run time, which is read past as before.
 */
function splitString(words, i) {
  const { text, exact } = words[i]
  let value
  let next = i + 1
  if (text === '-S' || text === '--split-string') {
    value = words[i + 1]
    next = i + 2
  } else if (text.startsWith('--split-string=')) {
    value = { text: text.slice('--split-string='.length), exact }
  } else if (/^-S./s.test(text)) {
    value = { text: text.slice(2), exact }
  }
  if (!value?.exact) return null
  return { words: readLine(value.text).find((step) => step.type === 'command')?.words ?? [], next }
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

/** The options of `xargs` after which what it reads is not split at blanks, or is read from a file: `-0`, `-d`, `-a`. */
const XARGS_SPLITS_OTHERWISE = ['0', 'null', 'd', 'delimiter', 'a', 'arg-file']

/**
 * The command `xargs` is told to run: the words after its own options. When
 * the line itself hands xargs what it reads (`input`: an `echo` before a `|`,
 * a `<<<` string) and no placeholder is in play, the words xargs adds from it
 * come after, split at blanks and new lines with quotes and backslashes
 * removed, as xargs splits them: `echo . | xargs git add` runs `git add .`.
 * With no command, xargs runs `echo`, so nothing is added to read.
 */
function xargsRuns(args, input = []) {
  const own = ownOptions(args, 0, XARGS)
  // GNU `-i` and `--replace` use `{}` unless they name another placeholder.
  const marker = own.values.get('I') ?? own.values.get('J') ?? (own.seen.has('i') || own.seen.has('replace') ? '{}' : null)
  const words = args.slice(own.next).map(withPlaceholder(marker))
  if (!words.length || marker || XARGS_SPLITS_OTHERWISE.some((option) => own.seen.has(option))) return words
  return [...words, ...xargsWords(input.join('\n')).map((text) => ({ text, exact: true, raw: text }))]
}

/** What `xargs` makes of the text it reads, by default: words split at blanks and new lines, with quotes and backslashes removed. */
function xargsWords(text) {
  const words = []
  let word = null
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]
    if (/\s/.test(c)) {
      if (word !== null) words.push(word)
      word = null
    } else if (c === '\\') {
      word = (word ?? '') + (text[i + 1] ?? '')
      i += 1
    } else if (c === '"' || c === "'") {
      const close = text.indexOf(c, i + 1)
      const end = close === -1 ? text.length : close
      word = (word ?? '') + text.slice(i + 1, end)
      i = end
    } else {
      word = (word ?? '') + c
    }
  }
  if (word !== null) words.push(word)
  return words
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

/**
 * A git command: the options git takes before its command are read and set
 * aside, and an alias is read as what it stands for. Comes with `script` when
 * the alias runs a shell command: its text, where it runs, and the alias.
 */
function gitCall(words, place, input, reading) {
  let at = { dir: place.dir, dirRead: place.dirRead }
  let help = null
  const given = new Map() // aliases set on the line itself: `git -c alias.ci=commit ci`
  let i = 1
  while (words[i]?.text.startsWith('-')) {
    const option = words[i].text
    if (option === '-C' && words[i + 1]) at = step(at, words[i + 1])
    if (option === '--help' || option === '-h') help = words[i]
    const set = option === '-c' && words[i + 1]?.exact ? /^alias\.([^=]+)=(.*)$/is.exec(words[i + 1].text) : null
    if (set) given.set(set[1].toLowerCase(), set[2])
    i += GIT_OPTIONS_WITH_VALUE.has(option) ? 2 : 1
  }
  const call = { program: 'git', ...at, shown: shown(words), input }
  // `git --help commit` and `git -h commit` are `git help commit`: they show the manual and run nothing.
  if (help) return { ...call, subcommand: 'help', args: [{ ...help, text: 'help', exact: true }, ...words.slice(i)] }

  let args = words.slice(i)
  const names = []
  for (let depth = 0; reading.aliases && depth < ALIAS_DEPTH; depth += 1) {
    const word = args[0]
    if (!word?.exact || GIT_COMMANDS.has(word.text)) break
    let value
    try {
      value = given.get(word.text.toLowerCase()) ?? ask(existing(at.dir), 'config', '--get', `alias.${word.text}`)
    } catch (error) {
      if (!(error instanceof GitSilent)) throw error
      return { ...call, subcommand: null, args, unresolved: `git could not be asked what \`${word.text}\` stands for: ${error.message}` }
    }
    if (value === null || value === undefined) break // not an alias: git will say it has no such command
    names.push(word.text)
    if (value.startsWith('!')) return { ...call, subcommand: null, args, script: { text: value.slice(1), dir: workTreeTop(existing(at.dir)), name: names[0] } }
    const expansion = readLine(value).find((step) => step.type === 'command')?.words ?? []
    args = [...expansion, ...args.slice(1)]
  }
  const command = args[0]
  const runs = names.length ? ` (the alias \`${names[0]}\` runs \`${clip(['git', ...args.map((word) => word.raw)].join(' '), 240)}\`)` : ''
  return { ...call, subcommand: command?.exact ? command.text : null, args, shown: `${call.shown}${runs}` }
}

/**
 * The finding for `rule` about a git command whose alias could not be read,
 * because git gave no answer (`call.unresolved`): what it runs is not known,
 * so every rule a git command could break counts it as broken.
 */
export function aliasNotRead(call, rule) {
  return { rule, found: `${call.shown} (${call.unresolved}, so what it runs is not known)`, instead: 'write the git command out in full rather than through the alias, or ask again once git answers. If git keeps failing, tell the person: the harness cannot read what the alias runs.' }
}

/** `dir`, or the nearest directory above it that exists: where git can be asked about a directory a line is still to make. */
function existing(dir) {
  let at = dir
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at)
  return at
}

/** The top of the work tree `dir` is in, where git runs an alias's shell command; `dir` itself outside one, or when git gives no answer. */
function workTreeTop(dir) {
  try {
    return ask(dir, 'rev-parse', '--show-toplevel') ?? dir
  } catch (error) {
    if (!(error instanceof GitSilent)) throw error
    return dir
  }
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** The command as typed, one space between words, with long words and long commands cut short. */
function shown(words) {
  return clip(words.map((word) => clip(word.raw.replace(/\s+/g, ' '), 80)).join(' '), 240)
}
