/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * A file changed by a shell command is changed all the same. A write the
 * command line spells out counts as an edit at the moment of the command, and
 * a change no command line shows is found by comparing the declared files as
 * they were at one run of the test with how they are at the next, so a green
 * run is never taken for a pass of code that changed after it.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { CONTRACT, OTHER_SESSION, SESSION, Work, agreedCheck, readCheckFile, transcriptOf } from './helpers/check.mjs'
import { evidenceOf } from '../lib/check-evidence.mjs'
import { checkResult } from '../lib/check-state.mjs'
import { repoContext } from '../lib/git.mjs'
import { taskFor } from '../lib/task.mjs'

const TEST = CONTRACT.test_command
const SUITE = CONTRACT.suite_command
const DONE = 'The task is done: the total is now the sum of the prices.'
const FILE = 'src/total.mjs'

const resultOf = (box, repo, sessionId = SESSION) => {
  const ctx = repoContext(repo)
  return checkResult({ ctx, task: taskFor(ctx), transcriptPath: transcriptOf(box, sessionId), home: box.harnessHome })
}

test('a person can rely on a file written by a shell command counting as edited: a redirection, sed -i, tee, cp, mv, rm and git checkout or restore of a declared file each make the green run before them stale, and the agent that ran them a builder', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  const since = new Date(Date.now() - 1).toISOString()
  let n = 0
  for (const line of [
    `echo "export const total = 1" > ${FILE}`,
    `cat patch.txt >> "${FILE}"`,
    `sed -i '' 's/1/2/' ${FILE}`,
    `sed -i.bak -e 's/1/2/' ${FILE}`,
    `printf x | tee ${FILE}`,
    `cp /tmp/new-total.mjs ${FILE}`,
    `mv src/total.new.mjs ${FILE}`,
    `rm ${FILE}`,
    `git checkout -- ${FILE}`,
    `git checkout HEAD~1 -- ${FILE}`,
    `git restore ${FILE}`,
    'cd src && echo x > total.mjs',
    `echo x > ${repo}/${FILE}`,
  ]) {
    const sessionId = `99999999-1111-4222-8333-${String(++n).padStart(12, '0')}`
    const work = new Work(box, repo, { sessionId })
    work.run(TEST, { ok: false }).run(TEST)
    const green = work.lastCall
    const seen = () => evidenceOf({ contract: CONTRACT, since, root: repo, transcripts: [{ session_id: sessionId, path: transcriptOf(box, sessionId) }] })
    assert.equal(seen().green?.tool_use_id, green, `green before: ${line}`)
    work.run(line)
    const after = seen()
    assert.equal(after.green, null, `the green run is stale after: ${line}`)
    assert.equal(after.last_edit?.file, FILE, `the file is named after: ${line}`)
    assert.equal(after.last_edit.tool_use_id, work.lastCall, line)
    assert.deepEqual(after.builders, [{ session_id: sessionId, agent_id: null }], `a builder: ${line}`)
  }
})

test('a person can rely on a command that only reads, or writes somewhere else, not counting as an edit: the green run still stands', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  const since = new Date(Date.now() - 1).toISOString()
  const work = new Work(box, repo)
  work.run(TEST, { ok: false }).edit(FILE).run(TEST)
  const green = work.lastCall
  for (const line of [`cat ${FILE}`, `grep total ${FILE} > /dev/null`, `echo "a > ${FILE}"`, `git commit -m "fix -> ${FILE}"`, `sed -n 1,5p ${FILE}`, 'echo x > /tmp/elsewhere.txt', 'git status 2>&1', `wc -l < ${FILE}`]) {
    work.run(line)
    const seen = evidenceOf({ contract: CONTRACT, since, root: repo, transcripts: [{ session_id: SESSION, path: transcriptOf(box) }] })
    assert.equal(seen.green?.tool_use_id, green, `still green after: ${line}`)
  }
})

test('a person is not told a task is done when a declared file was written through the shell before the test was seen failing: the task is blocked, as for an edit with a file tool', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const work = new Work(box, repo)
  work.shell(`sed -i '' 's/1/2/' ${FILE}`, { wrote: () => work.write(FILE) })
  work.shell(TEST, { ok: false }).shell(TEST).shell(SUITE)
  assert.equal(resultOf(box, repo).state, 'blocked')
  assert.match(work.stop(DONE).sentBack, /The task is blocked: a declared file \("src\/total\.mjs", [^)]+\) was edited before the declared test was seen failing/)
})

test('a person can rely on a change no command line shows being found: the declared files are compared from one run of the test to the next, so a change made by git apply or a script between the red run and the green run is an edit, and "done" is accepted', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  assert.equal(readCheckFile(box, 'shop', '14').trees.length, 1, 'the declared files are noted when the check is declared')
  const work = new Work(box, repo)
  work.shell(TEST, { ok: false })
  work.shell('git apply fix.patch', { wrote: () => work.write(FILE) })
  work.shell('node scripts/lint.mjs')
  work.shell(TEST).shell(SUITE)

  const result = resultOf(box, repo)
  assert.equal(result.state, 'needs_review')
  assert.equal(work.stop(DONE).answer, null)
  const record = readCheckFile(box, 'shop', '14')
  assert.equal(record.trees.length, 4, 'and before each run of the test and of the suite')
  assert.ok(!JSON.stringify(record.trees).includes('export'), 'what is kept of a file is a digest, never its text')
})

test('a person is not told a task is done when a declared file changed after the green run by a command the harness could not read: the green run no longer counts, and the refusal names the file', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const work = new Work(box, repo)
  work.shell(TEST, { ok: false }).edit(FILE).shell(TEST).shell(SUITE)
  assert.equal(resultOf(box, repo).state, 'needs_review')

  work.shell('node scripts/codegen.mjs', { wrote: () => work.write(FILE) })
  assert.equal(resultOf(box, repo).state, 'building')
  const { sentBack } = work.stop(DONE)
  assert.match(sentBack, /No green run after the last edit/)
  assert.match(sentBack, /"src\/total\.mjs" was changed after that/)
  assert.match(sentBack, /by a command the harness could not read as an edit/)

  work.shell(TEST).shell(SUITE)
  assert.equal(resultOf(box, repo).state, 'needs_review', 'run again on the files as they are, it counts')
  work.commit()
  assert.equal(resultOf(box, repo).state, 'needs_review', 'committing changes no file')
})

test('a person is not told a task is done when a declared file changed before the red run by a command the harness could not read: the task is blocked', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const work = new Work(box, repo, { sessionId: OTHER_SESSION })
  work.shell('python3 tools/generate.py', { wrote: () => work.write(FILE) })
  work.shell(TEST, { ok: false }).shell(TEST).shell(SUITE)
  assert.equal(resultOf(box, repo, OTHER_SESSION).state, 'blocked')
  assert.match(work.stop(DONE).sentBack, /The task is blocked: a declared file \("src\/total\.mjs", [^)]+\) was changed, by a command the harness could not read as an edit, before the declared test was seen failing/)
})
