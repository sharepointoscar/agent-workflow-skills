#!/usr/bin/env node
/**
 * Read the recorded state of a task, or add to it.
 *
 *   node state.mjs [show] [--json] [--offline]
 *   node state.mjs step <text>
 *   node state.mjs decision|failure|artifact|approval <text>
 *   node state.mjs --args-stdin
 *
 * The task is the one the branch of the current directory is named for, the
 * same task its receipt is filed under. An agent calls this as it works;
 * nothing in the record is typed by hand. This is what `/harness:state` runs.
 *
 * `step` replaces the current step. The other four words add an entry to
 * their list, and an entry that is already there is not added again. The text
 * is everything after the word, stored as one line.
 *
 * `--args-stdin`, given alone, reads the word and the text from standard
 * input instead. Text handed over that way is read by no shell, so a decision
 * may hold quotes, `$(…)` or a `#` and is recorded as written.
 */

import { readFileSync } from 'node:fs'
import { repoContext } from '../lib/git.mjs'
import { issueInfo } from '../lib/github.mjs'
import { harnessHome, logError } from '../lib/home.mjs'
import { KINDS, RefusedInput, STEP, TEXT_MAX, UnreadableState, oneLine, readState, record, renderState, statePath, taskLabel } from '../lib/state.mjs'
import { NoTask, taskFor } from '../lib/task.mjs'

const USAGE = `usage: state.mjs [show] [--json] [--offline]
       state.mjs step <text>
       state.mjs decision|failure|artifact|approval <text>
       state.mjs --args-stdin

  show          print the state of the task the current branch is named for (the default)
  --json        print the state file itself
  --offline     do not ask GitHub for the issue's title
  step          set the current step, replacing the one before
  decision      add a decision that was made
  failure       add something that failed
  artifact      add something that was produced: a file, a commit, a link
  approval      add something that is waiting for a person's approval
  <text>        one line, at most ${TEXT_MAX} characters; recording the same entry twice stores it once
  --args-stdin  read the word and the text from standard input instead of the command line
`

const SHOW_FLAGS = new Set(['--json', '--offline', '--help', '-h'])
const ARGS_STDIN = '--args-stdin'

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`)
  process.exit(code)
}

/**
 * What was given, named by its start when it is long. A refusal is read by
 * the agent that ran the command, so it never repeats back all of something
 * long.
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

/** Set the step or add an entry, and say in one line what happened. */
function add(kind, text) {
  const { ctx, task, label, file } = whereAmI()
  let done
  try {
    done = record(file, { ctx, task }, { kind, text })
  } catch (error) {
    if (error instanceof RefusedInput) fail(error.message, 2)
    fail(`Nothing was recorded for ${label} in ${ctx.name}: ${error.message}`)
  }
  if (done.setAside) {
    logError('state', new Error(`the state file could not be read (${done.setAside.reason}) and was set aside`), { file, set_aside: done.setAside.path })
    process.stdout.write(`The state file of ${label} could not be read (${done.setAside.reason}). It was kept as ${done.setAside.path} and a new record was started.\n`)
  }
  const what = kind === STEP ? 'Step set' : KINDS[kind].recorded
  process.stdout.write(done.changed ? `${what} for ${label} in ${ctx.name}.\n` : `Already recorded for ${label} in ${ctx.name}: nothing changed.\n`)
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
  if (!state) fail(`No state recorded yet for ${label} in ${ctx.name}. An agent records it with this command as it works.\nLooked for ${file}`)

  if (flags.has('--json')) return process.stdout.write(`${JSON.stringify(state, null, 2)}\n`)
  const issue = state.issue !== null && !flags.has('--offline') ? issueInfo(ctx.root, state.issue) : null
  process.stdout.write(renderState(state, issue))
}

const request = readRequest(process.argv.slice(2))
const words = request ? request.split(' ') : []
const word = words[0] ?? 'show'

if (word === STEP || Object.hasOwn(KINDS, word)) {
  add(word, request.slice(word.length))
} else {
  const flags = word === 'show' ? words.slice(1) : words
  const unknown = flags.filter((flag) => !SHOW_FLAGS.has(flag))
  if (unknown.length) fail(`${unknown[0].startsWith('-') ? `unknown option: ${named(unknown.join(', '))}` : `"${named(unknown[0])}" is not something this command does.`}\n\n${USAGE}`, 2)
  if (flags.includes('--help') || flags.includes('-h')) process.stdout.write(USAGE)
  else show(new Set(flags))
}
