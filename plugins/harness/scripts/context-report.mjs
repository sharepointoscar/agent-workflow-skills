#!/usr/bin/env node
/**
 * #24 · CLI context-window measurement report for any Claude Code or
 * Antigravity `transcript.jsonl`.
 *
 * Usage:
 *   node plugins/harness/scripts/context-report.mjs <transcript.jsonl> [--window 200000] [--json]
 */

import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_WINDOW_TOKENS, formatContextReport, measureTranscript } from '../lib/context-measure.mjs'

function usage() {
  return 'Usage: node plugins/harness/scripts/context-report.mjs <transcript.jsonl> [--window 200000] [--json]'
}

const isDirect = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isDirect) {
  try {
    const args = process.argv.slice(2)
    if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
      console.log(usage())
      process.exit(0)
    }
    const json = args.includes('--json')
    const winIdx = args.indexOf('--window')
    const windowTokens = winIdx !== -1 ? Number(args[winIdx + 1]) : DEFAULT_WINDOW_TOKENS
    const file = args.find((a, i) => !a.startsWith('-') && (winIdx === -1 || i !== winIdx + 1))
    if (!file) throw new Error('Missing <transcript.jsonl> path')

    const report = measureTranscript(resolve(file), { windowTokens })
    console.log(json ? JSON.stringify(report, null, 2) : formatContextReport(report))
    process.exit(report.exists ? 0 : 1)
  } catch (err) {
    console.error(`Error: ${err.message}`)
    process.exit(1)
  }
}
