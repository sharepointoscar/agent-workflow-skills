#!/usr/bin/env node
/**
 * Show the check of a task.
 *
 *   node check.mjs [show] [--json]
 *   node check.mjs --args-stdin
 *
 * The task is the one the branch of the current directory is named for, the
 * same task its state and its receipt are filed under. This is what
 * `/harness:check` runs.
 *
 * It only shows. A check is declared, agreed and verified through the tools
 * of the plugin's check server (`servers/check.mjs`), where the caller is
 * the agent Claude Code names and agreeing is held for a person.
 *
 * `--args-stdin`, given alone, reads what to show from standard input
 * instead, so what a person typed after `/harness:check` is read by no shell.
 */

import { readFileSync } from 'node:fs'
import { DECLARE_TOOL, UnreadableCheck, checkPath, readCheck } from '../lib/check.mjs'
import { checkResult, evaluate, renderCheck } from '../lib/check-state.mjs'
import { repoContext } from '../lib/git.mjs'
import { harnessHome } from '../lib/home.mjs'
import { oneLine, taskLabel } from '../lib/state.mjs'
import { NoTask, taskFor } from '../lib/task.mjs'

const USAGE = `usage: check.mjs [show] [--json]
       check.mjs --args-stdin

  show          print the check of the task the current branch is named for (the default)
  --json        print the check file and the result the receipt stores
  --args-stdin  read the words from standard input instead of the command line

An agent declares the check with the ${DECLARE_TOOL} tool of the harness plugin.
`

const FLAGS = new Set(['--json', '--help', '-h'])
const ARGS_STDIN = '--args-stdin'
const NAMED_MAX = 80
const named = (text) => (text.length > NAMED_MAX ? `${text.slice(0, NAMED_MAX - 1)}…` : text)

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`)
  process.exit(code)
}

/** What was asked, as one line: the command line's words, or standard input when `--args-stdin` asks for that. */
function readRequest(given) {
  if (given[0] !== ARGS_STDIN) return oneLine(given.join(' '))
  if (given.length > 1) fail(`${ARGS_STDIN} takes the words from standard input, so it is given alone.\n\n${USAGE}`, 2)
  const typed = oneLine(readFileSync(0, 'utf8'))
  if (typed.split(' ')[0] === ARGS_STDIN) fail(`${ARGS_STDIN} cannot be given on standard input.\n\n${USAGE}`, 2)
  return typed
}

function show(flags) {
  let ctx
  try {
    ctx = repoContext(process.cwd())
  } catch (error) {
    fail(error.message)
  }
  if (!ctx) fail('Not inside a git repository, so there is no task to show the check of.')
  let task
  try {
    task = taskFor(ctx)
  } catch (error) {
    if (!(error instanceof NoTask)) throw error
    fail('HEAD is on no branch (a detached HEAD), so there is no task to show the check of.')
  }
  const label = taskLabel({ task: task.key, issue: task.issue, branch: task.branch })
  const file = checkPath(harnessHome(), ctx.name, task.key)
  let record
  try {
    record = readCheck(file)
  } catch (error) {
    if (!(error instanceof UnreadableCheck)) throw error
    fail(`The check file of ${label} in ${ctx.name} could not be read: ${error.message}.\nFile: ${file}`)
  }
  if (!record) fail(`No check is declared for ${label} in ${ctx.name}. An agent declares it with the ${DECLARE_TOOL} tool before the work.\nLooked for ${file}`)

  if (flags.has('--json')) return process.stdout.write(`${JSON.stringify({ check: record, result: checkResult({ ctx, task }) }, null, 2)}\n`)
  process.stdout.write(`${renderCheck({ label, repo: ctx.name }, record, evaluate(record, { root: ctx.root }))}\n`)
}

const request = readRequest(process.argv.slice(2))
const words = request ? request.split(' ') : []
const flags = words[0] === 'show' ? words.slice(1) : words
const unknown = flags.filter((flag) => !FLAGS.has(flag))
if (unknown.length) fail(`${unknown[0].startsWith('-') ? `unknown option: ${named(unknown.join(', '))}` : `"${named(unknown[0])}" is not something this command does.`}\n\n${USAGE}`, 2)
if (flags.includes('--help') || flags.includes('-h')) process.stdout.write(USAGE)
else show(new Set(flags))
