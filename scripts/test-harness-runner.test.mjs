import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..')
const RUNNER = join(REPO_ROOT, 'scripts', 'test-harness.mjs')

function runRunner(args) {
  return spawnSync(process.execPath, [RUNNER, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 60_000,
  })
}

test('test-harness --list --tier fast --json resolves all core fast suites cleanly', () => {
  const res = runRunner(['--list', '--tier', 'fast', '--json'])
  assert.equal(res.status, 0, res.stderr)
  const data = JSON.parse(res.stdout)
  assert.equal(data.tier, 'fast')
  assert.ok(data.files.includes('scripts/test-core-agents.mjs'))
  assert.ok(data.files.includes('plugins/harness/test/cross-harness-parity.test.mjs'))
  assert.ok(data.files.includes('plugins/harness/test/context-budget.test.mjs'))
  assert.ok(data.files.includes('plugins/harness/test/loop-runner.test.mjs'))
  assert.ok(data.files.includes('plugins/harness/test/prompt-brief-eval.test.mjs'))
})

test('test-harness --list --tier full --shard 1/4..4/4 partitions full suite disjointly and exhaustively', () => {
  const fullRes = runRunner(['--list', '--tier', 'full', '--json'])
  assert.equal(fullRes.status, 0, fullRes.stderr)
  const full = JSON.parse(fullRes.stdout)
  assert.ok(full.count >= 100, `expected full regression suite >= 100 files, got ${full.count}`)

  const seen = new Set()
  let totalSharded = 0
  for (let i = 1; i <= 4; i++) {
    const res = runRunner(['--list', '--tier', 'full', '--shard', `${i}/4`, '--json'])
    assert.equal(res.status, 0, res.stderr)
    const shard = JSON.parse(res.stdout)
    assert.ok(shard.count > 0)
    for (const file of shard.files) {
      assert.equal(seen.has(file), false, `duplicate file across shards: ${file}`)
      seen.add(file)
    }
    totalSharded += shard.count
  }

  assert.equal(totalSharded, full.count)
  assert.deepEqual([...seen].sort(), [...full.files].sort())
})

test('test-harness --tier parity --json runs live and passes', () => {
  const res = runRunner(['--tier', 'parity', '--json'])
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`)
  const report = JSON.parse(res.stdout)
  assert.equal(report.ok, true)
  assert.equal(report.suitesFailed, 0)
  assert.equal(report.suitesTotal, 2)
  assert.ok(report.testsTotal >= 14)
})

test('test-harness --tier layer loop --json runs targeted layer and passes', () => {
  const res = runRunner(['--tier', 'layer', 'loop', '--json'])
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`)
  const report = JSON.parse(res.stdout)
  assert.equal(report.ok, true)
  assert.equal(report.layer, 'loop')
  assert.equal(report.suitesTotal, 1)
})

test('test-harness rejects unknown tier and malformed shard with exit code 2', () => {
  const badTier = runRunner(['--tier', 'bogus'])
  assert.equal(badTier.status, 2)
  assert.match(badTier.stderr, /Unknown tier/i)

  const badShard = runRunner(['--tier', 'full', '--shard', '5/4'])
  assert.equal(badShard.status, 2)
  assert.match(badShard.stderr, /Invalid --shard/i)
})
