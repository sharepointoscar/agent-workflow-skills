/**
 * Where the harness keeps what it writes, and its error log.
 *
 * Everything the plugin persists lives under one directory, the harness home:
 * `~/.claude/harness` unless `HARNESS_HOME` names another. Tests and probes set
 * `HARNESS_HOME` so the real home is never touched.
 */

import { appendFileSync, mkdirSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { repoFolders } from './task.mjs'

/** The harness home: `HARNESS_HOME` when set, otherwise `~/.claude/harness`. */
export function harnessHome(env = process.env) {
  const override = env.HARNESS_HOME?.trim()
  return override ? resolve(override) : join(homedir(), '.claude', 'harness')
}

/** A path with the home directory written as `~`, so a record names no user. */
export function tildify(path) {
  const home = homedir()
  if (path === home) return '~'
  return path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path
}

/** What is in `dir`, or nothing when it is not a folder that can be read. */
function entriesOf(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

/** The folders in `dir`, by name: all of them, or those called `folder` in any letter case. */
function foldersIn(dir, folder = null) {
  const wanted = folder?.toLowerCase()
  return entriesOf(dir)
    .filter((entry) => entry.isDirectory() && (wanted === undefined || entry.name.toLowerCase() === wanted))
    .map((entry) => entry.name)
    .sort()
}

/** The name a folder was made from, or `null` when it is not one the harness made. */
function nameOf(folder) {
  try {
    return decodeURIComponent(folder)
  } catch {
    return null
  }
}

/**
 * The folders under `<home>/<kind>/` that hold the repository `remote`
 * (`owner/name`, in any letter case). `kind` is `receipts` or `state`: both
 * are filed the same way, so both are looked through the same way.
 *
 * A repository can be held in more than one folder: one for each host it is
 * filed under, `<host>/<owner>/<name>`, and one more, `<owner>/<name>`, for
 * work filed without a host. Each is `{ host, name, remote, dir }`: the host
 * (`null` for the folder without one), the repository's name as it is filed
 * there, its owner and name as that folder spells them, and the folder. The
 * folder without a host comes first, then the hosts by name.
 *
 * A folder holds a repository when a file of a task is in it. An empty
 * folder, or one whose name the harness did not make, holds nothing.
 */
export function foldersHolding(home, kind, remote) {
  const parts = String(remote ?? '').split('/')
  if (parts.length !== 2 || parts.some((part) => !part)) return []
  const [owner, repo] = repoFolders(parts.join('/'))
  const base = join(home, kind)

  const found = []
  const add = (folders) => {
    const dir = join(base, ...folders)
    if (!entriesOf(dir).some((entry) => entry.isFile() && entry.name.endsWith('.json'))) return
    const names = folders.map(nameOf)
    // Only a folder the name leads back to: a file filed under the name must land in it.
    if (names.includes(null) || repoFolders(names.join('/')).join('/') !== folders.join('/')) return
    found.push({ host: names.length === 3 ? names[0] : null, name: names.join('/'), remote: names.slice(-2).join('/'), dir })
  }
  for (const o of foldersIn(base, owner)) for (const r of foldersIn(join(base, o), repo)) add([o, r])
  for (const h of foldersIn(base)) for (const o of foldersIn(join(base, h), owner)) for (const r of foldersIn(join(base, h, o), repo)) add([h, o, r])
  return found
}

/**
 * Append one line to `<harness home>/logs/errors.log`. Never throws: a hook
 * that fails while reporting a failure has nowhere left to report it. The log
 * holds stack traces, so it is created for its owner alone.
 */
export function logError(hook, error, context = {}) {
  try {
    const dir = join(harnessHome(), 'logs')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const entry = { time: new Date().toISOString(), hook, error: String(error?.message ?? error), ...context, stack: error?.stack ?? null }
    appendFileSync(join(dir, 'errors.log'), `${JSON.stringify(entry)}\n`, { mode: 0o600 })
  } catch {
    // Deliberately empty, for the reason above.
  }
}
