/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * "Done" is refused without proof: a turn whose last message reports the
 * task done cannot end while the record does not show it, and the refusal
 * names exactly what is missing. Each test ends a turn the way Claude Code
 * does, by handing the check hook a `Stop` or `SubagentStop` payload.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { CONTRACT, OTHER_SESSION, Work, agreedCheck, callCheck } from './helpers/check.mjs'
import { claimOf } from '../lib/check-stop.mjs'

const TEST = CONTRACT.test_command
const SUITE = CONTRACT.suite_command
const DONE = 'The task is done: the total is now the sum of the prices.'

function agreed(t, branch = 'feat/14-proof') {
  const box = sandbox(t)
  const repo = box.repo('shop', branch)
  agreedCheck(box, repo)
  return { box, repo, work: new Work(box, repo, { branch }) }
}

test('a person is told a task is done when the system has seen the proof: the test failing, the change, the test and the suite passing after it, and a diff inside the declared files; that turn ends', (t) => {
  const { work } = agreed(t)
  work.run(TEST, { ok: false }).edit('src/total.mjs').edit('test/total.test.mjs').run(TEST).run(SUITE)
  assert.equal(work.stop(DONE).answer, null, 'the hook has nothing to say')
})

test('a person is not told a task is done on the strength of a run that predates the last edit: the turn is sent back, naming the run that is missing and the file edited since', (t) => {
  const { work } = agreed(t)
  work.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST).run(SUITE).edit('src/total.mjs')
  const { sentBack } = work.stop(DONE)
  assert.match(sentBack, /^Sent back by the harness: this turn reports the task done/)
  assert.match(sentBack, /issue #14 in shop/)
  assert.match(sentBack, /No green run after the last edit: the declared test was not run after the last edit/)
  assert.match(sentBack, /"src\/total\.mjs" was edited after that/)
  assert.match(sentBack, /The suite was not seen passing after the last edit/)
  assert.match(sentBack, /statement is not proof/)
})

test('a person is not told "all tests pass" when the test failed: the transcript shows the declared test exiting non-zero, and the refusal quotes the exit code', (t) => {
  const { work } = agreed(t)
  work.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST, { ok: false, result: 'not ok 1 - total' })
  const failed = work.lastCall
  work.run(SUITE)
  const { sentBack } = work.stop('Fixed. All tests pass.')
  assert.match(sentBack, new RegExp(`the declared test last exited 1 \\(tool call ${failed}`))
  assert.doesNotMatch(sentBack, /suite was not seen/, 'only what is missing is named')
})

test('a person is not told a task is done when the diff strays: a file outside the declared files is named', (t) => {
  const { work } = agreed(t)
  work.run(TEST, { ok: false }).edit('src/total.mjs').edit('docs/pricing.md').edit('package.json').run(TEST).run(SUITE)
  const { sentBack } = work.stop(DONE)
  assert.match(sentBack, /The diff touches 2 files outside the declared files: "docs\/pricing\.md", "package\.json"/)
  assert.doesNotMatch(sentBack, /No green run/)
})

test('a task with no declared check cannot be reported done: the turn is sent back and told to declare the check first; on a branch that names no task nothing is asked', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  const { sentBack } = new Work(box, repo).edit('src/total.mjs').stop(DONE)
  assert.match(sentBack, /No check is declared for issue #14 in shop/)
  assert.match(sentBack, /Declare the check first, with the mcp__plugin_harness_check__declare tool/)

  const other = sandbox(t)
  const plain = other.repo('shop', 'tidy-up')
  assert.equal(new Work(other, plain, { branch: 'tidy-up' }).stop(DONE).answer, null)
})

test('work done before a person agreed is not refused, but "done" is: the refusal says the check is not agreed', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  callCheck(box, repo, 'declare', CONTRACT)
  const work = new Work(box, repo)
  work.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST).run(SUITE)
  const { sentBack } = work.stop(DONE)
  assert.match(sentBack, /The check is not agreed/)
  assert.match(sentBack, /State: proposed/)
})

test('a turn is never trapped: sent back once, the stop that follows ends, and the person is told what the record still does not show', (t) => {
  const { work } = agreed(t)
  work.edit('src/total.mjs')
  assert.ok(work.stop(DONE).sentBack)
  const second = work.stop(DONE, { again: true })
  assert.equal(second.sentBack, null)
  assert.match(second.toldPerson, /reports the task done.*issue #14 in shop/s)
  assert.match(second.toldPerson, /No red run/)
})

test('only a report of done is held: a turn that says what is left, asks a question or says the work is not done ends as it is', (t) => {
  const { work } = agreed(t)
  work.edit('src/total.mjs')
  for (const message of ['The test is written. The suite has not run yet.', 'This is not done: the suite still fails.', 'Is the task done when the total shows?', 'I will report it done once the suite passes.', 'Edited src/total.mjs as asked.']) {
    assert.equal(work.stop(message).answer, null, message)
  }

  for (const [message, done, verified] of [
    ['Done.', true, false],
    ['The fix is complete.', true, false],
    ['All tests pass.', true, false],
    ['The suite is green and the task has passed.', true, true],
    ['Fixed the total and committed it.', true, false],
    ['Everything is verified.', false, true],
    ['Every agreed check passed.', false, true],
    ['Not done yet.', false, false],
    ['The tests do not pass.', false, false],
    ['I verified nothing.', false, false],
  ]) {
    const claim = claimOf(message)
    assert.equal(claim.done, done, message)
    assert.equal(claim.verified, verified, message)
  }
})

test('the builder cannot report its own work verified: at needs review a turn that says every check passed is sent back, told a different agent must verify; a plain "done" ends', (t) => {
  const { work } = agreed(t)
  work.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST).run(SUITE)
  work.commit()
  assert.equal(work.stop(DONE).answer, null)
  const { sentBack } = work.stop('Every agreed check passed. The task is verified.')
  assert.match(sentBack, /State: needs_review/)
  assert.match(sentBack, /a different agent must/i)
  assert.match(sentBack, /"total-shown"/)
})

test('a failed check is not reported done, and a subagent that neither built nor reports the checks verified is left alone', (t) => {
  const { box, repo, work } = agreed(t)
  work.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST).run(SUITE)
  work.commit()
  const other = new Work(box, repo, { sessionId: OTHER_SESSION })
  other.run('node scripts/open-basket.mjs --items 0', { ok: false, result: 'total NaN' })
  assert.equal(other.call('verify', { check: 'empty-basket', result: 'fail', evidence: other.lastCall }).isError, false)

  const { sentBack } = work.stop(DONE)
  assert.match(sentBack, /State: failed/)
  assert.match(sentBack, /"empty-basket" failed/)

  const reader = new Work(box, repo, { agentId: 'c0ffee0000000001', agentType: 'Explore' })
  reader.run('ls src')
  assert.equal(reader.stop('Done. The file is src/total.mjs.').answer, null, 'it built nothing and claims no verification')
  assert.equal(other.stop('Recorded: one check failed.').answer, null)
})

test('Claude Code runs the check hook when a session stops and when a subagent stops', () => {
  const { hooks } = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8'))
  for (const event of ['Stop', 'SubagentStop']) {
    const found = hooks[event].filter((group) => group.hooks.some((hook) => hook.args?.some((arg) => arg.endsWith('/hooks/check.mjs'))))
    assert.equal(found.length, 1, `one check hook on ${event}`)
    assert.equal(found[0].matcher, undefined, 'for every agent')
  }
})

test('the README tells a person which sentences count as a report of done, which words keep a sentence from counting, and what the proof cannot see', async () => {
  const { HEDGES } = await import('../lib/check-stop.mjs')
  const readme = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8')
  const part = readme.slice(readme.indexOf('\n### Proof of done\n'), readme.indexOf('\n### Settings\n'))
  assert.ok(part.length > 1000, 'the README has a part called Proof of done')
  const hedged = part.split('\n').find((line) => line.startsWith('| nothing (hedged) |'))
  assert.ok(hedged, 'with the words that keep a sentence from counting')
  for (const word of HEDGES.source.match(/[a-z]+(?:'t)?/g).filter((each) => each.length > 1 && each !== 'n')) assert.ok(new RegExp(`\\b${word}\\b`).test(hedged), `the README lists "${word}"`)
  for (const said of ['opens with "done"', 'tests pass', 'the suite is green', 'every / all / each check(s) passed', 'mcp__plugin_harness_check__declare', 'a person, at the approval prompt', 'needs_review', 'What it cannot see', 'sed -i']) assert.ok(part.includes(said), `the README says: ${said}`)
})

test('the README tells a person that the plugin ships four tool servers, how a wrapped command and a shell write are read, how a blocked task is recovered, what the receipt keeps of the check, and what has not been seen live yet', () => {
  const readme = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8')
  assert.match(readme, /The plugin ships four tool servers/)
  assert.doesNotMatch(readme, /\btwo tool servers\b/, 'and nowhere still says two')
  const part = readme.slice(readme.indexOf('\n### Proof of done\n'), readme.indexOf('\n### Settings\n'))
  for (const said of [
    'the second of the four tool servers',
    "`bash -c 'npm test'`",
    '`CI=1 npm test`',
    '**What counts as an edit.**',
    '`git apply`',
    'a digest per file and never their text',
    '**An edit before the red run blocks the task.**',
    'the same check will',
    'passed, verified or certified',
    '- Check: needs_review, red run exit 1, green run exit 0, suite run exit 0',
    '- Check: none declared',
    '**Not yet seen live.**',
    'What the transcript records for an `agree` call a person approved at the prompt',
  ]) assert.ok(part.includes(said), `the README says: ${said}`)
  assert.match(readme, /\| `check` \| What the check of the task showed at that moment/)
})
