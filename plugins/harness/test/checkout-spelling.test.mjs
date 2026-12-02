/**
 * #20 · [Task] A checkout keeps the task it was filed under, whatever its
 * branch is renamed to: a person can trust that a task's limits and records
 * follow the work, not its label.
 *
 * A write aimed at the folder where the harness keeps which task each
 * checkout is filed under is answered by that folder's refusal. The checks
 * are kept in a folder whose name starts the same way (`check`, then
 * `checkouts`), and a line is about a folder only when it names that folder,
 * not one whose name only starts with it (QA ruling 4).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { commandInto } from '../lib/check-hold.mjs'
import { checkoutFile } from './helpers/checkout.mjs'
import { runCheckHook, transcriptOf } from './helpers/check.mjs'
import { atTheLimit, beforeBash } from './helpers/rounds.mjs'
import { preToolUsePayload } from './helpers/state-server.mjs'

/** What the check hook answers before the shell line `command` of the builder. */
function checkHookBefore(box, cwd, builder, command) {
  return runCheckHook(box, preToolUsePayload({ cwd, tool: 'Bash', args: { command }, toolUseId: `toolu_spelling_${Math.random().toString(16).slice(2)}`, sessionId: builder.sessionId, transcriptPath: transcriptOf(box, builder.sessionId) }))
}

test('a person reads why a write to the record of a checkout is refused, not a hold about the checks: the check hook leaves it to the rounds hook, which refuses it, and a write to the checks is still held', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  const file = checkoutFile(box, repo)

  for (const line of ['rm -rf "$HARNESS_HOME/checkouts"', 'rm -rf ${HARNESS_HOME}/checkouts', `echo '{}' > $HARNESS_HOME/checkouts/${file.split('/').pop()}`]) {
    assert.equal(checkHookBefore(box, repo, builder, line).answer, null, `the check hook does not take a line into the checkouts for one into the checks: ${line}`)
    const answer = beforeBash(box, builder, line)
    assert.ok(answer.denied, `the rounds hook refuses it: ${line}`)
    assert.match(answer.denied, /which task each checkout is filed under/)
  }
  for (const line of ['rm -rf "$HARNESS_HOME/check"', 'rm -rf $HARNESS_HOME/check/shop', 'rm -rf $HARNESS_HOME/check*']) {
    assert.match(checkHookBefore(box, repo, builder, line).held ?? '', /only a person can change/i, `a line into the checks is still held: ${line}`)
  }
})

test('a person can rely on a folder being matched only by its own name: the checks folder is not taken for the checkouts folder or any other folder whose name starts with it, in any letter case, and is still found when the name ends a path or a glob follows it', (t) => {
  const { box, repo } = atTheLimit(t)
  // The folders are the sandbox's, as they are for the hooks: nothing here is read from the real harness home.
  const was = process.env.HARNESS_HOME
  process.env.HARNESS_HOME = box.harnessHome
  t.after(() => (was === undefined ? delete process.env.HARNESS_HOME : (process.env.HARNESS_HOME = was)))
  for (const line of ['rm -rf "$HARNESS_HOME/checkouts"', 'rm -rf $HARNESS_HOME/CHECKOUTS/x.json', 'rm -rf ${HARNESS_HOME}/check.old', 'rm -rf $HARNESS_HOME/check-old', `rm -rf ${join(box.harnessHome, 'checkouts')}`]) {
    assert.equal(commandInto(line, repo, 'check'), false, `not into the checks: ${line}`)
  }
  for (const line of ['rm -rf "$HARNESS_HOME/check"', 'rm -rf $HARNESS_HOME/check/', 'rm -rf $HARNESS_HOME/CHECK/shop', 'rm -rf $HARNESS_HOME/check*', 'rm -rf "${HARNESS_HOME}/check";true', `rm -rf ${join(box.harnessHome, 'check')}`]) {
    assert.equal(commandInto(line, repo, 'check'), true, `into the checks: ${line}`)
  }
  assert.equal(commandInto('rm -rf "$HARNESS_HOME/checkouts"', repo, 'checkouts'), true, 'and the checkouts folder is still found by its own name')
})
