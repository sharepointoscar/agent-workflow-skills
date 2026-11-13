/**
 * The record of which task a checkout is filed under, for the tests of
 * #20 · [Task] A checkout keeps the task it was filed under, whatever its
 * branch is renamed to: a person can trust that a task's limits and records
 * follow the work, not its label.
 *
 * The harness keeps one record per checkout in `<harness home>/checkouts/`,
 * named for the top of its work tree as the file system names it
 * (`realpathSync.native`, as `lib/checkout.mjs` names it). The tests find a
 * checkout's record by what it says its checkout is, so they do not depend
 * on how the file is named, except where a test must name the file.
 */

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileSafe } from '../../lib/task.mjs'

/** The folder the records are kept in. */
export const checkoutsFolder = (box) => join(box.harnessHome, 'checkouts')

/** The file the record of the checkout `root` is kept in, whether or not it is there. */
export const checkoutFile = (box, root) => join(checkoutsFolder(box), `${fileSafe(realpathSync.native(root))}.json`)

/** Every record the harness keeps, parsed. */
export function checkoutRecords(box) {
  const folder = checkoutsFolder(box)
  if (!existsSync(folder)) return []
  return readdirSync(folder)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(join(folder, name), 'utf8')))
}

/** The record of the checkout `root`, or `null` when it has none. */
export function checkoutRecord(box, root) {
  const real = realpathSync.native(root)
  return checkoutRecords(box).find((record) => record.root === real) ?? null
}
