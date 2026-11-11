/**
 * Where the harness keeps what it writes, and its error log.
 *
 * Everything the plugin persists lives under one directory, the harness home:
 * `~/.claude/harness` unless `HARNESS_HOME` names another. Tests and probes set
 * `HARNESS_HOME` so the real home is never touched.
 */

import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'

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
