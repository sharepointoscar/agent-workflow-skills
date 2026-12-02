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
import { existsSync, mkdirSync, readFileSync, rmSync, rmdirSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

const RETRY_HOOK = join(PLUGIN_ROOT, 'hooks', 'retry.mjs')
const RETRY_LIB = pathToFileURL(join(PLUGIN_ROOT, 'lib', 'retry.mjs')).href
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

/** Every line of the harness error log, parsed; empty when nothing was logged. */
const logged = (box) => {
  const log = join(box.harnessHome, 'logs', 'errors.log')
  return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
}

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

test('a record that is damaged is started again: the command runs, the damage is logged, and three new failures stop it', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  // A whole count, so that each damaged record below is damaged in the one way its name says.
  const entry = { cwd: repo, command: 'ls /nonexistent', typed_as: [], failures: 3, error_id: 'e'.repeat(32), last_error: 'Exit code 1', last_failed: '2026-11-11T10:00:00.000Z' }
  const damaged = {
    'text that is not JSON': '{ "version": 1, "commands": {',
    'an empty file': '',
    'JSON that is not a record': '[]',
    'a record from another version of the harness': JSON.stringify({ version: 99, session_id: 's', commands: {}, attempts: {} }),
    'a record with its lists missing': JSON.stringify({ version: 1, session_id: 's' }),
    'a count that is not a number': JSON.stringify({ version: 1, session_id: 's', commands: { abc: { ...entry, failures: 'many' } }, attempts: {} }),
    'a count with no list of typed lines': JSON.stringify({ version: 1, session_id: 's', commands: { abc: { ...entry, typed_as: undefined } }, attempts: {} }),
    'a call that is not a call': JSON.stringify({ version: 1, session_id: 's', commands: {}, attempts: { toolu_1: 'ls' } }),
  }

  Object.entries(damaged).forEach(([what, content], n) => {
    const sessionId = `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`
    const call = { cwd: repo, command: 'ls /nonexistent', id: `toolu_damaged_${n}`, sessionId }
    fail(box, call, 3)
    assert.match(tell(box, asked({ ...call, id: `${call.id}_stopped` })), /3 identical attempts/, `${what}: stopped before the damage`)

    writeFileSync(countsPath(box, sessionId), content)
    const before = logged(box).length
    assert.equal(tell(box, asked({ ...call, id: `${call.id}_after` })), null, `${what}: a record that cannot be read stops nothing`)
    const said = logged(box).slice(before)
    assert.equal(said.length, 1, `${what}: the damage is logged once`)
    assert.equal(said[0].hook, 'retry')
    assert.equal(said[0].file, countsPath(box, sessionId), 'the log names the file')
    assert.match(said[0].note, /started again/)

    assert.equal(tell(box, failure({ ...call, id: `${call.id}_after` })), null)
    const [counted] = Object.values(counts(box, sessionId).commands)
    assert.equal(counted.failures, 1, `${what}: counting starts again at one`)
    assert.equal(logged(box).length, before + 1, `${what}: the record is whole again, so nothing more is logged`)

    fail(box, { ...call, id: `${call.id}_again` }, 2)
    assert.match(tell(box, asked({ ...call, id: `${call.id}_last` })), /3 identical attempts/, `${what}: and three new failures stop the command`)
  })
})

test('what is kept and what is quoted stays short, however long the command and its error are', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const call = { cwd: repo, command: `printf '%s' ${'x'.repeat(20_000)} && false`, id: 'toolu_long' }
  const error = `Exit code 1\n${'the same line of a very long stack trace\n'.repeat(2_500)}`
  assert.ok(error.length > 100_000)

  fail(box, call, 3, error)

  const [entry] = Object.values(counts(box).commands)
  assert.equal(entry.command.length, 240, 'the command is kept as its first 240 characters')
  assert.ok(entry.command.startsWith("printf '%s' xxxx") && entry.command.endsWith('…'), 'cut short, and marked as cut')
  assert.equal(entry.last_error.length, 300, 'the error is kept as its first 300 characters')
  assert.ok(entry.last_error.startsWith('Exit code 1 the same line') && entry.last_error.endsWith('…'))
  const size = statSync(countsPath(box)).size
  assert.ok(size < 2_000, `the record of a 20 KB command and a 100 KB error is ${size} bytes`)

  const reason = tell(box, asked({ ...call, id: 'toolu_long_next' }))
  assert.match(reason, /^Refused by the harness: this command was not run\./, 'the long command is recognised and stopped all the same')
  assert.ok(reason.length < 1_500, `the agent reads ${reason.length} characters, not the command and the error in full`)
  assert.ok(!reason.includes('Ran as:'), 'a command that was not rewritten is quoted once')

  const other = { ...call, command: `printf '%s' ${'x'.repeat(20_000)}y && false`, id: 'toolu_long_other' }
  assert.equal(tell(box, asked(other)), null, 'a command is told apart by all of it, not by the part that is kept: one more character is another command')
})

test('a session keeps its hundred most recent failing commands and its hundred most recent unanswered calls, and no more', (t) => {
  const box = sandbox(t)
  // A long session, replayed in one process: two hundred and sixty hook runs would only make this slow.
  const script = `
    import { recordFailure, rememberAttempt } from ${JSON.stringify(RETRY_LIB)}
    const sessionId = ${JSON.stringify(SESSION)}
    const fail = (n) => recordFailure({ sessionId, toolUseId: null, cwd: '/work', command: 'false ' + n, error: 'Exit code 1' })
    for (let n = 1; n <= 130; n += 1) fail(n)
    fail(31) // the oldest command still kept fails a second time
    for (let n = 131; n <= 135; n += 1) fail(n)
    for (let n = 1; n <= 130; n += 1) rememberAttempt({ sessionId, toolUseId: 'toolu_' + n, cwd: '/work', command: 'true ' + n })
  `
  const done = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: box.env, encoding: 'utf8', cwd: box.root })
  assert.equal(done.status, 0, done.stderr)

  const record = counts(box)
  const kept = Object.values(record.commands).map((entry) => entry.command)
  assert.equal(kept.length, 100, 'one hundred commands are kept')
  assert.equal(kept[0], 'false 37', 'the oldest are gone')
  assert.ok(!kept.includes('false 36'))
  assert.deepEqual(kept.slice(-6), ['false 31', 'false 131', 'false 132', 'false 133', 'false 134', 'false 135'], 'the newest are kept, in the order they last failed')
  assert.equal(Object.values(record.commands).at(-6).failures, 2, 'a command that failed again is kept with its count, though commands that first failed after it are gone')

  const calls = Object.keys(record.attempts)
  assert.equal(calls.length, 100, 'one hundred calls are kept')
  assert.deepEqual([calls[0], calls.at(-1)], ['toolu_31', 'toolu_130'], 'the most recent hundred')
})

test('the counts of sessions idle for more than a week are removed when a new session starts counting, and nothing else is', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const retry = join(box.harnessHome, 'retry')
  const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000)
  /** A file under the harness home that was last written `days` ago. */
  const aged = (relative, days, content = '{}\n') => {
    const path = join(box.harnessHome, relative)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
    utimesSync(path, daysAgo(days), daysAgo(days))
    return path
  }

  aged('retry/idle-eight-days.json', 8)
  aged('retry/idle-eight-days.json.4242.tmp', 8) // a write that never finished
  const oldLock = join(retry, 'idle-eight-days.json.lock') // a lock nobody holds any more
  mkdirSync(oldLock)
  utimesSync(oldLock, daysAgo(8), daysAgo(8))
  aged('retry/idle-six-days.json', 6)
  aged('receipts/shop/7.json', 30)
  aged('logs/errors.log', 30, '')
  aged('config.json', 30)

  assert.equal(tell(box, asked({ cwd: repo, command: 'ls /nonexistent', id: 'toolu_first' })), null, "a new session's first Bash call")
  assert.deepEqual(box.files(), ['config.json', 'logs/errors.log', 'receipts/shop/7.json', `retry/${SESSION}.json`, 'retry/idle-six-days.json'], 'what was idle for eight days is gone; six days, and everything outside the folder of counts, is kept')
  assert.equal(existsSync(oldLock), false, 'the old lock went with it')
  assert.equal(readFileSync(join(box.harnessHome, 'logs', 'errors.log'), 'utf8'), '', 'and removing them is not an error')

  // Old sessions are looked for once per session, when its record is first written, so no later call pays for it.
  const later = aged('retry/idle-nine-days.json', 9)
  assert.equal(tell(box, asked({ cwd: repo, command: 'ls /nonexistent', id: 'toolu_second' })), null)
  assert.equal(existsSync(later), true, "the same session's next call does not look again")
  assert.equal(tell(box, asked({ cwd: repo, command: 'ls /nonexistent', id: 'toolu_other', sessionId: 'eeeeeeee-0000-4000-8000-000000000005' })), null)
  assert.equal(existsSync(later), false, 'the next new session does')
})

test('a call whose id is not an ordinary word is counted all the same, and its id is never used to file anything under', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')

  // Names every object already answers to. Used as a key they would find something that was never put there.
  ;['__proto__', 'constructor', 'toString', '', '../x', 'a'.repeat(200)].forEach((id, n) => {
    const sessionId = `ffffffff-0000-4000-8000-${String(n).padStart(12, '0')}`
    const call = { cwd: repo, command: 'ls /nonexistent', id, sessionId }
    for (const attempt of [1, 2, 3]) {
      assert.equal(tell(box, asked(call)), null, `${JSON.stringify(id)}: attempt ${attempt} is let through`)
      assert.equal(tell(box, failure(call)), null)
    }
    assert.match(tell(box, asked(call)), /3 identical attempts/, `${JSON.stringify(id.slice(0, 20))}: three failures stop the command`)
    const record = counts(box, sessionId)
    assert.deepEqual(Object.values(record.commands).map((entry) => entry.typed_as), [[]], 'nothing was taken for the line that was typed')
    assert.deepEqual(record.attempts, {}, 'and nothing is left waiting')
  })
  assert.deepEqual(logged(box), [], 'none of it was an error')
})

test("a person who deletes a session's record lets its stopped commands run again, from zero", (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const call = { cwd: repo, command: 'ls /nonexistent', id: 'toolu_deleted' }

  fail(box, call, 3)
  assert.match(tell(box, asked({ ...call, id: 'toolu_deleted_stopped' })), /3 identical attempts/)

  rmSync(countsPath(box))
  fail(box, { ...call, id: 'toolu_deleted_again' }, 3)
  assert.match(tell(box, asked({ ...call, id: 'toolu_deleted_last' })), /3 identical attempts/, 'three more failures were allowed, and then it is stopped again')
  assert.deepEqual(logged(box), [], 'a record that is gone is not an error')
})

test('a failure counts toward the limit only when its error is the same as the one before: a different error starts the count again at one', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const call = { cwd: repo, command: 'npm test', id: 'toolu_changing' }
  const total = 'Exit code 1\nFAIL cart.test.js\n  expected total 12, received 10'
  const tax = 'Exit code 1\nFAIL cart.test.js\n  expected tax 2, received 0'
  const only = () => {
    const entries = Object.values(counts(box).commands).filter((entry) => entry.command === call.command)
    assert.equal(entries.length, 1)
    return entries[0]
  }

  fail(box, { ...call, id: 'toolu_total' }, 2, total)
  fail(box, { ...call, id: 'toolu_tax' }, 1, tax)
  assert.equal(only().failures, 1, 'three failures, and the third is the first of its kind')
  assert.equal(only().last_error, 'Exit code 1 FAIL cart.test.js expected tax 2, received 0')

  fail(box, { ...call, id: 'toolu_tax_again' }, 2, tax)
  assert.equal(only().failures, 3, 'the same error twice more makes three in a row')
  const reason = tell(box, asked({ ...call, id: 'toolu_sixth' }))
  assert.match(reason, /3 identical attempts at this command have failed/, 'and the next attempt is refused')
  assert.ok(reason.includes('Last error: Exit code 1 FAIL cart.test.js expected tax 2, received 0'))

  // Back and forth between two errors is never the same failure twice in a row.
  const lint = { ...call, command: 'npm run lint' }
  for (let n = 1; n <= 6; n += 1) fail(box, { ...lint, id: `toolu_lint_${n}` }, 1, n % 2 ? total : tax)
  assert.equal(tell(box, asked({ ...lint, id: 'toolu_lint_next' })), null, 'six failures that alternate between two errors stop nothing')
})

test('the same error is the same failure whatever its timings, dates, temporary paths, process ids, addresses and colours, and anything else that differs makes it another error', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const ESC = '\u001b'
  /** One failing test run as a runner prints it. Everything passed in here changes from run to run without the failure changing. */
  const run = ({ red = '', plain = '', took, folder, address, date, clock, pid, total, real }, change = (text) => text) =>
    change(
      [
        'Exit code 1',
        `${red}FAIL${plain} cart.test.js (${took})`,
        '  expected total 12, received 10',
        `    at ${folder}/cart.test.js:14:7`,
        `    at Object.<anonymous> (${address})`,
        `[${date}T${clock}.123Z] worker pid ${pid} exited, process ${pid + 1} killed`,
        'Tests: 1 failed, 3 passed',
        `Time: ${total}, started ${clock}`,
        `real ${real}`,
      ].join('\n'),
    )
  const first = { red: `${ESC}[31m`, plain: `${ESC}[0m`, took: '12 ms', folder: '/tmp/jest_a1b2', address: '0x7ffee4a1b2c0', date: '2026-11-11', clock: '10:00:01', pid: 4242, total: '1.92 s', real: '0m1.920s' }
  const second = { red: `${ESC}[1;31m`, plain: `${ESC}[0m`, took: '15ms', folder: '/private/var/folders/x9/abc123/T/jest_zz', address: '0x10fe22c40', date: '2026-11-12', clock: '23:59:59', pid: 977, total: '2.07 seconds', real: '0m2.070s' }
  const third = { took: '1 min 9 sec', folder: '/var/tmp/run-77', address: '0X0', date: '2027-01-02', clock: '00:00:00', pid: 31337, total: '69.3s', real: '1m9.300s' }

  const call = { cwd: repo, command: 'npm test', id: 'toolu_noise' }
  ;[first, second, third].forEach((noise, n) => fail(box, { ...call, id: `toolu_noise_${n}` }, 1, run(noise)))
  assert.equal(Object.values(counts(box).commands)[0].failures, 3, 'three runs that differ only in when, where and how fast they ran are one failure three times')
  assert.match(tell(box, asked({ ...call, id: 'toolu_noise_next' })), /3 identical attempts at this command have failed/, 'so the fourth attempt is refused')

  const real = {
    'the line the error is on': (text) => text.replace('cart.test.js:14:7', 'cart.test.js:15:7'),
    'how many tests failed': (text) => text.replace('1 failed, 3 passed', '2 failed, 2 passed'),
    'the exit code': (text) => text.replace('Exit code 1', 'Exit code 2'),
    'what was expected': (text) => text.replace('expected total 12', 'expected total 13'),
    'which file failed': (text) => text.replaceAll('cart.test.js', 'tax.test.js'),
  }
  Object.entries(real).forEach(([what, change], n) => {
    const sessionId = `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`
    const here = { ...call, sessionId }
    fail(box, { ...here, id: `toolu_real_${n}_a` }, 1, run(first))
    fail(box, { ...here, id: `toolu_real_${n}_b` }, 1, run(second))
    const changed = run(third, change)
    assert.notEqual(changed, run(third), `${what}: the run under test differs from the others in that`)
    fail(box, { ...here, id: `toolu_real_${n}_c` }, 1, changed)
    assert.equal(Object.values(counts(box, sessionId).commands)[0].failures, 1, `${what}: a failure that differs in it is another failure, the first of its kind`)
    assert.equal(tell(box, asked({ ...here, id: `toolu_real_${n}_next` })), null, `${what}: so the next attempt is let through`)
  })
})

test('an error is compared on its first 64,000 characters, and what is kept of it is a mark of fixed length', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const long = `Exit code 1\n${'the same line of a very long stack trace\n'.repeat(2_500)}`
  assert.ok(long.length > 100_000)
  /** The long error with `mark` written over it from character `position` on (counted from zero). */
  const marked = (position, mark) => long.slice(0, position) + mark + long.slice(position + mark.length)
  const call = { cwd: repo, command: 'npm test', id: 'toolu_bounded' }

  // Characters 64,000 and after are not compared.
  ;['ONE', 'TWO', 'SIX'].forEach((mark, n) => fail(box, { ...call, id: `toolu_beyond_${n}` }, 1, marked(64_000, mark)))
  const [entry] = Object.values(counts(box).commands)
  assert.equal(entry.failures, 3, 'three errors that differ only after their first 64,000 characters are one failure three times')
  assert.match(entry.error_id, /^[0-9a-f]{32}$/, 'what is kept to compare the next error with is 32 characters, however long the error')
  assert.ok(statSync(countsPath(box)).size < 2_000, 'so the record stays small')
  assert.match(tell(box, asked({ ...call, id: 'toolu_beyond_next' })), /3 identical attempts/)

  // Characters up to 63,999 are.
  const sessionId = 'bbbbbbbb-0000-4000-8000-000000000001'
  ;['ONE', 'TWO', 'SIX'].forEach((mark, n) => fail(box, { ...call, sessionId, id: `toolu_within_${n}` }, 1, marked(63_997, mark)))
  assert.equal(Object.values(counts(box, sessionId).commands)[0].failures, 1, 'three errors that differ in their last three compared characters are three failures')
  assert.equal(tell(box, asked({ ...call, sessionId, id: 'toolu_within_next' })), null)
})
