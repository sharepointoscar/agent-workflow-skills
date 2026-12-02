/**
 * #19 · [Task] A task goes to a person after a fixed number of build and QA
 * rounds: a person is handed a task the builder and QA cannot get to pass
 * after a fixed number of rounds, instead of the two going back and forth
 * without end.
 *
 * How to test, steps 2 and 5, where a person reads them: the receipt of #7 ·
 * [Task] Every finished task leaves a receipt of how it was produced (a
 * person reads how a task's result came about) stores the rounds when a turn
 * ends, and its summary says them in one line. A released round shows there,
 * and a task that passed QA first time shows that it used none.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { stopPayload } from './helpers/sandbox.mjs'
import { transcriptOf } from './helpers/check.mjs'
import { REPO, TASK, atTheLimit, built, edit, qaPasses, roundsFile } from './helpers/rounds.mjs'
import { renderSummary } from '../lib/summary.mjs'

const PATIENT = { HARNESS_GIT_TIMEOUT_MS: '60000' }

/** End the turn of the agent of `work` the way Claude Code does, and return the receipt the receipt hook wrote for the task. */
function receiptAfterStop(box, work) {
  const run = box.hook(stopPayload({ sessionId: work.sessionId, transcriptPath: transcriptOf(box, work.sessionId), cwd: work.repo }), PATIENT)
  assert.equal(run.status, 0, run.stderr)
  const file = `receipts/${REPO}/${TASK}.json`
  assert.ok(box.receiptFiles().includes(file), `the receipt of the task was written: ${box.receiptFiles().join(', ')}`)
  return box.readReceipt(file)
}

/** The summary a person reads with the receipt command. */
function summaryOf(box, repo) {
  const shown = box.command(repo, ['--offline'], PATIENT)
  assert.equal(shown.status, 0, shown.stderr)
  return shown.stdout
}

const receiptErrors = (box) => {
  const file = join(box.harnessHome, 'logs', 'errors.log')
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.hook === 'receipt') : []
}

test('a person reads on the receipt that they released a round: the receipt stores the rounds used, the limit and the release, and its summary says them in one line', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  const third = edit(box, builder, 'src/total.mjs', { person: 'approves' })
  assert.ok(third.held, 'the third repair is held for a person, who approves it')
  builder.commit()

  const receipt = receiptAfterStop(box, builder)
  assert.equal(receipt.rounds?.schema, 'harness-rounds-result/1', 'the receipt stores the rounds')
  assert.deepEqual([receipt.rounds.used, receipt.rounds.limit, receipt.rounds.held], [3, 2, false])
  assert.deepEqual(receipt.rounds.releases.map((release) => [release.round, release.tool_use_id]), [[3, third.toolUseId]], 'the release names the round and the call the person approved')

  const summary = summaryOf(box, repo)
  assert.match(summary, /^- Rounds: 3 of 2 used, released 1$/m, summary)
  assert.deepEqual(receiptErrors(box), [])
})

test('a person reads on the receipt that a task passed QA first time: 0 of 2 rounds used, nothing released, and an older receipt with no rounds says nothing of them', (t) => {
  const { box, repo, builder, qa } = built(t)
  qaPasses(qa)

  const receipt = receiptAfterStop(box, builder)
  assert.deepEqual({ used: receipt.rounds?.used, limit: receipt.rounds?.limit, releases: receipt.rounds?.releases, held: receipt.rounds?.held }, { used: 0, limit: 2, releases: [], held: false })

  const summary = summaryOf(box, repo)
  assert.match(summary, /^- Rounds: 0 of 2 used$/m, summary)

  const { rounds, ...older } = receipt
  assert.doesNotMatch(renderSummary(older), /^- Rounds:/m, 'a receipt written before the rounds were kept says nothing of them')
  assert.doesNotMatch(renderSummary({ ...receipt, rounds: null }), /^- Rounds:/m, 'nor does one whose stop could not work them out')
  assert.deepEqual(receiptErrors(box), [])
})

test('a person still gets a receipt when the rounds file is damaged: the turn ends, the receipt keeps what it had of the rounds, and the error log says why', (t) => {
  const { box, repo, builder, qa } = built(t)
  qaPasses(qa)
  const first = receiptAfterStop(box, builder)
  assert.equal(first.rounds?.used, 0)

  mkdirSync(dirname(roundsFile(box)), { recursive: true })
  writeFileSync(roundsFile(box), 'not json\n')
  const again = receiptAfterStop(box, builder)
  assert.deepEqual(again.rounds, first.rounds, 'what the receipt had of the rounds is kept')
  const logged = receiptErrors(box)
  assert.equal(logged.length, 1, JSON.stringify(logged))
  assert.match(logged[0].note, /repair rounds/)
  assert.match(summaryOf(box, repo), /^- Rounds: 0 of 2 used$/m)
})
