/**
 * #9 · [Task] The same failing command is stopped after three attempts.
 *
 * An agent that keeps failing the same way is stopped and sent to a person,
 * instead of trying the same thing again until the session is used up.
 *
 * Where a session's counts are kept, and what becomes of that file: who
 * counts into it, who may read it, several hooks writing it at the same
 * moment, damage, long text and old age. The hook script is run as Claude Code
 * runs it, one process per event. The events are sent as they are, with no
 * command run in between: what is under test here is the record, not the
 * shell.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

const RETRY_HOOK = join(PLUGIN_ROOT, 'hooks', 'retry.mjs')
const SESSION = '11111111-2222-4333-8444-555555555555'
const SUBAGENT = 'a1b2c3d4e5f60718'
const NO_SUCH_FILE = 'Exit code 1\nls: /nonexistent: No such file or directory'

/** One event about a Bash call, with the fields Claude Code 2.1.311 sends. A call made by a subagent carries its `agentId`. */
const event = (name, { cwd, command, id, sessionId = SESSION, agentId = null }, more = {}) => ({
  session_id: sessionId,
  transcript_path: join(cwd, 'no-such-transcript.jsonl'),
  cwd,
  prompt_id: 'prompt-under-test',
  permission_mode: 'bypassPermissions',
  effort: { level: 'medium' },
  ...(agentId ? { agent_id: agentId, agent_type: 'general-purpose' } : {}),
  hook_event_name: name,
  tool_name: 'Bash',
  tool_input: { command, description: 'under test' },
  tool_use_id: id,
  ...more,
})
const asked = (call) => event('PreToolUse', call)
const failure = (call, error = NO_SUCH_FILE) => event('PostToolUseFailure', call, { error, is_interrupt: false, duration_ms: 12 })

/** What the hook's answer means: the reason it refused the call with, or `null` when it let it through. */
function reasonIn(done) {
  assert.equal(done.status, 0, `the hook exits 0 whatever it decides; stderr: ${done.stderr}`)
  if (done.stdout === '') return null
  const decision = JSON.parse(done.stdout).hookSpecificOutput
  assert.equal(decision.permissionDecision, 'deny')
  return decision.permissionDecisionReason
}

/** Hand the hook one event. */
const tell = (box, payload) => reasonIn(spawnSync(process.execPath, [RETRY_HOOK], { input: JSON.stringify(payload), env: box.env, encoding: 'utf8', cwd: payload.cwd }))

/**
 * Hand the hook several events at the same moment, one process each, as
 * Claude Code does for calls made in parallel. `all` resolves to each hook's
 * answer once every one has finished; `finished()` says how many have so far.
 */
function tellAtOnce(box, payloads) {
  let finished = 0
  const all = Promise.all(
    payloads.map(
      (payload) =>
        new Promise((resolve, reject) => {
          const hook = spawn(process.execPath, [RETRY_HOOK], { env: box.env, cwd: payload.cwd })
          const done = { status: null, stdout: '', stderr: '' }
          hook.stdout.on('data', (chunk) => (done.stdout += chunk))
          hook.stderr.on('data', (chunk) => (done.stderr += chunk))
          hook.on('error', reject)
          hook.on('close', (status) => {
            finished += 1
            resolve({ ...done, status })
          })
          hook.stdin.end(JSON.stringify(payload))
        }),
    ),
  ).then((every) => every.map(reasonIn))
  return { all, finished: () => finished }
}

/** Fail `call`'s command `times` times, each as a call of its own that was asked for first. */
function fail(box, call, times, error) {
  for (let n = 1; n <= times; n += 1) {
    const one = { ...call, id: `${call.id}_${n}` }
    assert.equal(tell(box, asked(one)), null, `attempt ${n} is let through`)
    assert.equal(tell(box, failure(one, error)), null)
  }
}

const countsPath = (box, sessionId = SESSION) => join(box.harnessHome, 'retry', `${sessionId}.json`)
const counts = (box, sessionId) => JSON.parse(readFileSync(countsPath(box, sessionId), 'utf8'))

test('a session and its subagent count into one record, and failures reported at the same moment take turns so that none is lost', async (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const calls = Array.from({ length: 16 }, (_, n) => ({ cwd: repo, command: 'ls /nonexistent', id: `toolu_at_once_${n}`, agentId: n % 2 ? SUBAGENT : null }))

  assert.deepEqual(await tellAtOnce(box, calls.map(asked)).all, calls.map(() => null), 'sixteen calls asked for at once are all let through')
  assert.equal(Object.keys(counts(box).attempts).length, 16, 'and every one of them is remembered')

  // Hold the record the way a hook in the middle of a write holds it (a
  // folder beside the file, `lib/store.mjs`), so that all sixteen failures
  // are waiting on it together. A writer that did not wait, or that read the
  // record before its turn, would show here every time and not once in a while.
  const lock = `${countsPath(box)}.lock`
  const before = readFileSync(countsPath(box), 'utf8')
  mkdirSync(lock)
  const reported = tellAtOnce(box, calls.map((call) => failure(call)))
  await sleep(750)
  assert.equal(reported.finished(), 0, 'while the record is held, none of the sixteen writes it')
  assert.equal(readFileSync(countsPath(box), 'utf8'), before, 'and the record is as it was')
  rmdirSync(lock)

  assert.deepEqual(await reported.all, calls.map(() => null))
  const record = counts(box)
  const entries = Object.values(record.commands)
  assert.equal(entries.length, 1, 'one command, whoever ran it')
  assert.equal(entries[0].failures, 16, 'eight failures in the session and eight in its subagent: not one was lost')
  assert.deepEqual(record.attempts, {}, 'and every call was matched to its outcome')

  for (const agentId of [null, SUBAGENT]) {
    const reason = tell(box, asked({ cwd: repo, command: 'ls /nonexistent', id: 'toolu_next', agentId }))
    assert.match(reason, /16 identical attempts at this command have failed in this session, and the limit is 3/, agentId ? 'the subagent is stopped' : 'the session is stopped')
  }
  assert.deepEqual(box.files(), [`retry/${SESSION}.json`], 'one file for the session, with no lock and no half-written file left beside it')
})

test("a subagent's failures stop the session that started it, and the other way round", (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')

  fail(box, { cwd: repo, command: 'ls /nonexistent', id: 'toolu_sub', agentId: SUBAGENT }, 3)
  assert.match(tell(box, asked({ cwd: repo, command: 'ls /nonexistent', id: 'toolu_main' })), /3 identical attempts/, "the session's own attempt at what its subagent failed three times is refused")

  fail(box, { cwd: repo, command: 'cat /nonexistent', id: 'toolu_main_cat' }, 2)
  fail(box, { cwd: repo, command: 'cat /nonexistent', id: 'toolu_sub_cat', agentId: SUBAGENT }, 1)
  assert.match(tell(box, asked({ cwd: repo, command: 'cat /nonexistent', id: 'toolu_other', agentId: 'ffffffffffffffff' })), /3 identical attempts/, 'two failures in the session and one in a subagent stop another subagent')
})

test("a session's counts are kept under the harness home, for their owner alone, and nothing is written in the repository", (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')

  fail(box, { cwd: repo, command: 'ls /nonexistent', id: 'toolu_kept' }, 3)

  assert.deepEqual(box.files(), [`retry/${SESSION}.json`])
  assert.equal(statSync(countsPath(box)).mode & 0o777, 0o600, 'the file holds command lines and errors: its owner alone may read it')
  assert.equal(statSync(join(box.harnessHome, 'retry')).mode & 0o777, 0o700, 'and so with its folder')
  assert.equal(box.git(repo, 'status', '--porcelain'), '', 'the repository is as it was')

  const record = counts(box)
  assert.equal(record.session_id, SESSION)
  const [entry] = Object.values(record.commands)
  assert.equal(entry.cwd, repo)
  assert.equal(entry.command, 'ls /nonexistent')
  assert.equal(entry.failures, 3)
  assert.equal(entry.last_error, 'Exit code 1 ls: /nonexistent: No such file or directory')
  assert.ok(!Number.isNaN(Date.parse(entry.last_failed)), 'when it last failed is kept as a time')

  // A session id is not trusted to be a file name.
  const odd = '../../escape'
  fail(box, { cwd: repo, command: 'ls /nonexistent', id: 'toolu_odd', sessionId: odd }, 3)
  assert.match(tell(box, asked({ cwd: repo, command: 'ls /nonexistent', id: 'toolu_odd_next', sessionId: odd })), /3 identical attempts/, 'the session is counted all the same')
  const files = box.files()
  assert.equal(files.length, 2)
  assert.ok(files.every((file) => /^retry\/[A-Za-z0-9._-]+\.json$/.test(file)), `both files sit in the folder of counts: ${files}`)
  assert.equal(existsSync(join(box.root, 'escape.json')), false, 'and nothing was written where the id pointed')
})
