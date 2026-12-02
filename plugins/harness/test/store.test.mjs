/**
 * #7 · [Task] Every finished task leaves a receipt of how it was produced.
 *
 * The lock every write of a receipt and of a state goes through. A lock is a
 * folder beside the file that holds one record of the process that owns it.
 * These tests put other things where the lock goes and run the real writers
 * as the child processes Claude Code and an agent start, each with a time
 * limit: a writer that is still running when the limit is reached has hung,
 * which is the defect.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PLUGIN_ROOT, RECEIPT_HOOK, sandbox, stopPayload } from './helpers/sandbox.mjs'
import { SESSION, ended, shortSession } from './helpers/sessions.mjs'
import { callTool } from './helpers/state-server.mjs'

const STORE = pathToFileURL(join(PLUGIN_ROOT, 'lib', 'store.mjs')).href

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

test('a folder holding something other than an owner record, appearing where the lock goes, is reported at once, however new it is', (t) => {
  // A lock arrives whole, with its owner record already in it, so a folder
  // that holds anything else was never a lock and there is nothing to wait for.
  const box = sandbox(t)
  const file = join(box.harnessHome, 'receipts', 'shop', '7.json')
  mkdirSync(dirname(file), { recursive: true })
  const untouched = IN_THE_WAY['a folder with a file in it'](`${file}.lock`)

  const started = Date.now()
  const run = writeUnderLock(file, { waitMs: 3000, staleMs: 2000 })

  assert.equal(run.hung, false, `the writer ended by itself (signal ${run.signal})`)
  assert.equal(run.status, 1)
  assert.match(run.stderr, /not a lock/)
  assert.ok(Date.now() - started < 1500, 'it was not waited for')
  assert.ok(untouched())
})

test('a lock folder with no owner record, left long ago, is taken over, and the write goes through', (t) => {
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

test('a lock that is never released stops a writer after the time it was told to wait, not before and not never', (t) => {
  const box = sandbox(t)
  const file = join(box.harnessHome, 'receipts', 'shop', '7.json')
  mkdirSync(`${file}.lock`, { recursive: true }) // new, and told below that it may be left a minute, so it is not taken over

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

    // Recorded through the tool, as an agent does: ruling 1 of 2026-11-11
    // removed the command's recording subcommands.
    const started = Date.now()
    const run = callTool(box, repo, 'record', { kind: 'decision', text: 'Recorded while the lock was blocked' })

    assert.ok(Date.now() - started < LIMIT_MS, `${what}: the call ended by itself within ${LIMIT_MS} ms`)
    assert.equal(run.isError, true, what)
    assert.match(run.text, /^Nothing was recorded for issue #10 \(its title is not known: no state is recorded for it yet\) in shop: /, what)
    assert.match(run.text, /not a lock/, what)
    assert.doesNotMatch(run.text, /\n\s+at /, `${what}: said in a sentence, not as a stack trace`)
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

/**
 * Bear's ruling of 2026-11-11 on how long a lock is left: one whose owning
 * process is gone is taken over at once, one whose owner cannot be checked
 * after about two seconds, and a writer that is alive is never robbed.
 */

/** Add one to the count kept in `file`, under its lock, from a process of its own. */
function addOne(file, options = {}) {
  const script = `
    import { readJson, withLock, writeJsonAtomic } from ${JSON.stringify(STORE)}
    const [file, options] = process.argv.slice(1)
    try {
      withLock(file, () => writeJsonAtomic(file, { count: (readJson(file)?.count ?? 0) + 1 }), JSON.parse(options))
    } catch (error) {
      process.stderr.write(error.message)
      process.exit(1)
    }
  `
  const started = Date.now()
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script, file, JSON.stringify(options)], { encoding: 'utf8', timeout: LIMIT_MS })
  return { ...run, hung: run.signal !== null || run.status === null, tookMs: Date.now() - started }
}

/**
 * Start a process that takes the lock of `file`, reads the count, keeps the
 * lock for `holdMs` (or for ever) and then adds one. `held` resolves once it
 * has the lock, `ended` when the process is gone.
 */
function holder(file, holdMs = 'forever') {
  const script = `
    import { writeSync } from 'node:fs'
    import { readJson, withLock, writeJsonAtomic } from ${JSON.stringify(STORE)}
    const [file, holdMs] = process.argv.slice(1)
    const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    withLock(file, () => {
      const count = readJson(file)?.count ?? 0
      writeSync(1, 'held\\n')
      if (holdMs === 'forever') for (;;) sleep(1000)
      sleep(Number(holdMs))
      writeJsonAtomic(file, { count: count + 1 })
    })
  `
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, file, String(holdMs)], { stdio: ['ignore', 'pipe', 'inherit'] })
  const ended = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })))
  const held = new Promise((resolve, reject) => {
    child.stdout.once('data', resolve)
    ended.then(() => reject(new Error('the holder ended before it held the lock')))
  })
  return { child, held, ended }
}

const lockedFile = (box) => {
  const file = join(box.harnessHome, 'receipts', 'shop', '7.json')
  mkdirSync(dirname(file), { recursive: true })
  return file
}

test('a lock left by a writer whose process is gone is taken over at once, so the next write does not wait', async (t) => {
  const box = sandbox(t)
  const file = lockedFile(box)
  const dead = holder(file)
  await dead.held
  dead.child.kill('SIGKILL') // the writer dies holding the lock, as a hook does when its session is closed on it
  await dead.ended
  assert.equal(existsSync(`${file}.lock`), true, 'the lock was left behind')

  const next = addOne(file, { waitMs: 1500 })

  assert.equal(next.hung, false)
  assert.equal(next.status, 0, `the next writer got the lock: ${next.stderr}`)
  assert.ok(next.tookMs < 1000, `and did not wait for it (${next.tookMs} ms)`)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { count: 1 })
  assert.deepEqual(readdirSync(dirname(file)), ['7.json'], 'nothing is left beside the file')
})

test('a lock whose owner cannot be told is taken over after about two seconds, not before and not after ten', (t) => {
  const box = sandbox(t)
  const file = lockedFile(box)
  mkdirSync(`${file}.lock`) // a lock folder that says nothing about who holds it
  const made = Date.now()

  const early = addOne(file, { waitMs: 800 })
  assert.equal(early.status, 1, 'it is not taken over while it may still be held')
  assert.match(early.stderr, /could not lock .*7\.json within 800 ms/)
  assert.equal(existsSync(`${file}.lock`), true)

  const later = addOne(file) // the limits a hook runs with
  assert.equal(later.hung, false, `the writer did not wait the ${LIMIT_MS} ms this test allows`)
  assert.equal(later.status, 0, later.stderr)
  assert.ok(Date.now() - made >= 1900, 'it was left for about two seconds first')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { count: 1 })
})

test('a lock that names an owner on another machine cannot be checked, so it is left for its time and then taken over', (t) => {
  const box = sandbox(t)
  const file = lockedFile(box)
  mkdirSync(`${file}.lock`)
  // Process 1 is always running here, but this lock says it was taken on another machine.
  writeFileSync(join(`${file}.lock`, 'owner-1-0123456789ab'), JSON.stringify({ pid: 1, host: 'another-machine.invalid' }))

  const run = addOne(file, { waitMs: 4000, staleMs: 500 })

  assert.equal(run.status, 0, run.stderr)
  assert.ok(run.tookMs >= 400, `it was left for its time first (${run.tookMs} ms)`)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { count: 1 })
  assert.deepEqual(readdirSync(dirname(file)), ['7.json'])
})

test('a writer that is alive and slow is never robbed of its lock, however long it holds it', async (t) => {
  const box = sandbox(t)
  const file = lockedFile(box)
  // The first writer reads the count, keeps the lock for a second and a half,
  // and then adds one. The second is told a lock may be taken over after 300 ms.
  const slow = holder(file, 1500)
  await slow.held

  const second = addOne(file, { waitMs: 5000, staleMs: 300 })
  assert.deepEqual(await slow.ended, { code: 0, signal: null })

  assert.equal(second.status, 0, second.stderr)
  assert.ok(second.tookMs >= 1000, `the second writer waited for the first (${second.tookMs} ms)`)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { count: 2 }, 'both additions are there: the first writer was not written over')
  assert.deepEqual(readdirSync(dirname(file)), ['7.json'])
})

test('a writer that gives up on a lock another process holds says which process, so a person can look at it', async (t) => {
  const box = sandbox(t)
  const file = lockedFile(box)
  const busy = holder(file)
  t.after(() => busy.child.kill('SIGKILL'))
  await busy.held

  const run = addOne(file, { waitMs: 500 })

  assert.equal(run.status, 1)
  assert.match(run.stderr, /could not lock .*7\.json within 500 ms/)
  assert.ok(run.stderr.includes(`process ${busy.child.pid}`), `the reason names the holder: ${run.stderr}`)
  assert.match(run.stderr, /still running/)
  assert.equal(existsSync(file), false)
})

/** When process `pid` started, as `ps` tells it: the question the lock asks, put here by other means than the lock's own code. */
const startedAt = (pid) => spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }).stdout.trim().replace(/\s+/g, ' ')

test('the owner record of a lock says which process took it and when that process started', async (t) => {
  // Ruling of 2026-11-11: a lock's owner record carries the process's start time as well as its id.
  const box = sandbox(t)
  const file = lockedFile(box)
  const busy = holder(file)
  t.after(() => busy.child.kill('SIGKILL'))
  await busy.held

  const [record] = readdirSync(`${file}.lock`)
  const owner = JSON.parse(readFileSync(join(`${file}.lock`, record), 'utf8'))
  assert.equal(owner.pid, busy.child.pid)
  assert.equal(owner.host, hostname())
  assert.match(startedAt(busy.child.pid), /\d{2}:\d{2}:\d{2} \d{4}$/, 'this machine can say when a process started')
  assert.equal(owner.started_at, startedAt(busy.child.pid), 'the record says when its process started')
  assert.deepEqual(Object.keys(owner), ['pid', 'host', 'started_at', 'taken_at'])
})

test('a lock whose process number now belongs to another process is taken over at once: the number is alive, but it started at another time than the lock says', async (t) => {
  // Ruling of 2026-11-11: a lock is taken for dead when the id is alive but
  // its start time differs. No age limit is added.
  const box = sandbox(t)
  const file = lockedFile(box)
  // A process that runs for the whole test and never took the lock. It stands
  // for the process that was given the number of a writer that died holding it.
  const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  t.after(() => bystander.kill('SIGKILL'))
  const leftBy = (startedAtSaid) => {
    mkdirSync(`${file}.lock`)
    writeFileSync(join(`${file}.lock`, `owner-${bystander.pid}-0123456789ab`), `${JSON.stringify({ pid: bystander.pid, host: hostname(), ...startedAtSaid, taken_at: new Date().toISOString() })}\n`)
  }

  leftBy({ started_at: 'Thu Jan 1 00:00:00 1970' })
  const next = addOne(file, { waitMs: 1500 })
  assert.equal(next.hung, false)
  assert.equal(next.status, 0, `the next writer got the lock: ${next.stderr}`)
  assert.ok(next.tookMs < 1000, `and did not wait for it (${next.tookMs} ms)`)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { count: 1 })
  assert.deepEqual(readdirSync(dirname(file)), ['7.json'], 'nothing is left beside the file')

  // The same number with the start time it really has is its owner, and is never robbed.
  leftBy({ started_at: startedAt(bystander.pid) })
  const kept = addOne(file, { waitMs: 600, staleMs: 100 })
  assert.equal(kept.status, 1, 'a lock whose owner is the process the lock says is left alone')
  assert.ok(kept.stderr.includes(`process ${bystander.pid}`) && /still running/.test(kept.stderr), kept.stderr)

  // A record that does not say when its owner started, as one written before this did, is judged by the number alone.
  writeFileSync(join(`${file}.lock`, `owner-${bystander.pid}-0123456789ab`), `${JSON.stringify({ pid: bystander.pid, host: hostname() })}\n`)
  const unsaid = addOne(file, { waitMs: 600, staleMs: 100 })
  assert.equal(unsaid.status, 1, 'with nothing to compare, a running process keeps its lock')
  assert.match(unsaid.stderr, /still running/)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { count: 1 })
})

test('twenty writers started together each add to the same file, and not one addition is lost', async (t) => {
  const box = sandbox(t)
  const file = lockedFile(box)
  const writer = `
    import { readJson, withLock, writeJsonAtomic } from ${JSON.stringify(STORE)}
    const [file, startAt] = process.argv.slice(1)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, Number(startAt) - Date.now()))
    for (let i = 0; i < 10; i++) withLock(file, () => writeJsonAtomic(file, { count: (readJson(file)?.count ?? 0) + 1 }))
  `
  const startAt = String(Date.now() + 1000)
  const codes = await Promise.all(
    Array.from({ length: 20 }, () => new Promise((resolve) => spawn(process.execPath, ['--input-type=module', '-e', writer, file, startAt], { stdio: 'ignore' }).on('close', resolve))),
  )

  assert.deepEqual(codes, Array(20).fill(0), 'every writer got the lock each time it asked')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { count: 200 })
  assert.deepEqual(readdirSync(dirname(file)), ['7.json'], 'no lock and no temporary file is left beside it')
})

test('a lock left by a writer that is gone, which cannot be removed, neither holds the next writer nor makes it spin: it gives up at once, says which lock could not be removed and what to do, and a session\'s stop writes that to the error log', async (t) => {
  // Receipts, state and the retry records are all written through this lock.
  // A left-over lock is taken over by removing it. Where that cannot be done,
  // trying again changes nothing: the writer has to stop, well inside the time
  // it was told to wait, and leave a reason a person can act on.
  const cannotBeRemoved = {
    // The lock folder lets nothing in it be removed. (An account that may do anything is not stopped by that, so this one is left out for it.)
    ...(process.getuid?.() === 0 ? {} : {
      'a lock folder that is read-only': async (file) => {
        const dead = holder(file)
        await dead.held
        dead.child.kill('SIGKILL')
        await dead.ended
        chmodSync(`${file}.lock`, 0o500)
        // Given back before the sandbox is cleared away, which could not remove it either.
        return () => chmodSync(`${file}.lock`, 0o700)
      },
    }),
    // What is named like an owner record is a folder: it cannot be read as one, and cannot be removed as a file.
    'an owner record that is a folder': async (file) => {
      mkdirSync(join(`${file}.lock`, 'owner-999999-0123456789ab'), { recursive: true })
      age(`${file}.lock`)
      return () => {}
    },
  }

  for (const [what, leave] of Object.entries(cannotBeRemoved)) {
    const box = sandbox(t)
    const file = lockedFile(box)
    const giveBack = await leave(file)
    try {
      check(what, box, file)
    } finally {
      giveBack()
    }
  }
})

/** What the next writer, and then the stop of a session, do about the lock of `file` that cannot be removed. */
function check(what, box, file) {
  const before = readdirSync(`${file}.lock`)

  const next = addOne(file, { waitMs: 4000 })

  assert.equal(next.hung, false, `${what}: the writer ended by itself (signal ${next.signal})`)
  assert.equal(next.status, 1, `${what}: and it failed, since nothing could be written`)
  assert.ok(next.tookMs < 2000, `${what}: at once, not after trying for all the time it was given (${next.tookMs} ms of 4000)`)
  assert.ok(next.stderr.startsWith(`could not lock ${file}: `), `${what}: the reason is a sentence about the lock, not the system's own error: ${next.stderr}`)
  assert.ok(next.stderr.includes(`${file}.lock`), `${what}: it names the lock: ${next.stderr}`)
  assert.match(next.stderr, /could not be removed \(E[A-Z]+: /, `${what}: says it could not be removed, and why: ${next.stderr}`)
  assert.match(next.stderr, /Remove it, and the next write goes through\./, `${what}: and what to do: ${next.stderr}`)
  assert.equal(existsSync(file), false, `${what}: nothing was written without the lock`)
  assert.deepEqual(readdirSync(`${file}.lock`), before, `${what}: the lock is left as it was`)
  assert.deepEqual(readdirSync(dirname(file)), ['7.json.lock'], `${what}: and the writer left nothing of its own beside it`)

  // The same lock, met by the stop of a session.
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const session = shortSession(box, repo, 'feat/7-receipt-probe')
  const payload = stopPayload({ sessionId: SESSION, transcriptPath: session.paths.main, cwd: repo })
  const stopped = spawnSync(process.execPath, [RECEIPT_HOOK], { input: JSON.stringify(payload), env: box.env, encoding: 'utf8', cwd: repo, timeout: LIMIT_MS })
  assert.equal(stopped.signal, null, `${what}: the hook ended by itself within ${LIMIT_MS} ms`)
  ended(stopped)
  assert.equal(existsSync(file), false, what)
  const log = readFileSync(join(box.harnessHome, 'logs', 'errors.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.equal(log.length, 1, `${what}: one line in the error log`)
  assert.equal(log[0].hook, 'receipt', what)
  assert.ok(log[0].error.startsWith(`could not lock ${file}: `) && /could not be removed/.test(log[0].error), `${what}: and it says the lock could not be removed: ${log[0].error}`)
}
