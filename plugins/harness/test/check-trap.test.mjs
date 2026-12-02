/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * A refusal must never be the reason a person cannot get on. Where the record
 * cannot be satisfied at all (no check was ever declared, the branch names no
 * task, there is no repository, the harness home cannot be read), a turn that
 * says "done" still ends within two attempts, and the agent is given the
 * reason at most once.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sandbox, stopPayload, subagentStopPayload } from './helpers/sandbox.mjs'
import { CHECK_HOOK, Work, agreedCheck, transcriptOf } from './helpers/check.mjs'

const DONE = 'Done. The task is done and all tests pass.'

/**
 * End the turn of `work` the way Claude Code does, as often as the hook sends
 * it back and three times at most: a turn that was sent back stops again with
 * `stop_hook_active` set. Returns what each attempt was answered. A hook that
 * exits 2 sends the turn back as well, so the exit code is read too.
 */
function stops(box, work, env = {}) {
  const main = transcriptOf(box, work.sessionId)
  const attempts = []
  for (let again = false; attempts.length < 3; again = true) {
    const payload = work.agentId
      ? subagentStopPayload({ sessionId: work.sessionId, transcriptPath: main, agentTranscriptPath: work.path, cwd: work.repo, agentId: work.agentId, agentType: work.agentType, lastMessage: DONE })
      : stopPayload({ sessionId: work.sessionId, transcriptPath: main, cwd: work.repo, lastMessage: DONE })
    payload.stop_hook_active = again
    const run = spawnSync(process.execPath, [CHECK_HOOK], { input: JSON.stringify(payload), env: { ...box.env, HARNESS_GIT_TIMEOUT_MS: '60000', ...env }, encoding: 'utf8', cwd: work.repo })
    let answer = null
    try {
      answer = run.stdout ? JSON.parse(run.stdout) : null
    } catch {
      // Half an answer is no answer: Claude Code lets the turn end.
    }
    const sentBack = run.status === 2 || answer?.decision === 'block'
    attempts.push({ status: run.status, sentBack, reason: answer?.reason ?? null, toldPerson: answer?.systemMessage ?? null, stderr: run.stderr })
    if (!sentBack) break
  }
  return attempts
}

function endsWithinTwo(attempts, what) {
  assert.ok(attempts.length <= 2, `${what}: the turn ends within two attempts, and it took ${attempts.length}`)
  assert.equal(attempts.at(-1).sentBack, false, `${what}: the last attempt ends the turn`)
  assert.ok(attempts.filter((attempt) => attempt.sentBack).length <= 1, `${what}: the agent is given the reason at most once`)
  for (const attempt of attempts) assert.equal(attempt.status, 0, `${what}: the hook exits 0 whatever it decides; stderr: ${attempt.stderr}`)
}

test('a person can always get on when no check was ever declared: a turn that says done is sent back once to declare it, the stop that follows ends, and the person is told why; the same for a subagent that built', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  const work = new Work(box, repo)
  work.edit('src/total.mjs')
  const attempts = stops(box, work)
  endsWithinTwo(attempts, 'no check declared')
  assert.equal(attempts.length, 2)
  assert.match(attempts[0].reason, /No check is declared for issue #14 in shop/)
  assert.match(attempts[1].toldPerson, /No check is declared for issue #14 in shop/, 'the person is told what the agent was told')

  const sub = new Work(box, repo, { agentId: 'cccc000000000003', agentType: 'general-purpose' })
  sub.edit('src/total.mjs')
  const again = stops(box, sub)
  endsWithinTwo(again, 'a subagent with no check declared')
  assert.equal(again.filter((attempt) => attempt.sentBack).length, 1)
})

test('a person can always get on where nothing names a task: on a detached HEAD, on main and outside any repository a turn that says done ends at once, and nothing is asked of it', (t) => {
  const box = sandbox(t)
  const detached = box.repo('detached', 'feat/14-proof')
  box.git(detached, 'checkout', '-q', '--detach')
  const places = { 'a detached HEAD': detached, main: box.repo('on-main', 'main'), 'no repository': box.folder('plain-folder') }
  let n = 0
  for (const [what, dir] of Object.entries(places)) {
    const work = new Work(box, dir, { sessionId: `66666666-1111-4222-8333-${String(++n).padStart(12, '0')}`, branch: what === 'main' ? 'main' : '' })
    work.edit('src/total.mjs')
    const attempts = stops(box, work)
    endsWithinTwo(attempts, what)
    assert.deepEqual(attempts.map((attempt) => [attempt.sentBack, attempt.reason, attempt.toldPerson]), [[false, null, null]], `${what}: the first stop ends, with nothing said`)
  }
})

test('a person can always get on when the harness home cannot be read: with a home that is locked, or that is a file, a turn that says done ends within two attempts, and the agent is told at most once that the record of which task the checkout is filed under could not be read, so nothing is checked', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const work = new Work(box, repo)
  work.edit('src/total.mjs')

  chmodSync(box.harnessHome, 0o000)
  let locked
  try {
    locked = stops(box, work)
  } finally {
    chmodSync(box.harnessHome, 0o700)
  }
  endsWithinTwo(locked, 'a harness home that is locked')
  for (const attempt of locked.filter((each) => each.sentBack)) assert.match(attempt.reason, /The record of which task the checkout .* is filed under cannot be read: .*so nothing is checked/s)

  const notAFolder = join(box.root, 'home-that-is-a-file')
  writeFileSync(notAFolder, 'not a folder\n')
  const file = stops(box, work, { HARNESS_HOME: notAFolder })
  endsWithinTwo(file, 'a harness home that is a file')
  for (const attempt of file.filter((each) => each.sentBack)) assert.match(attempt.reason, /The record of which task the checkout .* is filed under cannot be read: .*so nothing is checked/s)
})
