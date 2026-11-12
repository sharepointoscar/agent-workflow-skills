/**
 * What the gates tests share about the root-owned settings file: the hook as
 * the tests start it, where that hook looks for the file in a sandbox, and a
 * way to write it as `sudo` would leave it.
 *
 * The hook as the tests start it is the function `hooks/gates.mjs` calls,
 * with the two things about the root-owned file that a test cannot have for
 * real handed in:
 *
 * - Where it is. The hook reads one fixed place outside the home folder,
 *   which a test may neither write nor depend on. Here it is looked for in
 *   the sandbox: `root-owned/harness.json` beside the harness home.
 * - Who owns it. A test cannot make a file root owns, so the file and its
 *   folder are said to be root's and out of this account's reach. Their modes
 *   and what kind of thing they are stay real.
 *
 * That stand-in is not a file of the plugin. A plugin is installed as its
 * whole folder, `test/` and `test/helpers/` included, so a script kept
 * anywhere in it would be installed with it: a gates hook that takes this
 * account's word for who owns the file. It is written into a temporary folder
 * when a test file starts and removed when that test file ends.
 */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PLUGIN_ROOT } from './helpers/sandbox.mjs'

const inPlugin = (...parts) => JSON.stringify(pathToFileURL(join(PLUGIN_ROOT, ...parts)).href)
const STAND_IN = `#!/usr/bin/env node
// Written by test/gates-root-owned.mjs for one test file. Not part of the plugin.
import { dirname, join } from 'node:path'
import { gatesHook } from ${inPlugin('lib', 'gates', 'hook.mjs')}
import { harnessHome } from ${inPlugin('lib', 'home.mjs')}

gatesHook(join(dirname(harnessHome()), 'root-owned', 'harness.json'), () => ({ uid: 0, writable: false }))
`
const made = mkdtempSync(join(tmpdir(), 'harness-gates-hook-'))
process.on('exit', () => rmSync(made, { recursive: true, force: true }))

/** The gates hook with the root-owned file looked for in the sandbox. */
export const SANDBOXED_GATES_HOOK = join(made, 'gates-sandboxed-hook.mjs')
writeFileSync(SANDBOXED_GATES_HOOK, STAND_IN)
/** The gates hook as Claude Code is told to start it, which reads the one fixed place on this machine. */
export const REGISTERED_GATES_HOOK = join(PLUGIN_ROOT, 'hooks', 'gates.mjs')

/** Where the sandboxed hook looks for the root-owned file of `box`. */
export const rootFile = (box) => join(dirname(box.harnessHome), 'root-owned', 'harness.json')

/** Write the root-owned file of `box` as `sudo` would leave it: the folder `755`, the file `644`. */
export function writeRootFile(box, value) {
  const file = rootFile(box)
  mkdirSync(dirname(file), { recursive: true })
  chmodSync(dirname(file), 0o755)
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2))
  chmodSync(file, 0o644)
  return file
}
