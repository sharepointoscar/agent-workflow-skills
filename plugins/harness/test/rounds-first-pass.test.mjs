/**
 * #19 · [Task] A task goes to a person after a fixed number of build and QA
 * rounds: a person is handed a task the builder and QA cannot get to pass
 * after a fixed number of rounds, instead of the two going back and forth
 * without end.
 *
 * How to test, step 5: a task that passes QA in the first round. The receipt
 * shows zero repair rounds, and nothing is held.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { TASK, built, edit, qaPasses, roundsErrors, roundsFile, stop } from './helpers/rounds.mjs'
import { repoContext } from '../lib/git.mjs'
import { roundsResult } from '../lib/rounds.mjs'

test('a person reads that a task passed QA first time: when QA passes every check in the first round, no repair round was used, nothing is held, and nothing is kept for it', (t) => {
  const { box, repo, builder, qa } = built(t)
  qaPasses(qa)

  const ctx = repoContext(repo)
  const result = roundsResult({ ctx, task: { key: TASK, issue: 19, branch: ctx.branch }, home: box.harnessHome })
  assert.deepEqual({ used: result.used, limit: result.limit, releases: result.releases, held: result.held }, { used: 0, limit: 2, releases: [], held: false }, 'what the receipt stores shows zero repair rounds')
  assert.equal(result.schema, 'harness-rounds-result/1')

  assert.equal(stop(box, builder).sentBack, null)
  assert.equal(edit(box, builder, 'README.md').held, null, 'a later change is no repair: QA failed nothing')
  assert.equal(existsSync(roundsFile(box)), false, 'a task with no failed round leaves no rounds file')
  assert.deepEqual(roundsErrors(box), [])
})
