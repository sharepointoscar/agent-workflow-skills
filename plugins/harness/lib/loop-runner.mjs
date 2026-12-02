/**
 * #25 · Dual-harness fresh-pass Loop runner (Claude Code & Google Antigravity).
 *
 * Repeats fresh headless sessions until the declared objective check exits 0
 * or a deterministic breaker stops the run. Every Claude pass loads the harness
 * plugin explicitly (`--plugin-dir`, satisfying #22); Antigravity passes run
 * with `--mode auto --sandbox`. Human approval holds immediately stop the loop
 * and hand control to a person rather than attempting workarounds.
 */

import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { harnessHome } from './home.mjs'
import {
  DEFAULT_LIMITS,
  checkBreakers,
  extractPassMetrics,
  hitApprovalGate,
  trackRepeatedCalls,
} from './loop-breakers.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const HARNESS_ROOT = resolve(HERE, '..')

/** Build exact argv for a guarded headless pass on either `claude` or `agy`. */
export function buildPassCommand({ harness = 'claude', prompt, harnessRoot = HARNESS_ROOT, timeoutSec = 600 }) {
  if (harness === 'claude') {
    return {
      bin: 'claude',
      args: [
        '-p',
        prompt,
        '--output-format',
        'json',
        '--plugin-dir',
        harnessRoot,
      ],
    }
  }
  if (harness === 'agy') {
    return {
      bin: 'agy',
      args: [
        '-p',
        prompt,
        '--output-format',
        'json',
        '--mode',
        'auto',
        '--sandbox',
        '--print-timeout',
        `${timeoutSec}s`,
      ],
    }
  }
  throw new Error(`Unsupported harness "${harness}". Expected "claude" or "agy".`)
}

/** Compose the fresh-pass prompt carrying the goal, objective check, and prior-pass feedback. */
export function buildPassPrompt({ goal, checkCmd, passNumber, maxPasses, previousPass }) {
  const parts = [
    `Loop Pass ${passNumber}${maxPasses ? ` of ${maxPasses}` : ''} (fresh context window).`,
    '',
    '## Goal',
    goal,
    '',
    '## Objective Done Check',
    `The run finishes only when this exact command exits 0:\n\`${checkCmd}\``,
    '',
    '## Rules',
    '- Make focused changes toward the goal, run the objective check, and verify real output.',
    '- Never weaken tests, bypass harness approval gates, or claim done without passing the check.',
  ]

  if (previousPass) {
    parts.push(
      '',
      '## Previous Pass Results',
      `- Pass ${previousPass.pass}: check exited ${previousPass.check.exitCode}`,
    )
    if (previousPass.summary) {
      parts.push(`- Prior summary: ${previousPass.summary.slice(0, 800)}`)
    }
    if (previousPass.check.output) {
      parts.push(
        '- Prior check failure output (tail):',
        '```text',
        previousPass.check.output.slice(-1600),
        '```',
      )
    }
  }

  return parts.join('\n')
}

function defaultTreeFingerprint(cwd) {
  const res = spawnSync('git', ['-C', cwd, 'status', '--porcelain'], {
    encoding: 'utf8',
    timeout: 5000,
  })
  const diff = spawnSync('git', ['-C', cwd, 'diff', 'HEAD'], {
    encoding: 'utf8',
    timeout: 5000,
  })
  return createHash('sha256')
    .update((res.stdout || '') + '\0' + (diff.stdout || ''))
    .digest('hex')
    .slice(0, 16)
}

function defaultExecCheck(checkCmd, cwd) {
  const res = spawnSync('/bin/sh', ['-c', checkCmd], {
    cwd,
    encoding: 'utf8',
    timeout: 180_000,
  })
  const output = `${res.stdout || ''}${res.stderr || ''}`.trim()
  return {
    exitCode: typeof res.status === 'number' ? res.status : 1,
    output,
  }
}

function defaultExecPass({ harness, prompt, cwd, harnessRoot, timeoutSec }) {
  const { bin, args } = buildPassCommand({ harness, prompt, harnessRoot, timeoutSec })
  const res = spawnSync(bin, args, {
    cwd,
    encoding: 'utf8',
    timeout: (timeoutSec + 30) * 1000,
  })
  const raw = `${res.stdout || ''}`.trim()
  let parsed = null
  try {
    parsed = raw ? JSON.parse(raw) : null
  } catch {
    parsed = null
  }
  const text =
    (typeof parsed?.result === 'string' && parsed.result) ||
    (typeof parsed?.text === 'string' && parsed.text) ||
    raw ||
    `${res.stderr || ''}`.trim()
  return {
    exitCode: typeof res.status === 'number' ? res.status : 1,
    text,
    usage: parsed?.usage ?? null,
    turns: parsed?.num_turns ?? parsed?.turns ?? 1,
    toolCalls: parsed?.tool_calls ?? 0,
    calls: Array.isArray(parsed?.calls) ? parsed.calls : [],
    transcriptEntries: Array.isArray(parsed?.transcriptEntries) ? parsed.transcriptEntries : undefined,
  }
}

/** Persist a loop run record under `<harnessHome>/loops/<runId>.json`. */
function saveRunRecord(homeDir, record) {
  const dir = join(homeDir, 'loops')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${record.runId}.json`)
  writeFileSync(file, JSON.stringify(record, null, 2) + '\n', 'utf8')
  return file
}

/**
 * Run the fresh-pass loop until `checkCmd` passes or a breaker trips.
 */
export function runLoop({
  goal,
  checkCmd,
  cwd = process.cwd(),
  harness = 'claude',
  harnessRoot = HARNESS_ROOT,
  limits = {},
  passTimeoutSec = 600,
  now = () => Date.now(),
  execPass = defaultExecPass,
  execCheck = defaultExecCheck,
  treeFingerprint = defaultTreeFingerprint,
  storeHome = harnessHome(),
} = {}) {
  if (!goal || typeof goal !== 'string') throw new Error('runLoop requires a non-empty goal')
  if (!checkCmd || typeof checkCmd !== 'string') throw new Error('runLoop requires a non-empty checkCmd')

  const cfg = { ...DEFAULT_LIMITS, ...limits }
  const startedAt = now()
  const runId = `loop-${new Date(startedAt).toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`
  const callCounts = new Map()

  const state = {
    runId,
    harness,
    goal,
    checkCmd,
    cwd,
    limits: cfg,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: null,
    elapsedMs: 0,
    status: 'running',
    breaker: null,
    reason: null,
    waitingForPerson: false,
    repeatedCall: null,
    noProgressStreak: 0,
    totals: { turns: 0, toolCalls: 0, tokens: 0 },
    passes: [],
  }

  let previousPass = null
  let prevTree = null
  let prevFailDigest = null

  while (true) {
    state.elapsedMs = Math.max(0, now() - startedAt)
    const preStop = checkBreakers(state, cfg)
    if (preStop) {
      Object.assign(state, preStop)
      break
    }

    const passNumber = state.passes.length + 1
    const prompt = buildPassPrompt({
      goal,
      checkCmd,
      passNumber,
      maxPasses: cfg.maxPasses,
      previousPass,
    })

    const passStart = now()
    const rawPass = execPass({ harness, prompt, cwd, harnessRoot, timeoutSec: passTimeoutSec, passNumber })
    const metrics = extractPassMetrics(rawPass)
    state.totals.turns += metrics.turns
    state.totals.toolCalls += metrics.toolCalls
    state.totals.tokens += metrics.tokens

    const repeated = trackRepeatedCalls(callCounts, metrics.calls, cfg.maxIdenticalCalls)
    if (repeated) state.repeatedCall = repeated

    if (hitApprovalGate(rawPass?.text)) {
      state.waitingForPerson = true
    }

    const check = state.waitingForPerson
      ? { exitCode: -1, output: 'Skipped check because pass is waiting for human approval.' }
      : execCheck(checkCmd, cwd)

    const tree = treeFingerprint(cwd)
    const failDigest = check.exitCode === 0
      ? null
      : createHash('sha256').update(`${check.exitCode}\0${check.output}`).digest('hex').slice(0, 16)

    if (passNumber > 1 && check.exitCode !== 0 && tree === prevTree && failDigest === prevFailDigest) {
      state.noProgressStreak += 1
    } else if (check.exitCode !== 0) {
      state.noProgressStreak = 0
    }
    prevTree = tree
    prevFailDigest = failDigest

    const passRecord = {
      pass: passNumber,
      durationMs: Math.max(0, now() - passStart),
      exitCode: rawPass?.exitCode ?? 0,
      summary: typeof rawPass?.text === 'string' ? rawPass.text.slice(0, 1000) : '',
      metrics: { turns: metrics.turns, toolCalls: metrics.toolCalls, tokens: metrics.tokens },
      treeFingerprint: tree,
      check,
    }
    state.passes.push(passRecord)
    previousPass = passRecord
    state.elapsedMs = Math.max(0, now() - startedAt)

    if (check.exitCode === 0) {
      state.status = 'passed'
      state.reason = `Objective check passed on pass ${passNumber}.`
      break
    }

    const postStop = checkBreakers(state, cfg)
    if (postStop) {
      Object.assign(state, postStop)
      break
    }
  }

  state.finishedAt = new Date(now()).toISOString()
  const recordFile = saveRunRecord(storeHome, state)
  return { ...state, recordFile }
}
