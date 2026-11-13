/**
 * The rule that keeps every Claude session an agent starts under the harness.
 *
 * Claude Code started with `--bare` or `--safe-mode` loads no plugins, and the
 * harness's hooks come with its plugin, so a session an agent started that way
 * would run with none of the harness's rules. (Safe mode still applies hooks
 * set in managed policy; it loads no plugin, managed or not.) Claude Code documents a variable as the same as each flag,
 * `CLAUDE_CODE_SIMPLE` for `--bare` and `CLAUDE_CODE_SAFE_MODE` for
 * `--safe-mode` (its environment variables reference, which also says the
 * programs Claude Code starts in safe mode inherit the variable). A variable
 * set for one program reaches every program that one starts. So a
 * command is refused when it starts Claude Code with either flag, or with
 * inline `--settings` that names either variable, and when it sets either
 * variable for any program at all: the two names mean nothing to anything
 * else, and a script or a Makefile may start Claude Code later.
 *
 * Claude Code is known by the name it is run by (`claude`, by any path), by
 * the file a name leads to (a link to it, or another version beside the one
 * `claude` runs, which is how the native installer keeps it), by its package
 * run without installing it (`npx @anthropic-ai/claude-code`, `pnpm dlx`,
 * `bunx` and the like), and by a program that hands it the rest of its words
 * after `--`. A program named at run time is taken for Claude Code when the
 * words that name it say `claude`.
 *
 * The commands are handed in as `command.mjs` reads them; this module reads
 * nothing of its own from the line.
 */

import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'

const RULE = 'claude-without-harness'
/** Each variable Claude Code documents as the same as one of the flags. */
const VARIABLES = { CLAUDE_CODE_SIMPLE: '--bare', CLAUDE_CODE_SAFE_MODE: '--safe-mode' }
const FLAG = /^(--bare|--safe-mode)(?:=.*)?$/s
const VARIABLE = /^(CLAUDE_CODE_SIMPLE|CLAUDE_CODE_SAFE_MODE)(?:\+?=|$)/
/** The shell's own commands that set a variable. */
const SETTERS = new Set(['export', 'declare', 'typeset', 'readonly', 'local'])
/** The package Claude Code is published as, with a version or not, and as `npx --package=` names it. */
const PACKAGE = /^(?:--package=)?@anthropic-ai\/claude-code(?:@\S*)?$/i
/** The programs that run a package's command, and those that do so after one of `RUN_VERBS`: `npm exec`, `pnpm dlx`, `bun x`. */
const RUNNERS = new Set(['npx', 'pnpx', 'bunx'])
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun'])
const RUN_VERBS = new Set(['exec', 'x', 'dlx'])

const WHY = "loads no plugins, so none of the harness's hooks would hold the session it starts"
const INSTEAD = 'start Claude Code without `--bare`, `--safe-mode`, `CLAUDE_CODE_SIMPLE` or `CLAUDE_CODE_SAFE_MODE`, on the line or in its `--settings`, and the session runs under the harness. A session without plugins is one the person starts, not an agent: if one is needed, tell the person.'
/** Either variable's name, wherever it sits in a text. */
const NAMES = /CLAUDE_CODE_(?:SIMPLE|SAFE_MODE)/g

/** The flag a word is, `--bare` or `--safe-mode`, when it is written out on the line: alone, or with `=` and a value. */
const flagOf = (word) => (word.exact ? (FLAG.exec(word.text)?.[1] ?? null) : null)
/** The variable a `NAME=value` or a `NAME` sets, when it is one of the two. */
const variableOf = (text) => VARIABLE.exec(text)?.[1] ?? null
const ticked = (names) => [...new Set(names)].map((name) => `\`${name}\``).join(' and ')

/**
 * The variables of the two that an inline settings value names: in its text,
 * and in the keys and strings of the JSON it holds once read, so a JSON
 * `\u` escape of a letter hides nothing. Claude Code takes `--settings` as "a
 * settings JSON file or an inline JSON string" (its CLI reference); a value
 * that does not start with `{` is a file, and what the file holds is not on
 * the line.
 */
function namedInSettings(text) {
  if (!text.trimStart().startsWith('{')) return []
  const texts = [text]
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = undefined // not JSON a reader can take apart: its text is all there is
  }
  const pending = [parsed] // walked without recursion, so no nesting can throw inside the hook
  while (pending.length) {
    const value = pending.pop()
    if (typeof value === 'string') texts.push(value)
    else if (value && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) {
        texts.push(key)
        pending.push(inner)
      }
    }
  }
  return [...new Set(texts.flatMap((each) => each.match(NAMES) ?? []))]
}

/** The variables of the two that the `--settings` values among `args` name, when a value is written out on the line. */
function settingsVariables(args) {
  const names = []
  for (let i = 0; i < args.length; i += 1) {
    const { text, exact } = args[i]
    if (!exact) continue
    if (text === '--settings' && args[i + 1]?.exact) names.push(...namedInSettings(args[i + 1].text))
    else if (text.startsWith('--settings=')) names.push(...namedInSettings(text.slice('--settings='.length)))
  }
  return [...new Set(names)]
}

/** The variable one of the shell's setters sets, as in `export CLAUDE_CODE_SIMPLE=1`; null for any other command. */
function setterSets({ program, args }) {
  if (!SETTERS.has(program)) return null
  if (program === 'export' && args.some((arg) => arg.exact && /^-[a-z]*n/.test(arg.text))) return null // `export -n` takes the export away
  for (const arg of args) {
    const name = variableOf(arg.text)
    if (name) return name
  }
  return null
}

/**
 * Whether this rule could be about `command`: a flag of the two is written on
 * it, it sets one of the two variables, or a `--settings` value written on it
 * names one. What `command.mjs` hands the rules checks is narrowed by this,
 * so a line with none of these costs nothing more.
 */
export function aboutClaudeSession(command) {
  return command.args.some((arg) => flagOf(arg) !== null) || command.env.some((word) => variableOf(word.text) !== null) || setterSets(command) !== null || settingsVariables(command.args).length > 0
}

/** The files `claude` leads to, wherever it is found on `PATH`, each as its real path. */
function claudeFiles(path) {
  const files = new Set()
  for (const dir of path.split(delimiter)) {
    if (!dir) continue
    const real = executable(join(dir, 'claude'))
    if (real) files.add(real)
  }
  return files
}

/** The real path of `file` when it is a file that can be run; null otherwise, and never an error. */
function executable(file) {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile() ? realpathSync(file) : null
  } catch {
    return null
  }
}

/** The real path of the program a word names, run from `dir`: by its path, or looked up on `PATH`. */
function located(text, dir, path) {
  if (text.includes('/')) {
    let file = text
    if (file === '~' || file.startsWith('~/')) file = homedir() + file.slice(1)
    else if (file.startsWith('~')) return null
    return executable(resolve(dir, file))
  }
  for (const entry of path.split(delimiter)) {
    if (!entry) continue
    const real = executable(join(resolve(dir, entry), text))
    if (real) return real
  }
  return null
}

/**
 * How the program a word names is Claude Code, when it is: the same file
 * `claude` leads to, or another version beside it in a `versions` directory.
 * `known` is what is looked up once per line.
 */
function sameFile(word, dir, known) {
  if (!word.exact) return null
  const real = located(word.text, dir, known.path)
  if (!real) return null
  if (known.files().has(real)) return `\`${word.raw}\` is Claude Code: it leads to ${real}, the file \`claude\` on the PATH runs`
  for (const file of known.files()) {
    if (basename(dirname(file)) === 'versions' && dirname(file) === dirname(real)) return `\`${word.raw}\` is Claude Code: ${real} is another version of ${file}, the file \`claude\` on the PATH runs`
  }
  return null
}

const namedClaude = (word) => basename(word.text).toLowerCase() === 'claude'

/**
 * Whether a package manager's command runs Claude Code's package: by the
 * package's name, or by the name of its command, `claude`. `npm`, `pnpm`,
 * `yarn` and `bun` run a package when their command, the first word that is
 * not an option, is `exec`, `x` or `dlx`.
 */
function runsClaudePackage({ program, args }) {
  const verb = args.find((arg) => !arg.text.startsWith('-'))
  const runner = RUNNERS.has(program) || (PACKAGE_MANAGERS.has(program) && verb?.exact && RUN_VERBS.has(verb.text))
  return runner && args.some((arg) => arg.exact && (PACKAGE.test(arg.text) || arg.text === 'claude'))
}

/**
 * How a command starts Claude Code, and from which of its words on a flag is
 * Claude Code's own: `{ from, how }`, `how` null when it is run by its name.
 * Null when it starts something else, or when that cannot be told.
 */
function startsClaude(call, known) {
  const word = call.programWord
  if (namedClaude(word)) return { from: 0, how: null }
  if (!word.exact) return /\bclaude\b/i.test(word.raw) ? { from: 0, how: `\`${word.raw}\` names Claude Code when the line runs` } : null
  if (runsClaudePackage(call)) return { from: 0, how: 'which runs Claude Code from its package, `@anthropic-ai/claude-code`' }
  const same = sameFile(word, call.dir, known)
  if (same) return { from: 0, how: same }
  const handoff = call.args.findIndex((arg) => arg.exact && arg.text === '--')
  const next = handoff === -1 ? null : call.args[handoff + 1]
  if (next && (namedClaude(next) || sameFile(next, call.dir, known))) return { from: handoff + 2, how: `which hands \`${next.raw}\` the words after \`--\`, and \`${next.raw}\` is Claude Code` }
  return null
}

/**
 * Every command of the line that would start a Claude session with no
 * plugins: Claude Code with `--bare` or `--safe-mode`, or with a `--settings`
 * value that names `CLAUDE_CODE_SIMPLE` or `CLAUDE_CODE_SAFE_MODE`, and any
 * command started with, or setting, either variable.
 * The PATH looked through is the hook's own, which is Claude Code's.
 */
export function claudeWithoutHarness(calls) {
  let files = null
  const known = { path: process.env.PATH ?? '', files: () => (files ??= claudeFiles(known.path)) }
  const findings = []
  for (const call of calls) {
    for (const word of call.env ?? []) {
      const name = variableOf(word.text)
      if (name) findings.push({ rule: RULE, found: `${call.shown} (started with \`${name}\` set, which Claude Code reads as \`${VARIABLES[name]}\`: Claude Code started by this command, or by any program it starts, ${WHY})`, instead: INSTEAD })
    }
    const set = setterSets(call)
    if (set) findings.push({ rule: RULE, found: `${call.shown} (which sets \`${set}\`, which Claude Code reads as \`${VARIABLES[set]}\`: Claude Code started while it is set ${WHY})`, instead: INSTEAD })

    if (!call.args.some((arg) => flagOf(arg) !== null) && !settingsVariables(call.args).length) continue
    const started = startsClaude(call, known)
    if (!started) continue
    const own = call.args.slice(started.from) // Claude Code's own words
    const flags = own.map(flagOf).filter(Boolean)
    if (flags.length) {
      const found = started.how ? `${call.shown} (${started.how}; with ${ticked(flags)}, it ${WHY})` : `${call.shown} (with ${ticked(flags)}, Claude Code ${WHY})`
      findings.push({ rule: RULE, found, instead: INSTEAD })
    }
    const named = settingsVariables(own)
    if (named.length) {
      const what = `its \`--settings\` value names ${ticked(named)}, which Claude Code reads as ${ticked(named.map((name) => VARIABLES[name]))}: Claude Code started with it set ${WHY}`
      findings.push({ rule: RULE, found: `${call.shown} (${started.how ? `${started.how}; ${what}` : what})`, instead: INSTEAD })
    }
  }
  return findings
}
