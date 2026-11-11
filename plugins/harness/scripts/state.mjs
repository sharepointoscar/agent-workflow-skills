#!/usr/bin/env node
/**
 * Show the recorded state of a task.
 *
 *   node state.mjs [show] [--json] [--offline]
 *   node state.mjs --args-stdin
 *
 * The task is the one the branch of the current directory is named for, the
 * same task its receipt is filed under. This is what `/harness:state` runs.
 *
 * It only shows. An agent records the state through the tools of the
 * plugin's tool server (`servers/state.mjs`), whose arguments reach no shell;
 * a word that used to record here is refused, with the tool that records it
 * now.
 *
 * `--args-stdin`, given alone, reads what to show from standard input
 * instead, so what a person typed after `/harness:state` is read by no shell.
 */

import { readFileSync } from 'node:fs'
import { repoContext } from '../lib/git.mjs'
import { issueInfo } from '../lib/github.mjs'
import { harnessHome } from '../lib/home.mjs'
import { KINDS, RECORD_TOOL, STEP, UnreadableState, oneLine, readState, renderState, statePath, taskLabel } from '../lib/state.mjs'
import { NoTask, taskFor } from '../lib/task.mjs'

const USAGE = `usage: state.mjs [show] [--json] [--offline]
       state.mjs --args-stdin

  show          print the state of the task the current branch is named for (the default)
  --json        print the state file itself
  --offline     do not ask GitHub for the issue's title
  --args-stdin  read the words from standard input instead of the command line

An agent records the state with the ${RECORD_TOOL} tool of the harness plugin.
`

const SHOW_FLAGS = new Set(['--json', '--offline', '--help', '-h'])
const ARGS_STDIN = '--args-stdin'

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`)
  process.exit(code)
}

/**
 * What was given, named by its start when it is long. A refusal is read by
 * whoever ran the command, so it never repeats back all of something long.
 */
const NAMED_MAX = 80
const named = (text) => (text.length > NAMED_MAX ? `${text.slice(0, NAMED_MAX - 1)}…` : text)

/** What was asked, as one line: the command line's words, or standard input when `--args-stdin` asks for that. */
function readRequest(given) {
  if (given[0] !== ARGS_STDIN) return oneLine(given.join(' '))
  if (given.length > 1) fail(`${ARGS_STDIN} takes the word and the text from standard input, so it is given alone.\n\n${USAGE}`, 2)
  const typed = oneLine(readFileSync(0, 'utf8'))
  if (typed.split(' ')[0] === ARGS_STDIN) fail(`${ARGS_STDIN} cannot be given on standard input.\n\n${USAGE}`, 2)
  return typed
}

/** The repository and task of the current directory, and the file its state is kept in. */
function whereAmI() {
  let ctx
  try {
    ctx = repoContext(process.cwd())
  } catch (error) {
    fail(error.message)
  }
  if (!ctx) fail('Not inside a git repository, so there is no task to keep state for.')
  let task
  try {
    task = taskFor(ctx)
  } catch (error) {
    if (!(error instanceof NoTask)) throw error
    fail('HEAD is on no branch (a detached HEAD), so there is no task to keep state for.')
  }
  return { ctx, task, label: taskLabel({ task: task.key, issue: task.issue, branch: task.branch }), file: statePath(harnessHome(), ctx.name, task.key) }
}

/** Print the whole record: as a person reads it, or the file itself with `--json`. */
function show(flags) {
  const { ctx, label, file } = whereAmI()
  let state
  try {
    state = readState(file)
  } catch (error) {
    if (!(error instanceof UnreadableState)) throw error
    fail(`The state file of ${label} in ${ctx.name} could not be read: ${error.message}. The next thing recorded moves it aside and starts a new record.\nFile: ${file}`)
  }
  if (!state) fail(`No state recorded yet for ${label} in ${ctx.name}. An agent records it with the ${RECORD_TOOL} tool as it works.\nLooked for ${file}`)

  if (flags.has('--json')) return process.stdout.write(`${JSON.stringify(state, null, 2)}\n`)
  const issue = state.issue !== null && !flags.has('--offline') ? issueInfo(ctx.root, state.issue) : null
  process.stdout.write(renderState(state, issue))
}

const request = readRequest(process.argv.slice(2))
const words = request ? request.split(' ') : []
const word = words[0] ?? 'show'

if (word === STEP || Object.hasOwn(KINDS, word)) {
  fail(`This command no longer records: record the ${word} with the ${RECORD_TOOL} tool of the harness plugin, which takes it as a named argument.`, 2)
}
const flags = word === 'show' ? words.slice(1) : words
const unknown = flags.filter((flag) => !SHOW_FLAGS.has(flag))
if (unknown.length) fail(`${unknown[0].startsWith('-') ? `unknown option: ${named(unknown.join(', '))}` : `"${named(unknown[0])}" is not something this command does.`}\n\n${USAGE}`, 2)
if (flags.includes('--help') || flags.includes('-h')) process.stdout.write(USAGE)
else show(new Set(flags))
