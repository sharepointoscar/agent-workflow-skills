/**
 * What the gates tests share about the root-owned settings file: the hook as
 * the tests start it, where that hook looks for the file in a sandbox, and a
 * way to write it as `sudo` would leave it. See `gates-sandboxed-hook.mjs`.
 */

import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PLUGIN_ROOT } from './helpers/sandbox.mjs'

/** The gates hook with the root-owned file looked for in the sandbox. */
export const SANDBOXED_GATES_HOOK = join(PLUGIN_ROOT, 'test', 'gates-sandboxed-hook.mjs')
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
