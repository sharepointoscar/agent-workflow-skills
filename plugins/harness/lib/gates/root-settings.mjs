/**
 * The one settings file an agent cannot write.
 *
 * Every other file the harness reads belongs to the account the agent runs
 * as, so a hook that reads command lines can never close every way of
 * rewriting it. What can soften a gate or a mechanical rule, raise the retry
 * limit, its backstop or the repair-round limit, and what pins a repository's
 * production remote and branch, is therefore read from a file that account
 * has no way to change: `harness.json` in the folder Claude Code keeps its
 * managed settings in, owned by root.
 *
 * The folder is the one Claude Code's documentation gives for
 * `managed-settings.json` (https://code.claude.com/docs/en/managed-settings,
 * "Place the file on each machine"):
 *
 *   macOS            /Library/Application Support/ClaudeCode/
 *   Linux and WSL    /etc/claude-code/
 *
 * Windows has a folder too, `C:\Program Files\ClaudeCode\`, and no owner or
 * mode the hook can check, so no file is read there. A system the
 * documentation does not name has no folder, and none is guessed.
 *
 * The place is fixed. No environment variable, argument or settings key
 * moves it, because an agent can set all three: each hook hands
 * `ROOT_SETTINGS_FILE` to what reads it, and the functions here take the path
 * as a parameter only so that a test can point them at a sandbox.
 *
 * The file counts when the account the session runs as could not have
 * written it, and only then:
 *
 * - it is a regular file and its folder is a folder, neither of them a link;
 * - root (uid 0) owns both;
 * - neither can be written by its group or by others;
 * - neither can be written by the account the session runs as, which the
 *   first three do not settle for a session that runs as root, or for a file
 *   an access list opens up.
 *
 * A file that fails any of these is ignored whole and named, and so is one
 * that cannot be read or does not hold a JSON object. Being there and not
 * counting is told apart from not being there (`present`), because what such
 * a file meant to say is then not known: see the production gate.
 */

import { accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Where Claude Code keeps managed settings, by `process.platform`. */
const MANAGED_SETTINGS_FOLDER = new Map([
  ['darwin', '/Library/Application Support/ClaudeCode'],
  ['linux', '/etc/claude-code'],
])
const FILE_NAME = 'harness.json'

/** The root-owned settings file on `platform`, or `null` where there is none. */
export function rootSettingsFile(platform) {
  const folder = MANAGED_SETTINGS_FOLDER.get(platform)
  return folder ? `${folder}/${FILE_NAME}` : null
}

/** The root-owned settings file on this system, or `null`. This is the path the hooks read. */
export const ROOT_SETTINGS_FILE = rootSettingsFile(process.platform)

/** How `softenedIn()` says each thing the root-owned file alone can soften: where it is, that it cannot be, and what a file could do to it. */
const SOFTENED = {
  gate: { is: 'A gate is softened', cannot: 'No gate can be softened', could: 'soften one' },
  rule: { is: 'A rule is softened or switched off', cannot: 'No rule can be softened or switched off', could: 'soften one' },
  retry: { is: 'The retry limit and its backstop are raised or switched off', cannot: 'The retry limit and its backstop cannot be raised or switched off', could: 'raise them' },
  rounds: { is: 'The round limit is raised', cannot: 'The round limit cannot be raised', could: 'raise it' },
}

/**
 * Where `what` is softened, as a sentence for a message that has just said a
 * softer value somewhere else was ignored. `what` is `'gate'`, `'rule'`,
 * `'retry'` (the retry limit and its backstop) or `'rounds'` (the repair-round
 * limit). `file` is the root-owned file the hook reads, or `null` when it
 * reads none.
 */
export function softenedIn(file, platform = process.platform, what = 'gate') {
  if (!Object.hasOwn(SOFTENED, what)) throw new TypeError(`softenedIn() has no wording for ${JSON.stringify(what)}`)
  const { is, cannot, could } = SOFTENED[what]
  if (typeof file === 'string' && file !== '') return `${is} only in ${file}, which root owns and \`sudo\` writes.`
  if (platform === 'win32') return `${cannot} on Windows: the harness cannot check there who owns a file, so it reads no file that could ${could}.`
  return `${cannot} here: the harness reads no root-owned settings file on this system.`
}

/** The mode bits that let a file's group, or anyone else, write it. */
const WRITABLE_BY_OTHERS = 0o022
/** A settings file is a few lines. Anything past this is not read. */
const SIZE_MAX = 1024 * 1024
const RULE = 'A file that softens a gate or a rule, raises a limit, or pins a repository has to be owned by root, in a folder owned by root, and writable by root alone.'
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const because = (error) => error?.code ?? error?.message ?? String(error)

/** Whether the account this process runs as can write `path`, by whatever right: its owner, its group, an access list, or being root. */
function canWrite(path) {
  try {
    accessSync(path, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Who owns what `stats` describe, at `path`, and whether this account can
 * write it: `{ uid, writable }`, as the system says. This is the one part of
 * the check a test replaces, since a test cannot make a file root owns.
 */
export const systemOwner = (stats, path) => ({ uid: stats.uid, writable: canWrite(path) })

/** What is wrong with who can write `path`, as the end of a sentence, or `null` when only root can. The lock check (`lib/lock.mjs`) applies the same rules. */
export function writableBy(stats, path, ownerOf) {
  const { uid, writable } = ownerOf(stats, path)
  if (uid !== 0) return `is owned by uid ${uid}, not by root`
  if (stats.mode & WRITABLE_BY_OTHERS) return `can be written by its group or by others (mode ${(stats.mode & 0o777).toString(8)})`
  if (writable !== false) return 'can be written by the account this session runs as'
  return null
}

/**
 * The root-owned settings file at `file`, checked and read whole.
 *
 * Returns `{ file, present, counts, settings, problems }`. `counts` is true
 * when the file passed every check above and holds a JSON object; `settings`
 * is then that object, and `{}` in every other case. `present` is true when
 * something is at the path, or may be. `problems` is one sentence when the
 * file is there and was ignored, for the hook to pass on. What each part of
 * the object says is for its own reader to check: the gates read `gates`
 * (`readRootSettings()`), the mechanical rules `rules`, the retry limit
 * `retry` and the repair rounds `rounds`.
 *
 * `file` is `null` on a system that has no such file. `ownerOf` says who owns
 * a path and whether this account can write it; the hook leaves it to the
 * system. Never throws.
 */
export function readRootFile(file, ownerOf = systemOwner) {
  if (typeof file !== 'string' || file === '') return { file: null, present: false, counts: false, settings: {}, problems: [] }
  const ignored = (why) => ({ file, present: true, counts: false, settings: {}, problems: [why] })
  const folder = dirname(file)

  let seen
  let around
  try {
    seen = lstatSync(file)
    around = lstatSync(folder)
  } catch (error) {
    // Nothing at the path, or no folder for it to be in: most people never make this file.
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return { file, present: false, counts: false, settings: {}, problems: [] }
    return ignored(`${file} could not be looked at (${because(error)}), so it was ignored.`)
  }

  try {
    if (around.isSymbolicLink()) return ignored(`${file} was ignored: its folder ${folder} is a link, not a folder of its own. ${RULE}`)
    if (!around.isDirectory()) return ignored(`${file} was ignored: its folder ${folder} is not a folder. ${RULE}`)
    const folderFault = writableBy(around, folder, ownerOf)
    if (folderFault) return ignored(`${file} was ignored: its folder ${folder} ${folderFault}. ${RULE}`)

    if (seen.isSymbolicLink()) return ignored(`${file} is a link, not a file of its own, so it was ignored. ${RULE}`)
    if (!seen.isFile()) return ignored(`${file} is not a regular file, so it was ignored. ${RULE}`)
    const fileFault = writableBy(seen, file, ownerOf)
    if (fileFault) return ignored(`${file} ${fileFault}, so it was ignored. ${RULE}`)
  } catch (error) {
    return ignored(`Who owns ${file} could not be checked (${because(error)}), so it was ignored.`)
  }

  // Read from the very file that was checked: a link put in its place meanwhile is not followed, and another file is not read.
  let text
  let fd
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const opened = fstatSync(fd)
    if (opened.dev !== seen.dev || opened.ino !== seen.ino) return ignored(`${file} was replaced while it was being read, so it was ignored.`)
    if (opened.size > SIZE_MAX) return ignored(`${file} is larger than ${SIZE_MAX} bytes, which no settings file is, so it was ignored.`)
    text = readFileSync(fd, 'utf8')
  } catch (error) {
    return ignored(`${file} could not be read (${because(error)}), so it was ignored.`)
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // Nothing to do about a file that will not close.
      }
    }
  }

  let value
  try {
    value = JSON.parse(text)
  } catch (error) {
    return ignored(`${file} is not valid JSON (${error.message}), so it was ignored.`)
  }
  if (!isPlainObject(value)) return ignored(`${file} does not hold a JSON object, so it was ignored.`)
  return { file, present: true, counts: true, settings: value, problems: [] }
}

/**
 * What the root-owned file at `file` says of the gates: `{ file, present,
 * counts, gates, problems }`, as `readRootFile()` reads it, with `gates` its
 * `gates` object. A `gates` that is not an object leaves the file out of the
 * gates whole, so nothing it says of them, pins included, is used.
 */
export function readRootSettings(file, ownerOf = systemOwner) {
  const { settings, ...read } = readRootFile(file, ownerOf)
  if (!read.counts) return { ...read, gates: {} }
  if (settings.gates !== undefined && !isPlainObject(settings.gates)) return { ...read, counts: false, gates: {}, problems: [`\`gates\` in ${file} is not an object, so it was ignored.`] }
  return { ...read, gates: settings.gates ?? {} }
}
