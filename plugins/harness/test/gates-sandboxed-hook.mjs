#!/usr/bin/env node
/**
 * The gates hook as the tests start it: the function `hooks/gates.mjs` calls,
 * with the two things about the root-owned settings file that a test cannot
 * have for real handed in.
 *
 * - Where it is. The hook reads one fixed place outside the home folder,
 *   which a test may neither write nor depend on. Here it is looked for in
 *   the sandbox: `root-owned/harness.json` beside the harness home.
 * - Who owns it. A test cannot make a file root owns, so the file and its
 *   folder are said to be root's and out of this account's reach. Their modes
 *   and what kind of thing they are stay real.
 *
 * So a test softens a gate by writing that file, and a machine whose own
 * root-owned file softens a gate does not change what these tests see. The
 * hook as registered, fixed place and all, is asked in
 * `gates-wiring.test.mjs` and `gates-root-file.test.mjs`.
 */

import { dirname, join } from 'node:path'
import { gatesHook } from '../lib/gates/hook.mjs'
import { harnessHome } from '../lib/home.mjs'

gatesHook(join(dirname(harnessHome()), 'root-owned', 'harness.json'), () => ({ uid: 0, writable: false }))
