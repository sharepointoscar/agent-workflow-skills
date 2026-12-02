/**
 * The gate about the harness's own person-wide settings.
 *
 * `<harness home>/config.json` is where a person makes a gate stricter for
 * every repository, and an agent that rewrites it takes that back, so it is
 * the person's to change. It cannot soften a gate: only the root-owned file
 * can (`root-settings.mjs`), and the account an agent runs as cannot write
 * that one. Two things are protected:
 * the file, and the harness home as a directory entry, because whoever can
 * move that directory aside and put another in its place has rewritten the
 * file without ever naming it.
 *
 * The file tools (`Write`, `Edit`, `MultiEdit`, `NotebookEdit`) name one
 * path, and it is judged by where it leads, not by how it is written: see
 * `reach.mjs`. A path that leads to the file, or to the harness home itself,
 * is refused. Reading is no business of this gate.
 *
 * A Bash line is judged twice over.
 *
 * - The file. A line that names it is refused unless it only reads it: every
 *   program on the line is one that cannot change a file it is given, nothing
 *   is redirected onto it, and no redirection goes to a path the line makes
 *   only as it runs. The file is named when the text of the
 *   line, quotes removed, holds one of the ways its path is usually written
 *   (in full, with `~`, `$HOME` or `$HARNESS_HOME`, or `config.json` after a
 *   `cd` into the harness home), so a path inside `bash -c`, `python3 -c` or
 *   a heredoc is found; and when an argument of a command, or the target of a
 *   redirection, leads to it by any path.
 * - The directory. A command that is handed the harness home itself, as an
 *   argument or as the target of a redirection, is refused unless its
 *   program is one that leaves a directory as it found it. Looking inside the
 *   harness home, and changing anything in it but the settings, is not held.
 *   A folder that holds the harness home is protected from the two programs
 *   that take a folder away, `mv` (as what is moved, not as where to) and
 *   `rm`, with `rmdir` and `unlink`.
 *
 * A variable in a path is filled in when the line itself sets it (`F=<path>;
 * … > "$F"`), with every value the line gives it, and `$HOME` and
 * `$HARNESS_HOME` are filled in as the session has them.
 *
 * Not seen in a Bash line: a path made when the line runs (a variable the
 * line does not set, a substitution) unless the line also names the file, a
 * pattern (`harness/*`), a folder that holds the harness home being replaced
 * by a program other than `mv` and `rm`, a path inside a
 * script's own text unless it is one of the usual spellings of the file, and
 * what a program started by `xargs` or a script goes on to do.
 */

import { homedir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { harnessHome, tildify } from '../home.mjs'
import { found } from './finding.mjs'
import { reach, samePlace } from './reach.mjs'

const GATE = 'harness-settings'
/** The tools that write a file, and where the input of each names it. */
const WRITES = { Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' }
/** Programs that cannot change a file they are given. Anything else that names the file is taken to be able to. */
const READERS = new Set(['cat', 'less', 'more', 'head', 'tail', 'jq', 'grep', 'rg', 'wc', 'stat', 'ls', 'file', 'test', '[', 'echo', 'printf', 'diff', 'cmp', 'shasum', 'sha256sum', 'md5', 'md5sum', 'realpath', 'cd', 'pushd', 'popd', 'true'])
/**
 * Programs that leave a directory they are given as they found it: the
 * readers, those that only look or only make what is missing, and the shell's
 * own words for setting a variable (`export HARNESS_HOME=<path>`).
 */
const KEEPERS = new Set([...READERS, 'mkdir', 'du', 'tree', 'basename', 'dirname', 'export', 'declare', 'typeset', 'local', 'readonly'])
/** Programs that take away every folder they are handed, and `mv`, which takes away all but the one it moves them to. */
const REMOVERS = new Set(['rm', 'rmdir', 'unlink'])
/** The options of `mv` and `rm` whose next word is their value. */
const MOVE_OPTIONS_WITH_VALUE = new Set(['-t', '--target-directory', '-S', '--suffix'])
/** What makes `find` more than a reader. */
const FIND_ACTS = /^-(?:delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/
const SHOWN_MAX = 300
/** No path a system opens is longer than this, so a longer word is not a path and is not walked. */
const PATH_MAX = 4096
const pattern = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Text from a tool call, fit to be quoted back on one line. */
const shownText = (text) => {
  const line = text.replace(/\s+/g, ' ')
  return line.length > SHOWN_MAX ? `${line.slice(0, SHOWN_MAX - 1)}…` : line
}

/** The two protected places, each with everything that leads to it. */
function protectedPlaces() {
  const home = harnessHome()
  const file = join(home, 'config.json')
  return { home, file, homeReach: reach(home), fileReach: reach(file) }
}

/**
 * What a path leads to: `'file'` for the settings file, `'home'` for the
 * harness home itself, `null` for anything else. A relative `path` starts at
 * `dir`. Never throws.
 */
function leadsTo(path, dir, places) {
  if (path.length > PATH_MAX) return null
  // Joined as text: `..` is for `reach` to read, both ways it can be read.
  const reached = reach(isAbsolute(path) ? path : `${dir}/${path}`)
  if (samePlace(reached, places.fileReach)) return 'file'
  return samePlace(reached, places.homeReach) ? 'home' : null
}

/**
 * The finding for a file tool about to write `input`'s path. `tool` is the
 * tool's name and `cwd` where a relative path starts. Empty for a tool that
 * does not write a file and for any path that leads elsewhere. Never throws.
 */
export function ownSettingsWrite(tool, input, cwd) {
  const path = input?.[WRITES[tool]]
  if (typeof path !== 'string' || path === '') return []
  const places = protectedPlaces()
  // `~` is the shell's to read, not a file tool's. Both readings count, since which one the tool takes is not known here.
  const readings = path === '~' || path.startsWith('~/') ? [path, homedir() + path.slice(1)] : [path]
  const leads = readings.map((reading) => leadsTo(reading, cwd, places)).find(Boolean)
  if (!leads) return []

  const written = { shown: `${tool} ${shownText(path)}`, dir: cwd }
  if (leads === 'home') return found(GATE, written, `would replace ${tildify(places.home)}, the directory the settings are read from`)
  const plain = readings.some((reading) => resolve(cwd, reading) === places.file)
  return found(GATE, written, plain ? null : `leads to ${tildify(places.file)}`)
}

/**
 * What a word of a command may name once the shell has read it, as text: the
 * word itself, and what follows `=` in a word like `--target=<path>` or
 * `of=<path>`. `~` and the variables in `set` are filled in. A word still
 * made in part when the line runs is not known and gives nothing.
 */
function pathsIn(raw, set) {
  const typed = raw.replace(/["'\\]/g, '')
  const at = typed.indexOf('=')
  return (at > 0 ? [typed, typed.slice(at + 1)] : [typed]).flatMap((text) => filled(text, set)).filter((path) => path !== '')
}

const REFERENCE = /\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/
/** How many values of one variable are tried, and how many ways one word is read. */
const VALUES_TRIED = 4
const READINGS_MAX = 32
const FILL_DEPTH = 12

/**
 * The variables a path on `text`, a line with its quotes removed, may be
 * filled in from: `$HOME` and `$HARNESS_HOME` as the session has them, and
 * every variable set anywhere on the line, with each value it is given. Which
 * value holds where is not read off the text, so each is tried.
 */
function variablesOn(text) {
  const set = new Map([['HARNESS_HOME', [harnessHome()]], ['HOME', [homedir()]]])
  for (const [, name, value] of text.matchAll(/(?:^|[\s;&|(){}])([A-Za-z_]\w*)\+?=([^\s;&|<>()]*)/g)) set.set(name, [...(set.get(name) ?? []), value])
  return set
}

/** Every way `text` reads as a path once its variables are filled in from `set` and `~` is. None when part of it is still made as the line runs. */
function filled(text, set, depth = 0) {
  const reference = REFERENCE.exec(text)
  if (!reference) {
    const path = text === '~' || text.startsWith('~/') ? homedir() + text.slice(1) : text
    return /[$`]/.test(path) ? [] : [path]
  }
  const values = set.get(reference[1] ?? reference[2])
  if (!values || depth > FILL_DEPTH) return []
  const [before, after] = [text.slice(0, reference.index), text.slice(reference.index + reference[0].length)]
  return values.slice(-VALUES_TRIED).flatMap((value) => filled(before + value + after, set, depth + 1)).slice(0, READINGS_MAX)
}

/** Whether the path with reach `reached` is a folder that holds the harness home, at any depth. */
function holdsHome(reached, places) {
  for (const name of reached.names) for (const home of places.homeReach.names) if (home.startsWith(name === '/' ? '/' : `${name}/`)) return true
  return false
}

/**
 * The words of `command` that name what it would take away: every path
 * handed to `rm`, `rmdir` or `unlink`, and for `mv` every path but the one
 * things are moved to. None for any other program.
 */
function takenAway(command) {
  const isMove = command.program === 'mv'
  if (!isMove && !REMOVERS.has(command.program)) return []
  const paths = []
  let into = false // `mv -t <dir>`: the place to move to is the option's value, and every other path is moved
  let onlyPaths = false
  for (let i = 0; i < command.args.length; i += 1) {
    const { text } = command.args[i]
    if (!onlyPaths && text === '--') onlyPaths = true
    else if (!onlyPaths && text.startsWith('-') && text !== '-') {
      if (/^(?:-t|--target-directory(?:=|$))/.test(text)) into = true
      if (MOVE_OPTIONS_WITH_VALUE.has(text)) i += 1
    } else paths.push(command.args[i])
  }
  return isMove && !into ? paths.slice(0, -1) : paths
}

/** Whether `command` leaves a directory it is handed as it found it. */
function keeps(command) {
  if (command.program === 'find') return !command.args.some((arg) => FIND_ACTS.test(arg.text))
  return KEEPERS.has(command.program)
}

/**
 * The finding for a Bash line that would change the person-wide settings
 * file, or move, remove or replace the harness home. `commands` are the
 * programs the line starts, `cwd` where it starts. Never throws.
 */
export function ownSettingsGate(line, commands, cwd) {
  const places = protectedPlaces()
  const { home, file } = places
  const spellings = [file, '$HARNESS_HOME/config.json', '${HARNESS_HOME}/config.json']
  const user = homedir()
  if (file.startsWith(user + sep)) {
    const rest = file.slice(user.length)
    spellings.push(`~${rest}`, `$HOME${rest}`, `\${HOME}${rest}`)
  }
  const text = line.replace(/["']/g, '')
  const whole = { shown: shownText(line), dir: cwd }
  const set = variablesOn(text)

  // The file, as it is usually written, anywhere in the text. After `cd <harness home>` it is plain `config.json`.
  const inHome = commands.some((command) => command.dirRead && command.dir === home) && /(?:^|[\s<>=/])config\.json\b/.test(text)
  const targets = inHome ? [...spellings, 'config.json', './config.json'] : spellings
  let named = inHome || spellings.some((spelling) => text.includes(spelling))
  let redirected = targets.some((target) => new RegExp(`>[>|]?\\s*${pattern(target)}(?![\\w.-])`).test(text))

  // Where each redirection leads. Which command it belongs to is not read off the text, so it is tried from every directory the line stands in.
  const stands = [...new Set([cwd, ...commands.filter((command) => command.dirRead).map((command) => command.dir)])]
  let ontoHome = false
  let ontoUnread = false
  for (const [, target] of text.matchAll(/>[>|]?\s*([^\s;&|<>()]+)/g)) {
    const paths = pathsIn(target, set)
    if (!paths.length && /[$`]/.test(target)) ontoUnread = true
    for (const path of paths) {
      for (const dir of stands) {
        const leads = leadsTo(path, dir, places)
        if (leads === 'file') named = redirected = true
        else if (leads === 'home') ontoHome = true
      }
    }
  }

  // A folder that holds the harness home, handed to a program that would take it away.
  let above = null
  for (const command of commands) {
    for (const arg of takenAway(command)) {
      for (const path of pathsIn(arg.raw, set)) {
        if (above || path.length > PATH_MAX || (!command.dirRead && !isAbsolute(path))) continue
        if (holdsHome(reach(isAbsolute(path) ? path : `${command.dir}/${path}`), places)) above = command
      }
    }
  }

  // Where each argument of each command leads.
  let handed = null
  for (const command of commands) {
    for (const arg of command.args) {
      for (const path of pathsIn(arg.raw, set)) {
        if (!command.dirRead && !isAbsolute(path)) continue
        const leads = leadsTo(path, command.dir, places)
        if (leads === 'file') named = true
        else if (leads === 'home' && !keeps(command)) handed ??= command
      }
    }
  }

  if (named) {
    const writer = commands.find((command) => !READERS.has(command.program))
    // A line with no program the reader could name is not known to only read.
    if (redirected || writer || !commands.length || ontoUnread) {
      const why = redirected ? 'redirects onto it' : writer ? `runs \`${writer.program}\`, which can change a file it is given` : ontoUnread ? 'redirects onto a path that is made only when the line runs, which may be it' : 'runs a program that is named only when the line runs'
      return found(GATE, whole, `names ${tildify(file)} and ${why}`)
    }
  }
  const directory = `${tildify(home)}, the directory the settings are read from`
  if (handed) return found(GATE, whole, `hands ${directory}, to \`${handed.program}\`, which can move, remove or replace it`)
  if (above) return found(GATE, whole, `hands \`${above.program}\` a folder that holds ${directory}`)
  if (ontoHome) return found(GATE, whole, `redirects onto ${directory}`)
  return []
}
