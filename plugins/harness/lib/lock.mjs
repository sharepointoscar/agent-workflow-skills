/**
 * Whether the harness is locked: whether an agent running as the person
 * could switch it off or change it without `sudo`.
 *
 * Three things have to be out of that account's reach, and are checked in
 * this order:
 *
 * 1. The code: the path Claude Code reached the plugin's folder through, the
 *    folder, everything in it, and every folder above it up to `/`. Whoever
 *    can write the folder above can put another harness in its place, and
 *    whoever can write the folder a link is in can point the link at one.
 * 2. The Node.js that runs it (`process.execPath`, where it really is), and
 *    every folder above it. A `sudo` install copies one into the plugin as
 *    `runtime/node`, which `runtime/run` starts.
 * 3. The managed setting that keeps it switched on: the drop-in
 *    `managed-settings.d/50-harness.json` in the folder Claude Code reads
 *    managed settings from, which has to set `"enabledPlugins":
 *    {"harness@harness-managed": true}`. Claude Code applies managed settings
 *    over the person's own, so a person-wide `claude plugin disable` does
 *    not switch the harness off while that file is there.
 *
 * A path is out of reach by the rules of the root-owned settings file
 * (`lib/gates/root-settings.mjs`, `writableBy`): root owns it, its group and
 * others cannot write it, and neither can this account. A link is not
 * followed and counts against the lock, since what it points at is not what
 * was checked.
 *
 * The check names the first path that fails, nearest the thing checked
 * first: for the code, a link on the path it was reached through, then the
 * thing itself, then what is in it, then the folders above it.
 * The session is told in one line (`lockLine()`); a locked harness is told
 * nothing.
 *
 * On WSL nothing is checked: Claude Code's managed settings page says "On
 * WSL, `/etc/claude-code` is user-writable as well", so root owning every
 * path there would prove nothing. WSL is known by its kernel, which names
 * itself `microsoft` in `uname -r` or `/proc/version`.
 *
 * Where the drop-in is looked for is fixed for the system. No environment
 * variable, argument or settings key moves it, because an agent can set all
 * three; the functions here take it as a parameter only so that a test can
 * point them at a sandbox.
 */

import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { release as kernelRelease } from 'node:os'
import { dirname, join } from 'node:path'
import { readRootFile, rootSettingsFile, systemOwner, writableBy } from './gates/root-settings.mjs'

/** The plugin's id in the marketplace a `sudo` install sets up. */
export const PLUGIN_ID = 'harness@harness-managed'
/** The drop-in a `sudo` install writes, in Claude Code's `managed-settings.d` folder. */
export const DROP_IN_NAME = '50-harness.json'

/** Where the drop-in is on `platform`, or `null` where no owner can be checked or no folder is named. */
export function dropInFile(platform) {
  // Beside the root-owned settings file, in the same managed settings folder.
  const beside = platform === 'win32' ? null : rootSettingsFile(platform)
  return beside ? join(dirname(beside), 'managed-settings.d', DROP_IN_NAME) : null
}

/** The drop-in on this system. This is the path the state hook reads. */
export const DROP_IN_FILE = dropInFile(process.platform)

const LINK = 'is a link, not a file or folder of its own'
const MISSING = 'is not there'
const NOT_A_FILE = 'is not a regular file'
const OFF = 'does not switch the harness on'
const UNUSABLE = 'could not be used'
const because = (error) => error?.code ?? error?.message ?? String(error)

/** What is wrong with `path` as a part of what is checked, as the end of a sentence, or `null`. */
function fault(path, look) {
  let stats
  try {
    stats = look.lstat(path)
  } catch (error) {
    return { reason: `could not be looked at (${because(error)})` }
  }
  if (stats.isSymbolicLink()) return { reason: LINK, stats }
  return { reason: writableBy(stats, path, look.ownerOf), stats }
}

/** The first of `path`'s folders, upward to `/`, that this account could change: `{ path, reason }`, or `null`. */
function aboveFault(path, look) {
  for (let folder = dirname(path); ; folder = dirname(folder)) {
    const { reason } = fault(folder, look)
    if (reason) return { path: folder, reason }
    if (dirname(folder) === folder) return null
  }
}

/** The first path in the folder `root`, depth first in name order, that this account could change, or `null`. Links are named, not followed. */
function treeFault(root, look) {
  let names
  try {
    names = readdirSync(root).sort()
  } catch (error) {
    return { path: root, reason: `could not be read (${because(error)})` }
  }
  for (const name of names) {
    const path = join(root, name)
    const { reason, stats } = fault(path, look)
    if (reason) return { path, reason }
    if (stats.isDirectory()) {
      const inside = treeFault(path, look)
      if (inside) return inside
    }
  }
  return null
}

/** Where `path` really is, or `null` with why it could not be found. */
function real(path) {
  try {
    return { path: realpathSync(path) }
  } catch (error) {
    return { path: null, reason: `could not be looked at (${because(error)})` }
  }
}

/**
 * The first link on the path `path` was reached through, nearest it first:
 * `{ path, reason }`, or `null`. With none, that path is where the folder
 * really is, and the checks of the real path cover every part of it.
 */
function reachedFault(path, look) {
  for (let at = path; ; at = dirname(at)) {
    let stats
    try {
      stats = look.lstat(at)
    } catch (error) {
      return { path: at, reason: `could not be looked at (${because(error)})` }
    }
    if (stats.isSymbolicLink()) return { path: at, reason: LINK }
    if (dirname(at) === at) return null
  }
}

/** The code: a link on the path it was reached through, then the plugin folder, then what is in it, then the folders above it. */
function codeFault(pluginRoot, look) {
  // A trailing slash would make the folder's own lstat follow a link.
  const reached = pluginRoot.length > 1 ? pluginRoot.replace(/\/+$/, '') : pluginRoot
  const link = reachedFault(reached, look)
  if (link) return { check: 'code', target: reached, ...link }
  const where = real(reached)
  if (!where.path) return { check: 'code', target: reached, path: reached, reason: where.reason }
  const root = where.path
  const own = fault(root, look)
  const found = own.reason ? { path: root, reason: own.reason } : treeFault(root, look) ?? aboveFault(root, look)
  return found && { check: 'code', target: root, ...found }
}

/** The Node.js, where it really is, then the folders above it. */
function interpreterFault(interpreter, look) {
  const where = real(interpreter)
  if (!where.path) return { check: 'interpreter', target: interpreter, path: interpreter, reason: where.reason }
  const node = where.path
  const own = fault(node, look)
  const found = own.reason ? { path: node, reason: own.reason } : aboveFault(node, look)
  return found && { check: 'interpreter', target: node, ...found }
}

/** The drop-in: the file, then its folder and the folders above it, then what it says. */
function settingFault(dropIn, look) {
  const at = (path, reason, detail) => ({ check: 'setting', target: dropIn, path, reason, ...(detail ? { detail } : {}) })
  let stats
  try {
    stats = look.lstat(dropIn)
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return at(dropIn, MISSING)
    return at(dropIn, `could not be looked at (${because(error)})`)
  }
  if (stats.isSymbolicLink()) return at(dropIn, LINK)
  if (!stats.isFile()) return at(dropIn, NOT_A_FILE)
  const own = writableBy(stats, dropIn, look.ownerOf)
  if (own) return at(dropIn, own)
  const above = aboveFault(dropIn, look)
  if (above) return at(above.path, above.reason)

  const read = readRootFile(dropIn, look.ownerOf)
  if (!read.present) return at(dropIn, MISSING)
  if (!read.counts) return at(dropIn, UNUSABLE, read.problems[0] ?? `${dropIn} was ignored.`)
  if (read.settings.enabledPlugins?.[PLUGIN_ID] !== true) return at(dropIn, OFF)
  return null
}

/** What the kernel says it is: `uname -r`, and `/proc/version` where there is one. */
function systemRelease() {
  let version = ''
  try {
    version = readFileSync('/proc/version', 'utf8')
  } catch {}
  return `${kernelRelease()}\n${version}`
}

/**
 * What keeps the harness from being locked, or `null` when it is.
 *
 * `pluginRoot` is the plugin's folder as Claude Code reached it, `interpreter` the Node.js running it,
 * `dropIn` the managed setting's path (`dropInFile()`), `platform` as
 * `process.platform` names it, `release` what the kernel says it is (the
 * system's own unless a test gives one). `ownerOf` says who owns a path and whether
 * this account can write it, and `lstat` what a path is; the hook leaves both
 * to the system. Returns `{ check, target, path, reason }`: which of the
 * three failed (`'code'`, `'interpreter'`, `'setting'`), the thing checked,
 * the path that failed and what is wrong with it; or `{ check: 'platform',
 * platform }` where nothing can be checked (`platform` is `'wsl'` on WSL).
 * Never throws.
 */
export function lockProblem({ pluginRoot, interpreter, dropIn, platform, release }, { ownerOf = systemOwner, lstat = lstatSync } = {}) {
  // Node on Windows says root owns every file, so nothing it says of owners can be used there.
  if (platform === 'win32' || typeof dropIn !== 'string' || dropIn === '') return { check: 'platform', platform }
  if (platform === 'linux' && /microsoft/i.test(release ?? systemRelease())) return { check: 'platform', platform: 'wsl' }
  const look = { ownerOf, lstat }
  try {
    return codeFault(pluginRoot, look) ?? interpreterFault(interpreter, look) ?? settingFault(dropIn, look)
  } catch (error) {
    return { check: 'code', target: pluginRoot, path: pluginRoot, reason: `could not be checked (${because(error)})` }
  }
}

const UNTIL = ' Until it is locked, an agent running as you can switch the harness off or change it; "Locking the harness" in the README gives the sudo commands that lock it.'

/** The one line a session starts with when the harness is not locked, or `null` for a locked one. */
export function lockLine(problem) {
  if (!problem) return null
  const { check, target, path, reason } = problem
  if (check === 'platform') {
    if (problem.platform === 'wsl') return "The harness cannot be locked on WSL: Claude Code's documentation says the folder it reads managed settings from there, /etc/claude-code, is user-writable, so an agent running as you can switch the harness off."
    if (problem.platform === 'win32') return 'The harness cannot check on Windows whether it is locked: it cannot tell there who owns a file, so it cannot say whether an agent running as you can switch it off.'
    return "The harness cannot check here whether it is locked: Claude Code's documentation names no managed settings folder for this system, so nothing root-owned is known to keep it switched on."
  }
  if (check === 'code') return `The harness is not locked: its code in ${target} can be changed without sudo, because ${path} ${reason}.${UNTIL}`
  if (check === 'interpreter') return `The harness is not locked: the Node.js that runs it, ${target}, can be changed without sudo, because ${path} ${reason}.${UNTIL}`
  if (reason === MISSING || reason === NOT_A_FILE) return `The harness is not locked: nothing root-owned keeps it switched on, because ${path} ${reason}.${UNTIL}`
  if (reason === OFF) return `The harness is not locked: ${target} does not set "enabledPlugins": {"${PLUGIN_ID}": true}, so nothing root-owned keeps it switched on.${UNTIL}`
  if (reason === UNUSABLE) return `The harness is not locked: the managed setting that keeps it switched on could not be used: ${problem.detail}${UNTIL}`
  return `The harness is not locked: the managed setting that keeps it switched on, ${target}, can be changed without sudo, because ${path} ${reason}.${UNTIL}`
}
