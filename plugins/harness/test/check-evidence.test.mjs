/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * Proof comes from outside the model: the commands and their exit codes are
 * read from the transcripts of the session and of its subagents, and nothing
 * an agent says is evidence. The transcripts here are files in the shape
 * Claude Code writes them, in real repositories.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { CONTRACT, OTHER_SESSION, SESSION, Work, transcriptOf } from './helpers/check.mjs'
import { evidenceOf, runOf } from '../lib/check-evidence.mjs'

const TEST = CONTRACT.test_command
const SUITE = CONTRACT.suite_command

/** What the transcripts of the sessions show for CONTRACT in `repo`, from `since` on. */
const evidence = (box, repo, since, sessions = [SESSION]) => evidenceOf({ contract: CONTRACT, since, root: repo, transcripts: sessions.map((id) => ({ session_id: id, path: transcriptOf(box, id) })) })
const start = () => new Date(Date.now() - 1).toISOString()

test('a person can rely on the proof being what ran: the declared test exiting non-zero before the first edit, exiting zero after the last, and the suite exiting zero after the last, each with the tool call that showed it', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  const since = start()
  const work = new Work(box, repo)
  work.run(TEST, { ok: false, result: 'not ok 1 - total' })
  const red = work.lastCall
  work.edit('src/total.mjs').run(TEST)
  const green = work.lastCall
  work.run(SUITE)

  const seen = evidence(box, repo, since)
  assert.equal(seen.red.exit, 1)
  assert.equal(seen.red.tool_use_id, red)
  assert.equal(seen.red.session_id, SESSION)
  assert.equal(seen.green.exit, 0)
  assert.equal(seen.green.tool_use_id, green)
  assert.equal(seen.suite.exit, 0)
  assert.equal(seen.cannot_fail, null)
  assert.equal(seen.first_edit.file, 'src/total.mjs')
  assert.deepEqual(seen.builders, [{ session_id: SESSION, agent_id: null }])
})

test('a person can rely on an agent’s word counting for nothing: a session that says the test failed and then passed, and ran no command, shows no red run and no green run', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  const since = start()
  new Work(box, repo).edit('src/total.mjs').say(`I ran ${TEST}: it failed first (exit 1) and passes now (exit 0). All tests pass.`)

  const seen = evidence(box, repo, since)
  assert.equal(seen.red, null)
  assert.equal(seen.green, null)
  assert.equal(seen.suite, null)
})

test('a person can rely on a pass being a pass of the code as it is now: a green run made before the last edit is not one, and when the test last exited non-zero the exit code is what is kept', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  const since = start()
  const work = new Work(box, repo)
  work.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST).run(SUITE).edit('src/total.mjs')

  const stale = evidence(box, repo, since)
  assert.equal(stale.green, null, 'the test was not run after the last edit')
  assert.equal(stale.suite, null)
  assert.equal(stale.last_test.exit, 0)
  assert.ok(stale.last_test.at < stale.last_edit.at, 'the last run is older than the last edit')

  work.run(TEST, { ok: false, result: 'not ok 1 - total' })
  const failing = evidence(box, repo, since)
  assert.equal(failing.green, null)
  assert.equal(failing.last_test.exit, 1, 'the exit code that was seen')
  assert.ok(failing.last_test.at > failing.last_edit.at)
})

test('a person can rely on "the same command" meaning the declared one and a result that is its own: run after a cd or quoted another way it counts, piped or followed by || it is unknown and never a pass, and another test file is another command', () => {
  assert.deepEqual(runOf(TEST, TEST), { runs: true, known: true })
  assert.deepEqual(runOf(`cd api && ${TEST}`, TEST), { runs: true, known: true })
  assert.deepEqual(runOf('node   --test "test/total.test.mjs"', TEST), { runs: true, known: true })
  assert.deepEqual(runOf(`npm run lint; ${TEST}`, TEST), { runs: true, known: true })
  for (const line of [`${TEST} | tail -5`, `${TEST} || true`, `${TEST}; echo done`, `${TEST} &`, `npm run lint || ${TEST}`, `${TEST} && npm run build`]) {
    const run = runOf(line, TEST)
    assert.equal(run.runs, true, line)
    assert.equal(run.known, false, `${line}: the exit status of the line is not the test's own`)
    assert.ok(run.why.length > 10)
  }
  assert.equal(runOf('node --test test/other.test.mjs', TEST).runs, false)
  assert.equal(runOf(`git commit -m "ran ${TEST}"`, TEST).runs, false, 'a command that only names it')
  assert.deepEqual(runOf('cd web && npm ci && npm test', 'npm ci && npm test'), { runs: true, known: true }, 'a declared command of two joined by &&')
})

test('a piped run of the declared test is not a green run, and a command the person refused is no run at all', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  const since = start()
  const work = new Work(box, repo)
  work.run(TEST, { ok: false }).edit('src/total.mjs').run(`${TEST} | tail -5`)
  work.t.rejectedTool('Bash', { command: SUITE })
  work.say('done')

  const seen = evidence(box, repo, since)
  assert.equal(seen.green, null)
  assert.match(seen.unknown_test.why, /piped/)
  assert.equal(seen.suite, null)
  assert.equal(seen.last_suite, null)
})

test('a person can rely on the work of subagents and of other sessions being read too: the red run of one session, the edit and the green run of a subagent of another, and each agent that edited is known as a builder', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  const since = start()
  new Work(box, repo).run(TEST, { ok: false })
  const main = new Work(box, repo, { sessionId: OTHER_SESSION })
  const sub = new Work(box, repo, { sessionId: OTHER_SESSION, agentId: 'a1b2c3d4e5f60718' })
  sub.t.clock = main.t.clock + 60_000
  sub.edit('src/total.mjs').run(TEST).run(SUITE)

  const seen = evidence(box, repo, since, [SESSION, OTHER_SESSION])
  assert.equal(seen.red.session_id, SESSION)
  assert.equal(seen.green.agent_id, 'a1b2c3d4e5f60718')
  assert.equal(seen.suite.session_id, OTHER_SESSION)
  assert.deepEqual(seen.builders, [{ session_id: SESSION, agent_id: null }, { session_id: OTHER_SESSION, agent_id: 'a1b2c3d4e5f60718' }], 'whoever ran the red run or edited built the work')
})

test('what ran before the check was declared is not proof of it, and an edit outside the repository is not an edit of the task', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  const elsewhere = box.folder('elsewhere')
  const work = new Work(box, repo)
  work.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST)
  const since = new Date(work.t.clock + 500).toISOString()
  work.t.tool('Write', { file_path: `${elsewhere}/notes.txt`, content: 'x' }, { result: 'written' })
  work.run(SUITE)

  const seen = evidence(box, repo, since)
  assert.equal(seen.red, null)
  assert.equal(seen.green, null)
  assert.equal(seen.first_edit, null)
  assert.equal(seen.suite.exit, 0)
})
