#!/usr/bin/env node
/**
 * Tiered Automated Test Framework Runner (#37)
 *
 * Zero-dependency CLI orchestrator for the 4-layer harness, dual-harness
 * parity contracts, core-agents, and sharded full-regression suites.
 *
 * Usage:
 *   node scripts/test-harness.mjs [--tier fast|parity|layer|full]
 *                                 [--layer <name>]
 *                                 [--shard <index>/<total>]
 *                                 [--concurrency <n>]
 *                                 [--timeout-ms <ms>]
 *                                 [--validate-claude | --validate-claude-if-available]
 *                                 [--list]
 *                                 [--json]
 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..')
const HARNESS_TEST_DIR = join(REPO_ROOT, 'plugins', 'harness', 'test')
const CORE_AGENTS_TEST = join(REPO_ROOT, 'scripts', 'test-core-agents.mjs')

const FAST_HARNESS_TESTS = [
  'cross-harness-parity.test.mjs',
  'antigravity-adapter.test.mjs',
  'prompt-brief-eval.test.mjs',
  'context-budget.test.mjs',
  'loop-runner.test.mjs',
  'hold-expansion.test.mjs',
  'plugin.test.mjs',
  'hook.test.mjs',
  'gates-wiring.test.mjs',
  'retry-wiring.test.mjs',
  'rounds-wiring.test.mjs',
  'rules-wiring.test.mjs',
  'runtime-wiring.test.mjs',
  'topics-wiring.test.mjs',
]

const PARITY_HARNESS_TESTS = [
  'cross-harness-parity.test.mjs',
  'antigravity-adapter.test.mjs',
]

function allHarnessTestFiles() {
  return readdirSync(HARNESS_TEST_DIR)
    .filter((f) => f.endsWith('.test.mjs'))
    .sort()
    .map((f) => join(HARNESS_TEST_DIR, f))
}

function harnessTestsMatching(predicate) {
  return allHarnessTestFiles().filter((abs) => predicate(abs.split('/').pop()))
}

const LAYER_RESOLVERS = {
  harness: () => [
    ...FAST_HARNESS_TESTS.map((f) => join(HARNESS_TEST_DIR, f)),
  ],
  antigravity: () => PARITY_HARNESS_TESTS.map((f) => join(HARNESS_TEST_DIR, f)),
  prompt: () => [join(HARNESS_TEST_DIR, 'prompt-brief-eval.test.mjs')],
  context: () => [join(HARNESS_TEST_DIR, 'context-budget.test.mjs')],
  loop: () => [join(HARNESS_TEST_DIR, 'loop-runner.test.mjs')],
  'core-agents': () => [CORE_AGENTS_TEST],
  gates: () => harnessTestsMatching((f) => f.startsWith('gates')),
  graph: () => harnessTestsMatching((f) => f.startsWith('graph')),
  check: () => harnessTestsMatching((f) => f.startsWith('check-') || f === 'hold-expansion.test.mjs'),
  checkout: () => harnessTestsMatching((f) => f.startsWith('checkout-')),
  state: () => harnessTestsMatching((f) => f.startsWith('state')),
  receipt: () => harnessTestsMatching((f) => f.startsWith('receipt') || f === 'filing-letter-case.test.mjs' || f === 'task.test.mjs'),
  retry: () => harnessTestsMatching((f) => f.startsWith('retry')),
  rounds: () => harnessTestsMatching((f) => f.startsWith('rounds')),
  lessons: () => harnessTestsMatching((f) => f.startsWith('lessons')),
  rules: () => harnessTestsMatching((f) => f.startsWith('rules')),
  topics: () => harnessTestsMatching((f) => f.startsWith('topics')),
  lock: () => harnessTestsMatching((f) => f.startsWith('lock')),
  runtime: () => harnessTestsMatching((f) => f.startsWith('runtime')),
}

function usage() {
  console.log(`Tiered Harness Test Runner

Usage:
  node scripts/test-harness.mjs [options]

Options:
  --tier <fast|parity|layer|full>  Test tier to execute (default: fast)
  --layer <name>                   Layer name when --tier layer is selected
                                   (${Object.keys(LAYER_RESOLVERS).join(', ')})
  --shard <index>/<total>          Deterministic 1-based slice for parallel CI (e.g. 1/4)
  --concurrency <n>                Max parallel test file processes (default: 4)
  --timeout-ms <ms>                Per-file timeout in milliseconds (default: 120000)
  --validate-claude                Also run 'claude plugin validate' on plugins & marketplace
  --validate-claude-if-available   Run 'claude plugin validate' if 'claude' is on PATH
  --list                           Print resolved test files without executing them
  --json                           Emit machine-readable JSON report
  -h, --help                       Show this help
`)
}

function parseArgs(argv) {
  const opts = {
    tier: 'fast',
    layer: null,
    shard: null,
    concurrency: 4,
    timeoutMs: 120_000,
    validateClaude: false,
    validateClaudeIfAvailable: false,
    list: false,
    json: false,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      usage()
      process.exit(0)
    } else if (arg === '--tier') {
      opts.tier = argv[++i] ?? ''
      if (opts.tier === 'layer' && argv[i + 1] && !argv[i + 1].startsWith('-')) {
        opts.layer = argv[++i]
      }
    } else if (arg === '--layer') {
      opts.layer = argv[++i] ?? ''
      opts.tier = 'layer'
    } else if (arg === '--shard') {
      opts.shard = argv[++i] ?? ''
    } else if (arg === '--concurrency') {
      opts.concurrency = Number(argv[++i])
    } else if (arg === '--timeout-ms') {
      opts.timeoutMs = Number(argv[++i])
    } else if (arg === '--validate-claude') {
      opts.validateClaude = true
    } else if (arg === '--validate-claude-if-available') {
      opts.validateClaudeIfAvailable = true
    } else if (arg === '--list') {
      opts.list = true
    } else if (arg === '--json') {
      opts.json = true
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  if (!['fast', 'parity', 'layer', 'full'].includes(opts.tier)) {
    throw new Error(`Unknown tier "${opts.tier}". Expected one of: fast, parity, layer, full`)
  }
  if (opts.tier === 'layer') {
    if (!opts.layer || !Object.hasOwn(LAYER_RESOLVERS, opts.layer)) {
      throw new Error(
        `Unknown or missing layer "${opts.layer ?? ''}". Expected one of: ${Object.keys(LAYER_RESOLVERS).join(', ')}`,
      )
    }
  }
  if (!Number.isInteger(opts.concurrency) || opts.concurrency < 1 || opts.concurrency > 32) {
    throw new Error(`Invalid --concurrency "${opts.concurrency}". Must be an integer between 1 and 32.`)
  }
  if (!Number.isInteger(opts.timeoutMs) || opts.timeoutMs < 1000) {
    throw new Error(`Invalid --timeout-ms "${opts.timeoutMs}". Must be >= 1000.`)
  }
  if (opts.shard !== null) {
    const match = /^(\d+)\/(\d+)$/.exec(opts.shard)
    if (!match) {
      throw new Error(`Invalid --shard "${opts.shard}". Expected format <index>/<total>, e.g. 1/4.`)
    }
    const index = Number(match[1])
    const total = Number(match[2])
    if (total < 1 || index < 1 || index > total) {
      throw new Error(`Invalid --shard "${opts.shard}". Index must be between 1 and total.`)
    }
    opts.shardParsed = { index, total }
  }

  return opts
}

function resolveFiles(opts) {
  let files = []
  if (opts.tier === 'fast') {
    files = [
      CORE_AGENTS_TEST,
      ...FAST_HARNESS_TESTS.map((f) => join(HARNESS_TEST_DIR, f)),
    ]
  } else if (opts.tier === 'parity') {
    files = PARITY_HARNESS_TESTS.map((f) => join(HARNESS_TEST_DIR, f))
  } else if (opts.tier === 'layer') {
    files = LAYER_RESOLVERS[opts.layer]()
  } else if (opts.tier === 'full') {
    files = [CORE_AGENTS_TEST, ...allHarnessTestFiles()]
  }

  // Deduplicate & verify every resolved file exists on disk
  const unique = [...new Set(files)]
  for (const file of unique) {
    if (!existsSync(file)) {
      throw new Error(`Resolved test file does not exist: ${relative(REPO_ROOT, file)}`)
    }
  }

  if (opts.shardParsed) {
    const { index, total } = opts.shardParsed
    // Round-robin distribution balances heavy/light alphabetical groups across shards
    return unique.filter((_, idx) => idx % total === index - 1)
  }
  return unique
}

function parseTapCounts(output) {
  const passMatch = /^# pass (\d+)/m.exec(output)
  const failMatch = /^# fail (\d+)/m.exec(output)
  const testsMatch = /^# tests (\d+)/m.exec(output)
  return {
    tests: testsMatch ? Number(testsMatch[1]) : null,
    pass: passMatch ? Number(passMatch[1]) : null,
    fail: failMatch ? Number(failMatch[1]) : null,
  }
}

function runTestFile(file, timeoutMs) {
  return new Promise((resolveRun) => {
    const started = Date.now()
    const rel = relative(REPO_ROOT, file)
    const childEnv = { ...process.env }
    delete childEnv.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, ['--test', '--test-reporter=tap', file], {
      cwd: REPO_ROOT,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    let timedOut = false

    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)

    child.on('close', (code, signal) => {
      clearTimeout(timer)
      const durationMs = Date.now() - started
      const counts = parseTapCounts(stdout)
      const ok = !timedOut && code === 0
      resolveRun({
        file: rel,
        ok,
        code,
        signal,
        timedOut,
        durationMs,
        tests: counts.tests,
        pass: counts.pass,
        fail: counts.fail,
        output: ok ? '' : `${stdout}\n${stderr}`.trim(),
      })
    })
  })
}

async function runPool(files, concurrency, timeoutMs) {
  const results = new Array(files.length)
  let nextIdx = 0

  async function worker() {
    while (true) {
      const current = nextIdx++
      if (current >= files.length) return
      results[current] = await runTestFile(files[current], timeoutMs)
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, files.length) }, () => worker())
  await Promise.all(workers)
  return results
}

function runClaudeValidations(strict) {
  const targets = ['plugins/harness', 'plugins/core-agents', '.']
  const which = spawnSync('claude', ['--version'], { cwd: REPO_ROOT, encoding: 'utf8' })
  if (which.status !== 0) {
    if (strict) {
      return targets.map((target) => ({
        target,
        ok: false,
        skipped: false,
        durationMs: 0,
        output: 'claude CLI not found on PATH (required by --validate-claude)',
      }))
    }
    return targets.map((target) => ({
      target,
      ok: true,
      skipped: true,
      durationMs: 0,
      output: 'claude CLI not available; skipped',
    }))
  }

  return targets.map((target) => {
    const started = Date.now()
    const res = spawnSync('claude', ['plugin', 'validate', target], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    })
    return {
      target,
      ok: res.status === 0,
      skipped: false,
      durationMs: Date.now() - started,
      output: `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim(),
    }
  })
}

function formatDuration(ms) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`
}

async function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(`Error: ${err.message}`)
    process.exit(2)
  }

  const files = resolveFiles(opts)
  if (opts.list) {
    const relFiles = files.map((f) => relative(REPO_ROOT, f))
    if (opts.json) {
      console.log(JSON.stringify({
        tier: opts.tier,
        layer: opts.layer,
        shard: opts.shard,
        count: relFiles.length,
        files: relFiles,
      }, null, 2))
    } else {
      for (const f of relFiles) console.log(f)
    }
    process.exit(0)
  }

  const started = Date.now()
  const suites = await runPool(files, opts.concurrency, opts.timeoutMs)
  const validations = (opts.validateClaude || opts.validateClaudeIfAvailable)
    ? runClaudeValidations(opts.validateClaude)
    : []
  const durationMs = Date.now() - started

  const passedSuites = suites.filter((s) => s.ok).length
  const failedSuites = suites.filter((s) => !s.ok).length
  const failedValidations = validations.filter((v) => !v.ok).length
  const totalTests = suites.reduce((acc, s) => acc + (s.tests ?? 0), 0)
  const totalPassedTests = suites.reduce((acc, s) => acc + (s.pass ?? 0), 0)
  const allOk = failedSuites === 0 && failedValidations === 0

  const report = {
    tier: opts.tier,
    layer: opts.layer,
    shard: opts.shard,
    ok: allOk,
    durationMs,
    suitesTotal: suites.length,
    suitesPassed: passedSuites,
    suitesFailed: failedSuites,
    testsTotal: totalTests,
    testsPassed: totalPassedTests,
    suites: suites.map(({ output, ...rest }) => (rest.ok ? rest : { ...rest, output })),
    validations,
  }

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    const label = [
      `tier=${opts.tier}`,
      opts.layer ? `layer=${opts.layer}` : null,
      opts.shard ? `shard=${opts.shard}` : null,
    ].filter(Boolean).join(' ')
    console.log(`\nHarness Test Runner (${label}) — ${suites.length} suite(s), concurrency=${opts.concurrency}\n`)

    for (const s of suites) {
      const badge = s.ok ? 'PASS' : s.timedOut ? 'TIMEOUT' : 'FAIL'
      const counts = s.tests !== null ? ` (${s.pass ?? 0}/${s.tests})` : ''
      console.log(`  [${badge}] ${s.file}${counts}  ${formatDuration(s.durationMs)}`)
    }

    if (validations.length > 0) {
      console.log('\nClaude Plugin Manifest Validation:')
      for (const v of validations) {
        const badge = v.skipped ? 'SKIP' : v.ok ? 'PASS' : 'FAIL'
        console.log(`  [${badge}] claude plugin validate ${v.target}  ${formatDuration(v.durationMs)}`)
      }
    }

    const failures = suites.filter((s) => !s.ok)
    if (failures.length > 0) {
      console.log('\n--- Failure Details ---')
      for (const f of failures) {
        console.log(`\n### ${f.file} (${f.timedOut ? 'timed out' : `exit ${f.code}`})\n${f.output}`)
      }
    }
    const valFailures = validations.filter((v) => !v.ok)
    if (valFailures.length > 0) {
      console.log('\n--- Validation Failure Details ---')
      for (const v of valFailures) {
        console.log(`\n### ${v.target}\n${v.output}`)
      }
    }

    console.log(
      `\nSummary: ${passedSuites}/${suites.length} suites passed` +
      (totalTests > 0 ? ` (${totalPassedTests}/${totalTests} test cases)` : '') +
      (validations.length > 0 ? `, ${validations.filter((v) => v.ok && !v.skipped).length}/${validations.length} manifests validated` : '') +
      ` in ${formatDuration(durationMs)}.`,
    )
  }

  process.exit(allOk ? 0 : 1)
}

main()
