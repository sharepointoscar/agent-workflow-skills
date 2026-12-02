/**
 * What the tests of every hook that reads the root-owned settings file share:
 * the hook as the tests start it, where that hook looks for the file in a
 * sandbox, a way to write it as `sudo` would leave it, and the code of a hook
 * script, for the tests that say what Claude Code starts.
 *
 * The hook as the tests start it is the function its script calls, with the
 * two things about the root-owned file that a test cannot have for real
 * handed in:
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
 * anywhere in it would be installed with it: a hook that takes this
 * account's word for who owns the file. It is written into a temporary folder
 * when a test file first asks for it and removed when that test file ends.
 */

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PLUGIN_ROOT } from './helpers/sandbox.mjs'

const inPlugin = (...parts) => JSON.stringify(pathToFileURL(join(PLUGIN_ROOT, ...parts)).href)
const standIn = (module, call) => `#!/usr/bin/env node
// Written by test/root-owned.mjs for one test file. Not part of the plugin.
import { dirname, join } from 'node:path'
import { ${call} } from ${inPlugin(...module)}
import { harnessHome } from ${inPlugin('lib', 'home.mjs')}

${call}(join(dirname(harnessHome()), 'root-owned', 'harness.json'), () => ({ uid: 0, writable: false }))
`

let made = null

/**
 * The hook `name` as the tests start it: a script that calls `call`, the
 * function `module` (its path under the plugin, in parts) exports, with the
 * root-owned file looked for in the sandbox.
 */
export function sandboxedHook(name, module, call) {
  if (made === null) {
    made = mkdtempSync(join(tmpdir(), 'harness-root-owned-hooks-'))
    const folder = made
    process.on('exit', () => rmSync(folder, { recursive: true, force: true }))
  }
  const script = join(made, `${name}-sandboxed-hook.mjs`)
  if (!existsSync(script)) writeFileSync(script, standIn(module, call))
  return script
}

/** Where a sandboxed hook looks for the root-owned file of `box`. */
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

/** The lines of code of the script at `path`, its comments and blank lines left out: what a test of what Claude Code starts compares. */
export const codeOf = (path) =>
  readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#!') && !line.startsWith('//'))
