/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * "Needs review" and "verified" are different states, set by different
 * agents. The agent that built the work takes a task no further than needs
 * review. Verified is recorded only when a different agent recorded a result
 * for every agreed check, each with the tool call that showed it, on the
 * current commit with a clean tree.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { CONTRACT, OTHER_SESSION, Work, agreedCheck, callCheck, readCheckFile } from './helpers/check.mjs'

const TEST = CONTRACT.test_command
const SUITE = CONTRACT.suite_command
const stateOf = (box, repo) => /state: (\w+)/.exec(callCheck(box, repo, 'show').text)?.[1]

/** A repository whose check is agreed and whose builder has done everything a builder can: red, the change, green, the suite, a commit. */
function built(t) {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const builder = new Work(box, repo)
  builder.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST).run(SUITE)
  const commit = builder.commit()
  return { box, repo, builder, commit }
}

/** A verifying agent of another session that looked at the work with one command. */
function verifier(box, repo, options = { sessionId: OTHER_SESSION }) {
  const work = new Work(box, repo, { ...options, prompt: 'verify the agreed checks' })
  work.run('node scripts/open-basket.mjs --items 2', { result: 'total 12.50' })
  return work
}

test('a person can follow a task through its states: proposed until they agree, ready once they have, building while the proof is incomplete, and needs review when the builder has done all a builder can', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  callCheck(box, repo, 'declare', CONTRACT)
  assert.equal(stateOf(box, repo), 'proposed')
  callCheck(box, repo, 'agree')
  assert.equal(stateOf(box, repo), 'ready')

  const builder = new Work(box, repo)
  builder.run(TEST, { ok: false })
  assert.equal(stateOf(box, repo), 'building')
  builder.edit('src/total.mjs').run(TEST)
  assert.equal(stateOf(box, repo), 'building', 'the suite has not run')
  builder.run(SUITE)
  const shown = callCheck(box, repo, 'show').text
  assert.match(shown, /state: needs_review/)
  assert.match(shown, /red run: exit 1/)
  assert.match(shown, /green run: exit 0/)
  assert.match(shown, /suite run: exit 0/)
  assert.match(shown, /"total-shown".*unverified/, 'each agreed check has a line, unverified until a different agent ran it')
})

test('a person can rely on the builder not marking its own work verified: when the session that made the edits reports every check passed, nothing is recorded, the task stays at needs review, and it is told a different agent must verify', (t) => {
  const { box, repo, builder } = built(t)
  builder.run('node scripts/open-basket.mjs --items 2', { result: 'total 12.50' })

  for (const check of CONTRACT.checks) {
    const own = builder.call('verify', { check: check.id, result: 'pass', evidence: builder.lastCall })
    assert.equal(own.isError, true)
    assert.match(own.text, /a different agent must verify/i)
    assert.match(own.text, /stays at needs_review/)
  }
  assert.deepEqual(readCheckFile(box, 'shop', '14').verifications, [])
  assert.equal(stateOf(box, repo), 'needs_review')
})

test('a person can rely on verified meaning a different agent ran every agreed check: one result leaves the task at needs review, the last one makes it verified, and each is kept with the tool call that showed it and the commit it was run on', (t) => {
  const { box, repo, commit } = built(t)
  const other = verifier(box, repo)

  const first = other.call('verify', { check: 'total-shown', result: 'pass', evidence: other.lastCall })
  assert.equal(first.isError, false, first.text)
  assert.match(first.text, /recorded as pass.*State: needs_review.*1 of 2/s)
  const last = other.call('verify', { check: 'empty-basket', result: 'pass', evidence: other.lastCall, note: 'Opened the basket with nothing in it' })
  assert.match(last.text, /State: verified/)
  assert.equal(stateOf(box, repo), 'verified')

  const [stored] = readCheckFile(box, 'shop', '14').verifications
  assert.equal(stored.check, 'total-shown')
  assert.equal(stored.result, 'pass')
  assert.equal(stored.commit, commit)
  assert.equal(stored.evidence.tool_use_id, other.lastCall)
  assert.equal(stored.evidence.tool, 'Bash')
  assert.equal(stored.session_id, OTHER_SESSION)
  assert.match(callCheck(box, repo, 'show').text, /"total-shown".*pass.*tool call/)
})

test('a subagent that made none of the edits can verify, and one that edits afterwards has built the work too, so what it recorded no longer counts', (t) => {
  const { box, repo } = built(t)
  const sub = verifier(box, repo, { agentId: 'f0e1d2c3b4a59687', agentType: 'testing-reality-checker' })
  for (const check of CONTRACT.checks) assert.equal(sub.call('verify', { check: check.id, result: 'pass', evidence: sub.lastCall }).isError, false)
  assert.equal(stateOf(box, repo), 'verified')

  sub.edit('src/total.mjs').run(TEST).run(SUITE)
  sub.commit('fix: what the check found')
  assert.equal(stateOf(box, repo), 'needs_review', 'a different agent again has to run the checks')
})

test('a person can rely on a check that could not be run not being counted as passed: it is recorded as unverified, with or without a tool call, and the task is not verified; and a check that failed makes the task failed', (t) => {
  const { box, repo } = built(t)
  const other = verifier(box, repo)

  assert.equal(other.call('verify', { check: 'total-shown', result: 'pass', evidence: other.lastCall }).isError, false)
  const unavailable = other.call('verify', { check: 'empty-basket', result: 'unverified', note: 'The browser tool was not available' })
  assert.equal(unavailable.isError, false, unavailable.text)
  assert.match(unavailable.text, /recorded as unverified.*State: needs_review/s)
  assert.equal(stateOf(box, repo), 'needs_review', 'a task with an unverified check is not verified')
  assert.match(callCheck(box, repo, 'show').text, /"empty-basket".*unverified.*The browser tool was not available/)

  other.run('node scripts/open-basket.mjs --items 0', { ok: false, result: 'total NaN' })
  assert.equal(other.call('verify', { check: 'empty-basket', result: 'fail', evidence: other.lastCall }).isError, false)
  assert.equal(stateOf(box, repo), 'failed')
})

test('a person can rely on a result being backed by something that ran: a made-up tool call, the builder’s tool call, a pass with no tool call and a check nobody agreed to are each refused, and nothing is recorded', (t) => {
  const { box, repo, builder } = built(t)
  const other = verifier(box, repo)
  const refused = (args, pattern) => {
    const done = other.call('verify', args)
    assert.equal(done.isError, true, JSON.stringify(args))
    assert.match(done.text, pattern)
    assert.match(done.text, /Nothing was recorded/)
  }
  refused({ check: 'total-shown', result: 'pass', evidence: 'toolu_made_up' }, /not a tool call of this agent/)
  refused({ check: 'total-shown', result: 'pass', evidence: builder.lastCall }, /not a tool call of this agent/)
  refused({ check: 'total-shown', result: 'pass' }, /needs `evidence`/)
  refused({ check: 'total-shown', result: 'maybe', evidence: other.lastCall }, /pass, fail or unverified/)
  refused({ check: 'no-such-check', result: 'pass', evidence: other.lastCall }, /"total-shown", "empty-basket"/)
  refused({ check: 'total-shown', result: 'pass', evidence: other.lastCall, by: 'someone else' }, /takes no `by`/)
  assert.deepEqual(readCheckFile(box, 'shop', '14').verifications, [])
})

test('a person can rely on verified being about the commit they are handed: a result is refused on a tree with uncommitted changes, and once the work moves to a new commit what was verified before no longer counts', (t) => {
  // The builder's work is not committed yet: the tree holds its edit.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const builder = new Work(box, repo)
  builder.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST).run(SUITE)
  const other = verifier(box, repo)

  const dirty = other.call('verify', { check: 'total-shown', result: 'pass', evidence: other.lastCall })
  assert.equal(dirty.isError, true)
  assert.match(dirty.text, /uncommitted/)
  builder.commit()

  for (const check of CONTRACT.checks) assert.equal(other.call('verify', { check: check.id, result: 'pass', evidence: other.lastCall }).isError, false)
  assert.equal(stateOf(box, repo), 'verified')
  // The work moves to a new commit that changes no file: a file changed with no edit seen would make the green run stale as well.
  box.git(repo, '-c', 'user.name=Test Author', '-c', 'user.email=author@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'chore: a later commit')
  assert.equal(stateOf(box, repo), 'needs_review')
  assert.match(callCheck(box, repo, 'show').text, /"total-shown".*unverified.*recorded on commit/)
})

test('a check nobody agreed to cannot be verified', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  callCheck(box, repo, 'declare', CONTRACT)
  const other = verifier(box, repo)
  const early = other.call('verify', { check: 'total-shown', result: 'pass', evidence: other.lastCall })
  assert.equal(early.isError, true)
  assert.match(early.text, /not agreed/)
})
