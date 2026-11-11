/**
 * The gate about the harness's own person-wide settings file.
 *
 * `<harness home>/config.json` is the one place a gate can be softened or
 * switched off, so it is the person's to change. A Bash line that names the
 * file is refused unless it only reads it: every program on the line is one
 * that cannot change a file it is given, and nothing is redirected onto it.
 *
 * The file is known by the ways its path is usually written: in full, with
 * `~`, `$HOME` or `$HARNESS_HOME`, and as `config.json` after a `cd` into the
 * harness home. The whole text of the line is searched, quotes removed, so a
 * path inside `bash -c`, `python3 -c` or a heredoc is found too.
 *
 * Not seen: the Write and Edit tools, which this hook is not registered for;
 * a path reached another way (a symlink, `..`, a pattern, a variable); and a
 * script that writes the file.
 */

import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { harnessHome, tildify } from '../home.mjs'
import { found } from './finding.mjs'

/** Programs that cannot change a file they are given. Anything else that names the file is taken to be able to. */
const READERS = new Set(['cat', 'less', 'more', 'head', 'tail', 'jq', 'grep', 'rg', 'wc', 'stat', 'ls', 'file', 'test', '[', 'echo', 'printf', 'diff', 'cmp', 'shasum', 'sha256sum', 'md5', 'md5sum', 'realpath', 'cd', 'pushd', 'popd', 'true'])
const LINE_SHOWN_MAX = 300
const pattern = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The finding for a Bash line that would change the person-wide settings
 * file. `commands` are the programs the line starts, `cwd` where it starts.
 * Never throws.
 */
export function ownSettingsGate(line, commands, cwd) {
  const home = harnessHome()
  const file = join(home, 'config.json')
  const spellings = [file, '$HARNESS_HOME/config.json', '${HARNESS_HOME}/config.json']
  const user = homedir()
  if (file.startsWith(user + sep)) {
    const rest = file.slice(user.length)
    spellings.push(`~${rest}`, `$HOME${rest}`, `\${HOME}${rest}`)
  }
  const text = line.replace(/["']/g, '')
  // After `cd <harness home>`, the file is plain `config.json`.
  const inHome = commands.some((command) => command.dirRead && command.dir === home) && /(?:^|[\s<>=/])config\.json\b/.test(text)
  if (!inHome && !spellings.some((spelling) => text.includes(spelling))) return []

  const targets = inHome ? [...spellings, 'config.json', './config.json'] : spellings
  const redirected = targets.some((target) => new RegExp(`>[>|]?\\s*${pattern(target)}(?![\\w.-])`).test(text))
  const writer = commands.find((command) => !READERS.has(command.program))
  // A line with no program the reader could name is not known to only read.
  if (!redirected && !writer && commands.length) return []

  const shown = line.length > LINE_SHOWN_MAX ? `${line.slice(0, LINE_SHOWN_MAX - 1)}…` : line
  const why = redirected ? 'redirects onto it' : writer ? `runs \`${writer.program}\`, which can change a file it is given` : 'runs a program that is named only when the line runs'
  return found('harness-settings', { shown, dir: cwd }, `names ${tildify(file)} and ${why}`)
}
