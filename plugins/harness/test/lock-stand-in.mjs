/**
 * The state hook as the tests start it, with the lock check
 * (`lib/lock.mjs`) handed what a test cannot have for real.
 *
 * A session that starts is told when the harness is not locked: when its
 * code, the Node.js that runs it or the managed setting that keeps it on can
 * be changed without `sudo`. A checkout run by the tests is none of those,
 * so the real hook would say so to every test. The hook as the tests start
 * it is `stateHook()`, the function `hooks/state.mjs` calls, with three
 * things handed in:
 *
 * - Where the managed setting is. The hook reads one fixed place outside the
 *   home folder, which a test may neither write nor depend on.
 * - Who owns what. A test cannot make a file root owns, so every path is said
 *   to be root's and out of this account's reach, except the ones a test
 *   names, which are reported as the system has them.
 * - The modes of what the test did not make. They are read without the bits
 *   that let a group or others write, so the system's own folders (the temp
 *   folder can be writable by everyone) neither fail the check nor are
 *   depended on. What a test made keeps its real mode.
 * - What the kernel is. It is said to be no WSL kernel, so the tests read the
 *   same on WSL as anywhere; `test/lock.test.mjs` holds what WSL is told.
 *
 * `lockedHook()` is the hook of a locked harness: the managed setting is a
 * valid file kept beside the script, and every test that is not about the
 * lock starts this one, so it is told nothing about it. `unlockedHook()`
 * looks for the setting in the sandbox, `root-owned/managed-settings.d/`
 * beside the harness home, with the sandbox's modes real, and reports the
 * paths a test names as this account's.
 *
 * As in `test/root-owned.mjs`, the scripts are not files of the plugin: a
 * plugin is installed as its whole folder, `test/` included, so a script kept
 * in it would be installed with it. They are written into a temporary folder
 * when a test file first asks for one and removed when that test file ends.
 */

import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PLUGIN_ROOT } from './helpers/sandbox.mjs'

const inPlugin = (...parts) => JSON.stringify(pathToFileURL(join(PLUGIN_ROOT, ...parts)).href)

/** The drop-in a `sudo` install writes, in the shape `lib/lock.mjs` asks for. */
export const LOCKED_SETTING = { enabledPlugins: { 'harness@harness-managed': true } }

let made = null

/**
 * The temporary folder the scripts of this test file are written to, where it
 * really is: on macOS the temp folder is under `/var`, a link, which the lock
 * check names.
 */
function folder() {
  if (made === null) {
    made = mkdtempSync(join(realpathSync(tmpdir()), 'harness-lock-hooks-'))
    const kept = made
    process.on('exit', () => rmSync(kept, { recursive: true, force: true }))
  }
  return made
}

/** Write `script` once under `name` in this test file's folder and return its path. */
function written(name, script) {
  const path = join(folder(), name)
  if (!existsSync(path)) writeFileSync(path, script)
  return path
}

/** The state hook of a locked harness. */
export function lockedHook() {
  const setting = join(folder(), 'managed-settings.d', '50-harness.json')
  if (!existsSync(setting)) {
    mkdirSync(dirname(setting), { recursive: true })
    chmodSync(dirname(setting), 0o755)
    writeFileSync(setting, JSON.stringify(LOCKED_SETTING))
    chmodSync(setting, 0o644)
  }
  return written(
    'state-locked-hook.mjs',
    `#!/usr/bin/env node
// Written by test/lock-stand-in.mjs for one test file. Not part of the plugin.
import { lstatSync } from 'node:fs'
import { stateHook } from ${inPlugin('lib', 'state-hook.mjs')}

const unwritable = (path) => {
  const stats = lstatSync(path)
  return Object.create(stats, { mode: { value: stats.mode & ~0o022 } })
}
stateHook(${JSON.stringify(setting)}, { ownerOf: () => ({ uid: 0, writable: false }), lstat: unwritable, release: '' })
`,
  )
}

/** Where `unlockedHook()` looks for the managed setting of `box`. */
export const settingOf = (box) => join(dirname(box.harnessHome), 'root-owned', 'managed-settings.d', '50-harness.json')

/** Write the managed setting of `box` as `sudo` would leave it: the folder `755`, the file `644`. */
export function writeSetting(box, value = LOCKED_SETTING) {
  const file = settingOf(box)
  mkdirSync(dirname(file), { recursive: true })
  for (const made of [dirname(dirname(file)), dirname(file)]) chmodSync(made, 0o755)
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  chmodSync(file, 0o644)
  return file
}

/**
 * The state hook with the managed setting looked for in the sandbox, and
 * `notRoot`, absolute paths, reported as the system has them: owned by
 * whoever owns them and writable by this account. `startedAs`, when given, is
 * the path the hook's script is said to have been started from, as Claude
 * Code hands it to Node.js; otherwise the hook is started from this file's
 * own script.
 */
export function unlockedHook(name, notRoot = [], startedAs = null) {
  return written(
    `state-${name}-hook.mjs`,
    `#!/usr/bin/env node
// Written by test/lock-stand-in.mjs for one test file. Not part of the plugin.
import { lstatSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { stateHook } from ${inPlugin('lib', 'state-hook.mjs')}
import { harnessHome } from ${inPlugin('lib', 'home.mjs')}

const box = dirname(harnessHome())
const notRoot = new Set(${JSON.stringify(notRoot)})
const ownerOf = (stats, path) => (notRoot.has(path) ? { uid: stats.uid, writable: true } : { uid: 0, writable: false })
const asMade = (path) => {
  const stats = lstatSync(path)
  if (path === box || path.startsWith(box + '/')) return stats
  return Object.create(stats, { mode: { value: stats.mode & ~0o022 } })
}
stateHook(join(box, 'root-owned', 'managed-settings.d', '50-harness.json'), { ownerOf, lstat: asMade, release: ''${startedAs ? `, startedAs: ${JSON.stringify(startedAs)}` : ''} })
`,
  )
}
