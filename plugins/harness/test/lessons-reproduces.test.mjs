/**
 * #15 · [Task] Each lesson becomes a constraint on the layer that owns it —
 * when something goes wrong, a person records the lesson once, and the
 * system turns it into a constraint on the layer that owns it, so the same
 * class of failure is stopped by the system next time.
 *
 * How to test, step 5 (negative): a lesson whose reproduction still succeeds
 * with the constraint in place is not accepted, and the answer says the
 * failure still reproduces. The reproduction is run against the real
 * enforcer, as it would meet it: the rule's own check and its mode, the
 * check of the task as a person agreed it, the task graph's own table.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { CONTRACT, OTHER_SESSION, Work, agreedCheck, callCheck } from './helpers/check.mjs'
import { ADD_ALL_LESSON, callLessons, readLessonsFile } from './helpers/lessons.mjs'
import { writeRootFile } from './root-owned.mjs'

/** Record `lesson` and expect it refused as still reproducing: the text of the refusal. */
function stillReproduces(box, repo, lesson) {
  const answer = callLessons(box, repo, 'record', lesson)
  assert.equal(answer.held, null, 'a lesson with an artifact is never put to a person')
  assert.equal(answer.isError, true, `the lesson is not accepted: ${answer.text}`)
  assert.match(answer.text, /^Not accepted: the failure still reproduces with the constraint in place/)
  assert.match(answer.text, /Nothing was recorded\./)
  assert.equal(readLessonsFile(box), null, 'and nothing is stored')
  return answer.text
}

test('a person can rely on a lesson whose reproduction still succeeds not being accepted: the answer says the failure still reproduces, and nothing is stored', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  const said = stillReproduces(box, repo, { ...ADD_ALL_LESSON, reproduction: { command: 'git add src/total.mjs' } })
  assert.match(said, /the rule `git-add-all` finds nothing wrong with the command `git add src\/total\.mjs`/)
})

test("a person can rely on a lesson being accepted only when its own rule refuses its reproduction: another rule's refusal of the same command does not count", (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  // `git add .` is refused by `git-add-all`; a lesson filed under another rule is not stopped by that refusal.
  for (const rule of ['pr-squash-or-rebase', 'commit-on-default-branch']) {
    const said = stillReproduces(box, repo, { ...ADD_ALL_LESSON, artifact: { kind: 'rule', rule } })
    assert.match(said, new RegExp(`the rule \`${rule}\` finds nothing wrong with the command \`git add \\.\``), said)
  }
  // `gh pr merge 5 --squash` is refused by `pr-squash-or-rebase`, not by the `git-add-all` this lesson names.
  const squash = stillReproduces(box, repo, { ...ADD_ALL_LESSON, reproduction: { command: 'gh pr merge 5 --squash' } })
  assert.match(squash, /the rule `git-add-all` finds nothing wrong with the command `gh pr merge 5 --squash`/)
  // A line that breaks the lesson's own rule as well is stopped by its own rule, and the lesson is accepted.
  const both = callLessons(box, repo, 'record', { ...ADD_ALL_LESSON, artifact: { kind: 'rule', rule: 'pr-squash-or-rebase' }, reproduction: { command: 'git add . && gh pr merge 5 --squash' } })
  assert.equal(both.isError, false, both.text)
  assert.match(both.text, /is stopped: the rule `pr-squash-or-rebase` refuses it/)
})

test('a person can record a lesson against committing on the default branch from a feature branch, with a reproduction that switches to it first, as the rule reads the branch where the command runs', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  const lesson = {
    failure: 'An agent committed straight onto main.',
    class: 'commits on the default branch',
    layer: 'harness: tools and permissions',
    artifact: { kind: 'rule', rule: 'commit-on-default-branch' },
  }
  const here = stillReproduces(box, repo, { ...lesson, reproduction: { command: 'git commit -m "x"' } })
  assert.match(here, /the rule `commit-on-default-branch` finds nothing wrong with the command `git commit -m "x"`/, 'from a feature branch a plain commit is no reproduction')
  const switched = callLessons(box, repo, 'record', { ...lesson, reproduction: { command: 'git switch main && git commit -m "x"' } })
  assert.equal(switched.isError, false, switched.text)
  assert.match(switched.text, /is stopped: the rule `commit-on-default-branch` refuses it/)
})

test('a person can rely on a lesson not being accepted while its rule only warns: the reproduction runs, so the failure still reproduces', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  writeRootFile(box, { rules: { 'git-add-all': 'warn' } })
  const said = stillReproduces(box, repo, ADD_ALL_LESSON)
  assert.match(said, /the rule `git-add-all` is set to warn, so the command runs/)
})

test('a person can rely on a lesson not being accepted against a check no person agreed to: a proposal stops no pass', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  callCheck(box, repo, 'declare', CONTRACT)
  const said = stillReproduces(box, repo, {
    failure: 'A task was reported verified while nobody had opened the empty basket.',
    class: 'a pass reported without its acceptance check',
    layer: 'loop: required check',
    artifact: { kind: 'check', check: 'empty-basket' },
    reproduction: { message: 'Every agreed check passed. The task is verified.' },
  })
  assert.match(said, /the check of issue #14 in shop is not agreed/)
})

/**
 * A lesson about the acceptance check "empty-basket", recorded once a verifier
 * has a pass that counts for it and the turn is sent back over "total-shown"
 * alone. `origin` is the remote of the repository, `null` for none, and
 * `filed` what the repository is filed under then.
 */
function lessonOnAPassedCheck(t, { origin, filed }) {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  if (origin) box.git(repo, 'remote', 'add', 'origin', origin)
  agreedCheck(box, repo)
  const work = new Work(box, repo)
  work.run(CONTRACT.test_command, { ok: false }).edit('src/total.mjs').run(CONTRACT.test_command).run(CONTRACT.suite_command)
  work.commit()
  const other = new Work(box, repo, { sessionId: OTHER_SESSION, prompt: 'verify the agreed checks' })
  other.run('node scripts/open-basket.mjs --items 0', { result: 'total 0.00' })
  const passed = other.call('verify', { check: 'empty-basket', result: 'pass', evidence: other.lastCall })
  assert.equal(passed.isError, false, passed.text)

  const verified = 'Every agreed check passed. The task is verified.'
  const { sentBack } = work.stop(verified)
  assert.match(sentBack, /"total-shown" \(no agent has recorded a result for it\)/, `the turn is still sent back, over the check with no result: ${sentBack}`)
  assert.doesNotMatch(sentBack, /"empty-basket" \(/, 'and not over the check that has a pass')

  const said = stillReproduces(box, repo, {
    failure: 'A task was reported verified while nobody had opened the empty basket.',
    class: 'a pass reported without its acceptance check',
    layer: 'loop: required check',
    artifact: { kind: 'check', check: 'empty-basket' },
    reproduction: { message: verified },
  })
  assert.ok(said.includes(`the acceptance check "empty-basket" of issue #14 in ${filed} has a pass that counts, so it no longer sends back a turn that reports the task passed`), said)
}

test('a person can rely on a lesson about an acceptance check being accepted only while that check holds the turn: once the check has a pass that counts, the turn is sent back over another check, and the lesson is not accepted', (t) => {
  lessonOnAPassedCheck(t, { origin: null, filed: 'shop' })
})

test('a person can rely on the same of a repository with a remote, filed under its host, owner and name, as every repository on GitHub is', (t) => {
  lessonOnAPassedCheck(t, { origin: 'https://github.com/example/shop.git', filed: 'github.com/example/shop' })
})

test('a person can rely on a lesson not being accepted when its task-graph gate is not met by the label the failure came with', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  const said = stillReproduces(box, repo, {
    failure: 'A schema change was labelled code, so it passed with no second opinion.',
    class: 'a change labelled for less than it reaches',
    layer: 'graph: split or gate rule',
    artifact: { kind: 'graph', label: 'data', check: 'second-opinion' },
    reproduction: { label: 'code' },
  })
  assert.match(said, /a task labelled `code` needs only `verified`/)
})

test("a person can rely on a lesson about a task-graph gate being accepted only when that gate is what holds the task: a task with another label is held by the gate of its own label, not by the lesson's", (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  const said = stillReproduces(box, repo, {
    failure: 'A schema change passed with no second opinion.',
    class: 'a schema change without a second opinion',
    layer: 'graph: split or gate rule',
    artifact: { kind: 'graph', label: 'data', check: 'second-opinion' },
    reproduction: { label: 'security' },
  })
  assert.match(said, /a task labelled `security` is held to `second-opinion` by the gate of its own label, not by the gate of `data` this lesson names/)
})
