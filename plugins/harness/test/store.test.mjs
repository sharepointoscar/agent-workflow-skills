/**
 * #7 · [Task] Every finished task leaves a receipt of how it was produced.
 *
 * The lock every write of a receipt and of a state goes through. A lock is an
 * empty folder beside the file. These tests put other things where the lock
 * goes and run the real writers as the child processes Claude Code and an
 * agent start, each with a time limit: a writer that is still running when
 * the limit is reached has hung, which is the defect.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PLUGIN_ROOT, RECEIPT_HOOK, sandbox, stopPayload } from './helpers/sandbox.mjs'
import { SESSION, ended, shortSession } from './helpers/sessions.mjs'

const STORE = pathToFileURL(join(PLUGIN_ROOT, 'lib', 'store.mjs')).href
const STATE_COMMAND = join(PLUGIN_ROOT, 'scripts', 'state.mjs')

/** Long enough for a writer that gives up, far too short for one that waits for ever. */
const LIMIT_MS = 6000

/** Make whatever is at `path` look as old as a lock whose holder died long ago. */
function age(path) {
  const longAgo = new Date(Date.now() - 60_000)
  utimesSync(path, longAgo, longAgo)
}

/** The things that can sit where a lock goes without being one. Each returns what a person would find there afterwards. */
const IN_THE_WAY = {
  'a file': (lock) => {
    writeFileSync(lock, 'not a lock\n')
    return () => readFileSync(lock, 'utf8') === 'not a lock\n'
  },
  'a folder with a file in it': (lock) => {
    mkdirSync(lock)
    writeFileSync(join(lock, 'left-behind.txt'), 'kept\n')
    return () => readFileSync(join(lock, 'left-behind.txt'), 'utf8') === 'kept\n'
  },
  'a link that points nowhere': (lock) => {
    symlinkSync(join(dirname(lock), 'nothing-here'), lock)
    return () => readdirSync(dirname(lock)).includes(basename(lock))
  },
}

/**
 * Write `file` under its lock from a process of its own, as a hook does, and
 * stop that process after `LIMIT_MS`. Returns the run, with `hung` true when
 * it had to be stopped.
 */
function writeUnderLock(file, options = {}) {
  const script = `
    import { withLock, writeJsonAtomic } from ${JSON.stringify(STORE)}
    const [file, options] = process.argv.slice(1)
    try {
      withLock(file, () => writeJsonAtomic(file, { written: true }), JSON.parse(options))
      process.stdout.write('written')
    } catch (error) {
      process.stderr.write(error.message)
      process.exit(1)
    }
  `
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script, file, JSON.stringify(options)], { encoding: 'utf8', timeout: LIMIT_MS })
  return { ...run, hung: run.signal !== null || run.status === null }
}

test('when something that is not a lock sits where a task\'s lock goes, the next write gives up with the reason instead of hanging, and leaves it as it was', (t) => {
  for (const [what, put] of Object.entries(IN_THE_WAY)) {
    const box = sandbox(t)
    const file = join(box.harnessHome, 'receipts', 'shop', '7.json')
    mkdirSync(dirname(file), { recursive: true })
    const untouched = put(`${file}.lock`)
    if (what !== 'a link that points nowhere') age(`${file}.lock`)

    const run = writeUnderLock(file)

    assert.equal(run.hung, false, `${what}: the writer ended by itself within ${LIMIT_MS} ms (signal ${run.signal})`)
    assert.equal(run.status, 1, `${what}: and it failed, since nothing could be written`)
    assert.equal(run.stdout, '', what)
    assert.ok(run.stderr.includes(`${file}.lock`), `${what}: the reason names what is in the way: ${run.stderr}`)
    assert.match(run.stderr, /not a lock/, `${what}: and says it is not a lock`)
    assert.equal(existsSync(file), false, `${what}: nothing was written without the lock`)
    assert.ok(untouched(), `${what}: what was in the way was not removed`)
  }
})

test('a folder with something in it that appears where the lock goes is waited for like a lock, then reported, never waited for without end', (t) => {
  // Only a folder can be a lock, and a folder that is not empty cannot be told
  // from one until it is older than a lock may be. The times are short here so
  // the test does not wait the ten seconds the hooks give a lock.
  const box = sandbox(t)
  const file = join(box.harnessHome, 'receipts', 'shop', '7.json')
  mkdirSync(dirname(file), { recursive: true })
  const untouched = IN_THE_WAY['a folder with a file in it'](`${file}.lock`)

  const started = Date.now()
  const run = writeUnderLock(file, { waitMs: 3000, staleMs: 400 })

  assert.equal(run.hung, false, `the writer ended by itself (signal ${run.signal})`)
  assert.equal(run.status, 1)
  assert.match(run.stderr, /not a lock/)
  assert.ok(Date.now() - started >= 400, 'it was given the time a lock is given before it was judged')
  assert.ok(untouched())
})

test('a lock left behind by a writer that died is still taken over, and the write goes through', (t) => {
  const box = sandbox(t)
  const file = join(box.harnessHome, 'receipts', 'shop', '7.json')
  mkdirSync(`${file}.lock`, { recursive: true })
  age(`${file}.lock`)

  const run = writeUnderLock(file)

  assert.equal(run.hung, false)
  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { written: true })
  assert.equal(existsSync(`${file}.lock`), false, 'and the lock is released afterwards')
})

test('a lock that is held and never released stops a writer after the time it was told to wait, not before and not never', (t) => {
  const box = sandbox(t)
  const file = join(box.harnessHome, 'receipts', 'shop', '7.json')
  mkdirSync(`${file}.lock`, { recursive: true }) // fresh, so it is a held lock and not a stale one

  const started = Date.now()
  const run = writeUnderLock(file, { waitMs: 600, staleMs: 60_000 })

  assert.equal(run.hung, false)
  assert.equal(run.status, 1)
  assert.match(run.stderr, /could not lock .*7\.json within 600 ms/)
  assert.ok(Date.now() - started >= 600)
  assert.equal(existsSync(`${file}.lock`), true, 'a lock that is held is not taken from its holder')
})

test('an agent recording state for a task whose lock is blocked is told so in a sentence within seconds, and its turn is not held', (t) => {
  for (const [what, put] of Object.entries(IN_THE_WAY)) {
    const box = sandbox(t)
    const repo = box.repo('shop', 'feat/10-state-probe')
    const file = join(box.harnessHome, 'state', 'shop', '10.json')
    mkdirSync(dirname(file), { recursive: true })
    put(`${file}.lock`)
    if (what !== 'a link that points nowhere') age(`${file}.lock`)

    const run = spawnSync(process.execPath, [STATE_COMMAND, 'decision', 'Recorded while the lock was blocked'], { cwd: repo, env: box.env, encoding: 'utf8', timeout: LIMIT_MS })

    assert.equal(run.signal, null, `${what}: the command ended by itself within ${LIMIT_MS} ms`)
    assert.equal(run.status, 1, what)
    assert.match(run.stderr, /^Nothing was recorded for issue #10 in shop: /, what)
    assert.match(run.stderr, /not a lock/, what)
    assert.doesNotMatch(run.stderr, /\n\s+at /, `${what}: said in a sentence, not as a stack trace`)
    assert.equal(existsSync(file), false, what)
  }
})

test('a session whose receipt lock is blocked still ends at once, and the reason is in the error log', (t) => {
  for (const [what, put] of Object.entries(IN_THE_WAY)) {
    const box = sandbox(t)
    const repo = box.repo('shop', 'feat/7-receipt-probe')
    const session = shortSession(box, repo, 'feat/7-receipt-probe')
    const file = join(box.harnessHome, 'receipts', 'shop', '7.json')
    mkdirSync(dirname(file), { recursive: true })
    put(`${file}.lock`)
    if (what !== 'a link that points nowhere') age(`${file}.lock`)

    // The hook is started the way Claude Code starts it, with a limit of this test's own.
    const payload = stopPayload({ sessionId: SESSION, transcriptPath: session.paths.main, cwd: repo })
    const stopped = spawnSync(process.execPath, [RECEIPT_HOOK], { input: JSON.stringify(payload), env: box.env, encoding: 'utf8', cwd: repo, timeout: LIMIT_MS })

    assert.equal(stopped.signal, null, `${what}: the hook ended by itself within ${LIMIT_MS} ms`)
    ended(stopped)
    assert.equal(existsSync(file), false, what)
    const [entry] = readFileSync(join(box.harnessHome, 'logs', 'errors.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(entry.hook, 'receipt', what)
    assert.match(entry.error, /not a lock/, what)
  }
})
