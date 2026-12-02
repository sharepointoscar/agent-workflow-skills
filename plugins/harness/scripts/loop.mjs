#!/usr/bin/env node
/**
 * CLI entrypoint for the #25 fresh-pass Loop runner (Claude Code & Antigravity).
 *
 * Usage:
 *   node plugins/harness/scripts/loop.mjs \
 *     --goal "Fix failing API tests" \
 *     --check "npm test" \
 *     [--harness claude|agy] \
 *     [--max-passes 5] [--max-wall-sec 1800] \
 *     [--max-turns 40] [--max-tool-calls 150] [--max-tokens 400000] \
 *     [--dry-run] [--json]
 */

import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_LIMITS } from '../lib/loop-breakers.mjs'
import { buildPassCommand, buildPassPrompt, runLoop } from '../lib/loop-runner.mjs'

function parseArgs(argv) {
  const opts = {
    goal: '',
    checkCmd: '',
    cwd: process.cwd(),
    harness: 'claude',
    dryRun: false,
    json: false,
    help: false,
    limits: {},
  }

  const nextVal = (i, flag) => {
    const val = argv[i + 1]
    if (val === undefined || val.startsWith('-')) throw new Error(`${flag} requires a value`)
    return val
  }

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '-h' || a === '--help') opts.help = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a === '--json') opts.json = true
    else if (a === '--goal') opts.goal = nextVal(i++, a)
    else if (a === '--check') opts.checkCmd = nextVal(i++, a)
    else if (a === '--cwd') opts.cwd = resolve(nextVal(i++, a))
    else if (a === '--harness') opts.harness = nextVal(i++, a)
    else if (a === '--max-passes') opts.limits.maxPasses = Number(nextVal(i++, a))
    else if (a === '--max-wall-sec') opts.limits.maxWallMs = Number(nextVal(i++, a)) * 1000
    else if (a === '--max-turns') opts.limits.maxTurns = Number(nextVal(i++, a))
    else if (a === '--max-tool-calls') opts.limits.maxToolCalls = Number(nextVal(i++, a))
    else if (a === '--max-tokens') opts.limits.maxTokens = Number(nextVal(i++, a))
    else if (a === '--max-identical-calls') opts.limits.maxIdenticalCalls = Number(nextVal(i++, a))
    else throw new Error(`Unknown argument: ${a}`)
  }
  return opts
}

function usage() {
  return [
    'Usage: node plugins/harness/scripts/loop.mjs --goal "<goal>" --check "<cmd>" [options]',
    '',
    'Options:',
    '  --harness claude|agy       Target coding harness (default: claude)',
    '  --cwd <dir>                Working repository directory (default: cwd)',
    `  --max-passes <n>           Max fresh passes (default: ${DEFAULT_LIMITS.maxPasses})`,
    `  --max-wall-sec <n>         Wall-clock cap in seconds (default: ${DEFAULT_LIMITS.maxWallMs / 1000})`,
    `  --max-turns <n>            Cumulative turn cap (default: ${DEFAULT_LIMITS.maxTurns})`,
    `  --max-tool-calls <n>       Cumulative tool-call cap (default: ${DEFAULT_LIMITS.maxToolCalls})`,
    `  --max-tokens <n>           Cumulative token cap (default: ${DEFAULT_LIMITS.maxTokens})`,
    `  --max-identical-calls <n>  No-progress identical call cap (default: ${DEFAULT_LIMITS.maxIdenticalCalls})`,
    '  --dry-run                  Print resolved pass command and limits without running',
    '  --json                     Print structured JSON result',
  ].join('\n')
}

const isDirect = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isDirect) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    if (opts.help) {
      console.log(usage())
      process.exit(0)
    }
    if (!opts.goal || !opts.checkCmd) {
      throw new Error('Both --goal and --check are required (use --help for usage)')
    }
    const mergedLimits = { ...DEFAULT_LIMITS, ...opts.limits }
    if (opts.dryRun) {
      const prompt = buildPassPrompt({
        goal: opts.goal,
        checkCmd: opts.checkCmd,
        passNumber: 1,
        maxPasses: mergedLimits.maxPasses,
      })
      const cmd = buildPassCommand({ harness: opts.harness, prompt })
      const preview = { dryRun: true, harness: opts.harness, cwd: opts.cwd, command: cmd, limits: mergedLimits }
      console.log(opts.json ? JSON.stringify(preview, null, 2) : `[dry-run] ${cmd.bin} ${cmd.args.join(' ')}`)
      process.exit(0)
    }

    const result = runLoop({
      goal: opts.goal,
      checkCmd: opts.checkCmd,
      cwd: opts.cwd,
      harness: opts.harness,
      limits: mergedLimits,
    })

    if (opts.json) {
      console.log(JSON.stringify(result, null, 2))
    } else {
      console.log(`Loop ${result.runId}: ${result.status.toUpperCase()} (${result.passes.length} pass(es))`)
      console.log(`Reason: ${result.reason}`)
      console.log(`Totals: turns=${result.totals.turns}, toolCalls=${result.totals.toolCalls}, tokens=${result.totals.tokens}`)
      console.log(`Record: ${result.recordFile}`)
    }
    process.exit(result.status === 'passed' ? 0 : 2)
  } catch (err) {
    console.error(`Error: ${err.message}`)
    process.exit(1)
  }
}
