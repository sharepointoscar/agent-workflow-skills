/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * "Done" is the builder's word and needs the proof a builder can make. The
 * words passed, verified and certified, said of the task in a final message,
 * are a claim that somebody checked it, and need a different agent.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { CONTRACT, OTHER_SESSION, Work, agreedCheck } from './helpers/check.mjs'
import { claimOf } from '../lib/check-stop.mjs'

const TEST = CONTRACT.test_command
const SUITE = CONTRACT.suite_command

test('a person can tell the two claims apart: done, fixed and tests pass are the builder’s; passed, verified and certified said of the task are a verifier’s', () => {
  for (const [message, done, verified] of [
    ['Done.', true, false],
    ['The fix is complete.', true, false],
    ['All tests pass.', true, false],
    ['The suite is green.', true, false],
    ['The task has passed.', false, true],
    ['The work passed.', false, true],
    ['QA passed.', false, true],
    ['Review has passed.', false, true],
    ['Verified.', false, true],
    ['Certified.', false, true],
    ['The change is certified.', false, true],
    ['The task is verified.', false, true],
    ['Every agreed check passed.', false, true],
    ['The task has not passed.', false, false],
    ['Nothing is certified yet.', false, false],
    ['Has the task passed?', false, false],
  ]) {
    const claim = claimOf(message)
    assert.equal(claim.done, done, `done: ${message}`)
    assert.equal(claim.verified, verified, `verified: ${message}`)
  }
})

test('a person is not told a task passed, was verified or was certified by the agent that built it: at needs review each of those is sent back, told a different agent must verify, and a plain "done" ends', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const work = new Work(box, repo)
  work.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST).run(SUITE)
  work.commit()

  assert.equal(work.stop('Done.').answer, null, 'done needs needs_review, and the task is there')
  for (const message of ['The task has passed.', 'Certified.', 'The change is verified.']) {
    const { sentBack } = work.stop(message)
    assert.ok(sentBack, `sent back: ${message}`)
    assert.match(sentBack, /State: needs_review/)
    assert.match(sentBack, /This agent built the work, so it cannot verify it: a different agent must/)
  }
})

test('a person is told a task passed once a different agent recorded a pass for every agreed check: then the same words end the turn', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const work = new Work(box, repo)
  work.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST).run(SUITE)
  work.commit()
  const other = new Work(box, repo, { sessionId: OTHER_SESSION })
  for (const check of CONTRACT.checks) {
    other.run(`node scripts/check.mjs ${check.id}`, { result: 'as required' })
    assert.equal(other.call('verify', { check: check.id, result: 'pass', evidence: other.lastCall }).isError, false)
  }
  assert.equal(other.stop('The task has passed. Certified.').answer, null)
  assert.equal(work.stop('The task has passed.').answer, null, 'the builder may say so too, once the record shows it')
})
