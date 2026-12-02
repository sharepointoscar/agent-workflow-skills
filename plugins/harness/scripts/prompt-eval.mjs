#!/usr/bin/env node
/**
 * CLI for #23 Prompt regression capture & A/B comparison:
 *   node plugins/harness/scripts/prompt-eval.mjs capture <transcript.jsonl> [--id <id>] [--name <name>]
 *   node plugins/harness/scripts/prompt-eval.mjs compare <baseline.json> <candidate.json>
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { captureFixtureFromTranscript, compareRuns } from '../lib/prompt-eval.mjs'

function usage() {
  return [
    'Usage:',
    '  node plugins/harness/scripts/prompt-eval.mjs capture <transcript.jsonl> [--id <id>] [--name <name>]',
    '  node plugins/harness/scripts/prompt-eval.mjs compare <baseline.json> <candidate.json>',
  ].join('\n')
}

const isDirect = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isDirect) {
  try {
    const [cmd, ...rest] = process.argv.slice(2)
    if (!cmd || cmd === '-h' || cmd === '--help') {
      console.log(usage())
      process.exit(0)
    }
    if (cmd === 'capture') {
      const transcript = rest[0]
      if (!transcript) throw new Error('capture requires <transcript.jsonl>')
      const idIdx = rest.indexOf('--id')
      const nameIdx = rest.indexOf('--name')
      const fixture = captureFixtureFromTranscript(resolve(transcript), {
        id: idIdx !== -1 ? rest[idIdx + 1] : 'captured-1',
        name: nameIdx !== -1 ? rest[nameIdx + 1] : 'Captured transcript failure',
      })
      console.log(JSON.stringify(fixture, null, 2))
      process.exit(0)
    }
    if (cmd === 'compare') {
      const [baseFile, candFile] = rest
      if (!baseFile || !candFile) throw new Error('compare requires <baseline.json> <candidate.json>')
      const base = JSON.parse(readFileSync(resolve(baseFile), 'utf8'))
      const cand = JSON.parse(readFileSync(resolve(candFile), 'utf8'))
      const verdict = compareRuns(base, cand)
      console.log(JSON.stringify(verdict, null, 2))
      process.exit(verdict.decision === 'KEEP' ? 0 : 2)
    }
    throw new Error(`Unknown subcommand "${cmd}"`)
  } catch (err) {
    console.error(`Error: ${err.message}`)
    process.exit(1)
  }
}
