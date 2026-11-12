/**
 * #19 · [Task] A task goes to a person after a fixed number of build and QA
 * rounds: a person is handed a task the builder and QA cannot get to pass
 * after a fixed number of rounds, instead of the two going back and forth
 * without end.
 *
 * How to test, step 2: a person releases the held repair. One more round is
 * allowed, and the receipt shows the release. Only a person's approval of
 * the held call itself, once, at the prompt, releases a round: what the
 * transcript records of the call is what counts.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DECIDED } from './helpers/check.mjs'
import { FAILURES, TASK, atTheLimit, edit, qaFails, readRounds, roundsErrors, stop } from './helpers/rounds.mjs'
import { repoContext } from '../lib/git.mjs'
import { mergeReceipt } from '../lib/receipt.mjs'
import { roundsResult } from '../lib/rounds.mjs'

const resultOf = (box, repo) => {
  const ctx = repoContext(repo)
  return roundsResult({ ctx, task: { key: TASK, issue: 19, branch: ctx.branch }, home: box.harnessHome })
}

test('a person who releases the held repair gives the task one more round: the repair goes ahead, the rest of that round is not held again, the release is kept with the call they approved, and the repair after the next QA failure is held again', (t) => {
  const { box, repo, builder, qa } = atTheLimit(t)

  const third = edit(box, builder, 'src/total.mjs', { person: 'approves' })
  assert.ok(third.held, 'the third repair is held for a person')
  assert.equal(third.ran, true, 'a person approved it, so it was made')

  const rest = edit(box, builder, 'test/total.test.mjs')
  assert.equal(rest.held, null, 'the released round goes on without asking again')
  assert.equal(stop(box, builder).sentBack, null, 'a released round does not refuse the turn')
  builder.commit()

  const record = readRounds(box)
  assert.deepEqual(record.releases.map((release) => [release.round, release.tool_use_id]), [[3, third.toolUseId]], 'the release names the round and the call the person approved')
  const result = resultOf(box, repo)
  assert.equal(result.used, 3)
  assert.equal(result.limit, 2)
  assert.deepEqual(result.releases.map((release) => [release.round, release.tool_use_id]), [[3, third.toolUseId]], 'what the receipt stores shows the release')
  assert.equal(result.held, false)

  qaFails(qa, 'the total is still wrong after the third repair')
  const fourth = edit(box, builder, 'src/total.mjs', { person: 'absent' })
  assert.ok(fourth.held, 'one release is one round: the next repair goes to the person again')
  for (const failure of FAILURES) assert.ok(fourth.held.includes(JSON.stringify(failure)), `every round's failures are listed: ${failure}`)
  assert.match(fourth.held, /Round 3\b.*released/s, 'the person reads that they released round 3')
  assert.equal(resultOf(box, repo).held, true)
  assert.deepEqual(roundsErrors(box), [])
})

test('a person can rely on only their own approval of the held call releasing a round: declining it, nobody being there, or an approval that is not of that one call releases nothing', (t) => {
  for (const [how, options] of [
    ['declined', { person: 'declines' }],
    ['nobody there', { person: 'absent' }],
    ['an approval for longer than the one call', { person: 'approves', decided: DECIDED.ALWAYS }],
    ['let through by the permission mode', { person: 'approves', decided: DECIDED.MODE }],
  ]) {
    const { box, repo, builder } = atTheLimit(t)
    edit(box, builder, 'src/total.mjs', options)
    assert.deepEqual(readRounds(box).releases, [], `${how}: no release`)
    const next = edit(box, builder, 'src/total.mjs', { person: 'absent' })
    assert.ok(next.held, `${how}: the next edit is still held`)
    assert.equal(resultOf(box, repo).releases.length, 0)
    assert.deepEqual(roundsErrors(box), [])
  }
})

test("a person reads the rounds on the task's receipt: it stores what the rounds showed, keeps it when a later stop cannot work it out, and takes a new result in its place", () => {
  const ctx = { root: '/nowhere', name: 'shop', remote: null, branch: 'feat/19-rounds', head: null, host: null }
  const facts = { ctx, task: { key: TASK, issue: 19, feature: null }, runs: [], rules: { path: '~/.claude/CLAUDE.md', sha256: null }, rollback: { sha: null, basis: 'none' }, uncommitted: 0, now: new Date().toISOString() }
  const rounds = { schema: 'harness-rounds-result/1', used: 3, limit: 2, releases: [{ round: 3, tool_use_id: 'toolu_1', at: facts.now }], held: false }

  const first = mergeReceipt(null, { ...facts, rounds })
  assert.deepEqual(first.rounds, rounds)
  assert.deepEqual(mergeReceipt(first, facts).rounds, rounds, 'a stop that hands no rounds keeps what the receipt has')
  assert.equal(mergeReceipt(first, { ...facts, rounds: { ...rounds, used: 4, held: true } }).rounds.used, 4)
  assert.equal(mergeReceipt(null, facts).rounds, null, 'a receipt with nothing to say of the rounds says so')
})
