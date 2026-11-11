#!/usr/bin/env node
/**
 * Print a task's change receipt as a short summary.
 *
 *   node show-receipt.mjs [task] [--json] [--offline]
 *
 * With no task it shows the receipt of the branch the current directory is on.
 * A task is an issue number (`7` or `#7`) or a branch name. This is what the
 * `/harness:receipt` command runs.
 */

import { repoContext } from '../lib/git.mjs'
import { issueInfo } from '../lib/github.mjs'
import { harnessHome } from '../lib/home.mjs'
import { receiptPath } from '../lib/receipt.mjs'
import { readJson } from '../lib/store.mjs'
import { renderSummary } from '../lib/summary.mjs'
import { issueFromBranch, taskFor } from '../lib/task.mjs'

const USAGE = `usage: show-receipt.mjs [task] [--json] [--offline]

  task        an issue number (7 or #7) or a branch name; default: the current branch
  --json      print the receipt itself instead of the summary
  --offline   do not ask GitHub for the issue's title
`

const FLAGS = new Set(['--json', '--offline', '--help', '-h'])

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`)
  process.exit(code)
}

const args = process.argv.slice(2)
const flags = new Set(args.filter((a) => a.startsWith('-')))
const positional = args.filter((a) => !a.startsWith('-'))
const unknown = [...flags].filter((f) => !FLAGS.has(f))
if (unknown.length || positional.length > 1) fail(`${unknown.length ? `unknown option: ${unknown.join(', ')}\n\n` : ''}${USAGE}`, 2)
if (flags.has('--help') || flags.has('-h')) {
  process.stdout.write(USAGE)
  process.exit(0)
}

let ctx
try {
  ctx = repoContext(process.cwd())
} catch (error) {
  fail(error.message)
}
if (!ctx) fail('Not inside a git repository, so there is no task to show a receipt for.')

/** The task named on the command line, or the one the current branch names. */
function chosenTask() {
  if (!positional.length) return taskFor(ctx)
  const named = positional[0]
  const number = /^#?(\d+)$/.exec(named)
  const issue = number ? Number(number[1]) : issueFromBranch(named)
  return { key: issue === null ? named : String(issue), issue, branch: number ? null : named }
}

const task = chosenTask()
const file = receiptPath(harnessHome(), ctx.name, task.key)
let receipt
try {
  receipt = readJson(file)
} catch (error) {
  fail(`The receipt at ${file} could not be read: ${error.message}`)
}
if (!receipt) fail(`No receipt yet for ${task.issue === null ? task.key : `#${task.issue}`} in ${ctx.name}. One is written when a session on that branch stops.\nLooked for ${file}`)

if (flags.has('--json')) {
  process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`)
  process.exit(0)
}

const issue = receipt.issue !== null && !flags.has('--offline') ? issueInfo(ctx.root, receipt.issue) : null
process.stdout.write(renderSummary(receipt, issue))
