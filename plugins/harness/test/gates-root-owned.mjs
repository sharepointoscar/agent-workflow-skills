/**
 * What the gates tests share about the root-owned settings file: the hook as
 * the tests start it, where that hook looks for the file in a sandbox, a way
 * to write it as `sudo` would leave it, and what the hook as registered is
 * expected to decide on the machine the tests run on.
 *
 * The hook as the tests start it is the function `hooks/gates.mjs` calls,
 * with the root-owned file looked for in the sandbox and said to be root's,
 * as `test/root-owned.mjs` builds it for every hook that reads the file.
 */

import { join } from 'node:path'
import { GATES, MODES } from '../lib/gates/catalog.mjs'
import { ROOT_SETTINGS_FILE, readRootSettings } from '../lib/gates/root-settings.mjs'
import { PLUGIN_ROOT } from './helpers/sandbox.mjs'
import { sandboxedHook } from './root-owned.mjs'

export { rootFile, writeRootFile } from './root-owned.mjs'

/** The gates hook with the root-owned file looked for in the sandbox. */
export const SANDBOXED_GATES_HOOK = sandboxedHook('gates', ['lib', 'gates', 'hook.mjs'], 'gatesHook')
/** The gates hook as Claude Code is told to start it, which reads the one fixed place on this machine. */
export const REGISTERED_GATES_HOOK = join(PLUGIN_ROOT, 'hooks', 'gates.mjs')

const DECISION = { off: null, ask: 'ask', block: 'deny' }

/**
 * What the hook as registered decides when it finds `gate` on this machine,
 * with nothing in the other settings files: `'ask'`, `'deny'`, or `null` when
 * it says nothing. It is the mode this machine's own root-owned file sets for
 * the gate when that file counts, and the mode the gate ships with otherwise.
 *
 * A test that starts the hook as registered cannot keep it from reading that
 * file, so it expects what the file calls for. Its result is then the same on
 * a machine with no such file, which is every machine the suite was written
 * on, and on one whose owner has softened a gate. `real` is the file as read.
 */
export function registeredDecision(gate, real = readRootSettings(ROOT_SETTINGS_FILE)) {
  const set = real.counts ? real.gates[gate] : undefined
  return DECISION[MODES.includes(set) ? set : GATES[gate].mode]
}
