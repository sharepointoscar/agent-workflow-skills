import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HELD } from '../lib/check-hold.mjs'
import { buildPassCommand, HARNESS_ROOT, runLoop } from '../lib/loop-runner.mjs'
import { sandbox } from './helpers/sandbox.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const LOOP_SCRIPT = resolve(HERE, '..', 'scripts', 'loop.mjs')

test('buildPassCommand enforces harness plugin on Claude (#22) and sandbox flags on Antigravity', () => {
  const claudeCmd = buildPassCommand({ harness: 'claude', prompt: 'hello' })
  assert.equal(claudeCmd.bin, 'claude')
  const idx = claudeCmd.args.indexOf('--plugin-dir')
  assert.ok(idx !== -1, 'Claude pass must always load --plugin-dir')
  assert.equal(claudeCmd.args[idx + 1], HARNESS_ROOT)

  const agyCmd = buildPassCommand({ harness: 'agy', prompt: 'hello', timeoutSec: 120 })
  assert.equal(agyCmd.bin, 'agy')
  assert.ok(agyCmd.args.includes('--sandbox'))
  assert.ok(agyCmd.args.includes('--output-format'))
  assert.ok(agyCmd.args.includes('120s'))
})

test('runLoop repeats fresh passes carrying failure feedback until objective check passes', (t) => {
  const box = sandbox(t)
  const prompts = []
  let checkCalls = 0
  let treeVersion = 0

  const result = runLoop({
    goal: 'Fix widget parser',
    checkCmd: 'npm test',
    cwd: box.home,
    harness: 'claude',
    storeHome: box.harnessHome,
    treeFingerprint: () => `tree-${++treeVersion}`,
    execPass: ({ prompt, passNumber }) => {
      prompts.push(prompt)
      return {
        exitCode: 0,
        text: `Pass ${passNumber} edited parser.js`,
        turns: 2,
        toolCalls: 4,
        usage: { input_tokens: 1000, output_tokens: 500 },
      }
    },
    execCheck: () => {
      checkCalls++
      return checkCalls === 1
        ? { exitCode: 1, output: 'AssertionError: expected 2 got 1' }
        : { exitCode: 0, output: 'All 12 tests passed' }
    },
  })

  assert.equal(result.status, 'passed')
  assert.equal(result.passes.length, 2)
  assert.equal(result.totals.turns, 4)
  assert.equal(result.totals.toolCalls, 8)
  assert.equal(result.totals.tokens, 3000)
  assert.match(prompts[1], /AssertionError: expected 2 got 1/)
  assert.ok(existsSync(result.recordFile))
  const saved = JSON.parse(readFileSync(result.recordFile, 'utf8'))
  assert.equal(saved.status, 'passed')
})

test('runLoop stops cleanly on every breaker: wall time, turns, tool calls, tokens, passes, and no-progress', (t) => {
  const box = sandbox(t)
  let seq = 0
  const base = () => ({
    goal: 'Task',
    checkCmd: 'npm test',
    cwd: box.home,
    storeHome: box.harnessHome,
    treeFingerprint: () => `diff-${++seq}`,
    execCheck: () => ({ exitCode: 1, output: `fail-${seq}` }),
  })

  // 1. max_passes
  const rPasses = runLoop({
    ...base(),
    limits: { maxPasses: 2 },
    execPass: () => ({ exitCode: 0, text: 'tried', turns: 1, toolCalls: 1, tokens: 100 }),
  })
  assert.equal(rPasses.status, 'stopped')
  assert.equal(rPasses.breaker, 'max_passes')
  assert.equal(rPasses.passes.length, 2)

  // 2. max_wall_ms
  let clock = 10_000
  const rWall = runLoop({
    ...base(),
    limits: { maxWallMs: 500, maxPasses: 10 },
    now: () => (clock += 300),
    execPass: () => ({ exitCode: 0, text: 'slow', turns: 1, toolCalls: 1, tokens: 100 }),
  })
  assert.equal(rWall.breaker, 'max_wall_ms')

  // 3. max_turns
  const rTurns = runLoop({
    ...base(),
    limits: { maxTurns: 3, maxPasses: 10 },
    execPass: () => ({ exitCode: 0, text: 'turns', turns: 3, toolCalls: 1, tokens: 100 }),
  })
  assert.equal(rTurns.breaker, 'max_turns')

  // 4. max_tool_calls
  const rTools = runLoop({
    ...base(),
    limits: { maxToolCalls: 5, maxPasses: 10 },
    execPass: () => ({ exitCode: 0, text: 'tools', turns: 1, toolCalls: 6, tokens: 100 }),
  })
  assert.equal(rTools.breaker, 'max_tool_calls')

  // 5. max_tokens (via transcriptEntries message.usage)
  const rTokens = runLoop({
    ...base(),
    limits: { maxTokens: 500, maxPasses: 10 },
    execPass: () => ({
      exitCode: 0,
      text: 'tokens',
      transcriptEntries: [{ message: { role: 'assistant', usage: { input_tokens: 400, output_tokens: 200 }, content: [] } }],
    }),
  })
  assert.equal(rTokens.breaker, 'max_tokens')

  // 6. no_progress via identical non-Bash tool call
  const rIdentical = runLoop({
    ...base(),
    limits: { maxIdenticalCalls: 3, maxPasses: 10 },
    execPass: () => ({
      exitCode: 0,
      text: 'looping read',
      calls: [{ name: 'Read', args: { file_path: 'src/app.js' } }],
    }),
  })
  assert.equal(rIdentical.breaker, 'no_progress')
  assert.match(rIdentical.reason, /Read/)

  // 7. no_progress via unchanged working tree + identical failure across passes
  const rStuck = runLoop({
    ...base(),
    limits: { maxNoProgressPasses: 2, maxPasses: 10 },
    treeFingerprint: () => 'same-tree',
    execCheck: () => ({ exitCode: 1, output: 'same failure' }),
    execPass: () => ({ exitCode: 0, text: 'no diff', turns: 1, toolCalls: 1, tokens: 10 }),
  })
  assert.equal(rStuck.breaker, 'no_progress')
  assert.match(rStuck.reason, /unchanged working tree/)
})

test('runLoop immediately escalates when a headless pass hits a harness approval gate', (t) => {
  const box = sandbox(t)
  let checkRan = false
  const result = runLoop({
    goal: 'Deploy service',
    checkCmd: 'true',
    cwd: box.home,
    storeHome: box.harnessHome,
    execPass: () => ({ exitCode: 0, text: `${HELD}\nCannot merge without human approval.` }),
    execCheck: () => {
      checkRan = true
      return { exitCode: 0, output: 'ok' }
    },
  })
  assert.equal(result.status, 'waiting_for_person')
  assert.equal(result.breaker, 'waiting_for_person')
  assert.equal(checkRan, false)
  assert.equal(result.passes.length, 1)
})

test('loop.mjs CLI supports --dry-run --json for both claude and agy', () => {
  const res = spawnSync(process.execPath, [
    LOOP_SCRIPT,
    '--goal', 'Run check',
    '--check', 'npm test',
    '--harness', 'agy',
    '--max-passes', '3',
    '--dry-run',
    '--json',
  ], { encoding: 'utf8' })
  assert.equal(res.status, 0, res.stderr)
  const parsed = JSON.parse(res.stdout)
  assert.equal(parsed.dryRun, true)
  assert.equal(parsed.harness, 'agy')
  assert.equal(parsed.command.bin, 'agy')
  assert.equal(parsed.limits.maxPasses, 3)
})
