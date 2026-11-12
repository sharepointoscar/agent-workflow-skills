#!/usr/bin/env node
/**
 * Print a task's change receipt as a short summary, or compare two.
 *
 *   node show-receipt.mjs [task] [--json] [--offline] [--post]
 *   node show-receipt.mjs [task] --compare <A> <B> [--offline]
 *
 * With no task it shows the receipt of the branch the current directory is on.
 * A task is an issue number (`7` or `#7`), a feature number (`F013`) or a
 * branch name. This is what the `/harness:receipt` command runs.
 *
 * `--post` also posts the summary as a comment on the task's GitHub issue.
 * Nothing is ever posted without it. Posting again replaces that comment
 * instead of adding one: the harness knows its own comment by its last line,
 * `<!-- harness:receipt -->`, and touches no other.
 *
 * `--compare <A> <B>` prints two receipts of the task side by side, count for
 * count, with the difference. `<A>` and `<B>` are two harness homes: the
 * folders two runs of the same task were recorded under, each run started
 * with `HARNESS_HOME` set to its own. The task's receipt is read from each.
 * Either may instead be a receipt file itself. It reads only, and never
 * posts.
 *
 * `--args-stdin`, given alone, reads the arguments above from standard input
 * instead, separated by spaces. The slash command passes what the person typed
 * that way, as text no shell reads: on a command line `#7 --post` is a
 * comment, and `$(…)` is a command.
 */

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { repoContext } from '../lib/git.mjs'
import { issueInfo, postIssueComment } from '../lib/github.mjs'
import { foldersHolding, harnessHome } from '../lib/home.mjs'
import { filedLine, isReceipt, receiptPath } from '../lib/receipt.mjs'
import { readJson } from '../lib/store.mjs'
import { renderComparison, renderSummary } from '../lib/summary.mjs'
import { NoTask, isFeatureNumber, taskFor } from '../lib/task.mjs'

const USAGE = `usage: show-receipt.mjs [task] [--json] [--offline] [--post]
       show-receipt.mjs [task] --compare <A> <B> [--offline]
       show-receipt.mjs --args-stdin

  task          an issue number (7 or #7), a feature number (F013) or a branch name;
                default: the current branch
  --json        print the receipt itself instead of the summary
  --offline     do not ask GitHub for the issue's title
  --post        also post the summary as a comment on the task's GitHub issue;
                posting again replaces that comment instead of adding one
  --compare     print the task's receipt from two runs, count for count. <A> and <B>
                are the two harness homes the runs were recorded under (each run
                started with HARNESS_HOME set to its own), or two receipt files
  --args-stdin  read the arguments above from standard input instead of the command line
`

const FLAGS = new Set(['--json', '--offline', '--post', '--compare', '--help', '-h'])
const ARGS_STDIN = '--args-stdin'
const COMPARE = '--compare'

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`)
  process.exit(code)
}

/** The arguments: the command line's, or the words on standard input when `--args-stdin` asks for that. */
function readArgs(given) {
  if (!given.includes(ARGS_STDIN)) return given
  if (given.length > 1) fail(`${ARGS_STDIN} takes the arguments from standard input, so it is given alone.\n\n${USAGE}`, 2)
  return readFileSync(0, 'utf8').split(/\s+/).filter(Boolean)
}

const args = readArgs(process.argv.slice(2))
if (args.includes(ARGS_STDIN)) fail(`${ARGS_STDIN} cannot be given on standard input.\n\n${USAGE}`, 2)

// --compare takes the two words after it: where the two receipts are.
let compared = null
if (args.includes(COMPARE)) {
  const at = args.indexOf(COMPARE)
  compared = args.splice(at + 1, 2)
  if (compared.length < 2 || compared.some((word) => word.startsWith('-'))) fail(`${COMPARE} takes two arguments: the two harness homes the runs were recorded under, or two receipt files.\n\n${USAGE}`, 2)
}

const flags = new Set(args.filter((a) => a.startsWith('-')))
const positional = args.filter((a) => !a.startsWith('-'))
const unknown = [...flags].filter((f) => !FLAGS.has(f))
if (unknown.length || positional.length > 1) fail(`${unknown.length ? `unknown option: ${unknown.join(', ')}\n\n` : ''}${USAGE}`, 2)
if (flags.has('--help') || flags.has('-h')) {
  process.stdout.write(USAGE)
  process.exit(0)
}
const post = flags.has('--post')
if (post && (flags.has('--offline') || flags.has('--json'))) fail(`--post cannot be combined with --offline or --json: what is posted is the summary, with the issue's title.\n\n${USAGE}`, 2)
if (compared && (post || flags.has('--json'))) fail(`${COMPARE} cannot be combined with --post or --json: it prints the two receipts side by side and posts nothing.\n\n${USAGE}`, 2)

/** A path as the person typed it, with a leading `~` read the way a shell would have. */
const typedPath = (word) => resolve(word === '~' || word.startsWith('~/') ? join(homedir(), word.slice(1)) : word)
const isFile = (path) => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}
const sides = compared?.map((word) => ({ path: typedPath(word), isFile: isFile(typedPath(word)) })) ?? null
if (sides) {
  const real = sides.map(({ path }) => {
    try {
      return realpathSync(path)
    } catch {
      return path
    }
  })
  if (real[0] === real[1]) fail(`${COMPARE} was given the same place twice (${real[0]}), so there is nothing to compare.\n\n${USAGE}`, 2)
}
// Two receipt files say which receipts are meant by themselves; anything else needs the repository and the task.
const needsTask = !sides || sides.some((side) => !side.isFile)

let ctx = null
if (needsTask) {
  try {
    ctx = repoContext(process.cwd())
  } catch (error) {
    fail(error.message)
  }
  if (!ctx) fail('Not inside a git repository, so there is no task to show a receipt for.')
}

/** The task named on the command line (an issue number, a feature number or a branch), or the one the current branch names. */
function chosenTask() {
  if (!positional.length) return taskFor(ctx)
  const named = positional[0]
  const number = /^#?(\d+)$/.exec(named)
  if (number) return { key: String(Number(number[1])), issue: Number(number[1]), feature: null, branch: null }
  if (isFeatureNumber(named)) return { key: named, issue: null, feature: named, branch: null }
  return taskFor({ branch: named })
}

let task = null
if (needsTask) {
  try {
    task = chosenTask()
  } catch (error) {
    if (!(error instanceof NoTask)) throw error
    fail(`${error.message}\nTo see a receipt from here, name the task: an issue number (7 or #7), a feature number (F013) or a branch name.`)
  }
}
const taskName = () => (task.issue !== null ? `#${task.issue}` : task.feature ? `feature ${task.feature}` : task.branch ? `the branch ${task.branch}` : task.key)

/** The receipt in `file`, or the reason it cannot be shown, said by `missing()` when there is no such file. */
function readReceipt(file, missing) {
  let receipt
  try {
    receipt = readJson(file)
  } catch (error) {
    fail(`The receipt at ${file} could not be read: ${error.message}`)
  }
  // `null` is what a missing file reads as, and also what a file holding `null` does: only the first is missing.
  if (receipt === null && !existsSync(file)) fail(missing())
  if (!isReceipt(receipt)) fail(`The receipt at ${file} is damaged: it is not a receipt this version of the harness wrote. It is rebuilt the next time a session on that branch stops.`)
  return receipt
}

/**
 * Said after "no receipt" when work on the task is filed in `home` without a
 * host: where it is, and the line that files such work with the checkout's.
 *
 * A `HARNESS-TASK` line that names no host, from an agent in no checkout, is
 * filed by owner and name alone. Nothing says it is the repository on this
 * host, so it is never shown as this receipt. It was recorded all the same,
 * and a person told only that there is no receipt has no way to find it.
 */
function filedWithoutHost(home, file) {
  if (!ctx.host) return ''
  const line = `HARNESS-TASK ${ctx.name}${task.issue !== null ? `#${task.issue}` : `@${task.branch ?? '<branch>'}`}`
  return foldersHolding(home, 'receipts', ctx.remote)
    .filter((folder) => folder.host === null)
    .map((folder) => join(folder.dir, basename(file)))
    .filter((other) => isFile(other))
    .map((other) => `\nWork on ${taskName()} of ${ctx.remote} is filed without a host at ${other}, by a HARNESS-TASK line that names no host, from an agent in no checkout. Nothing says it is the repository on ${ctx.host}, so it is not shown as this receipt. A line that names the host files such work here: ${line}`)
    .join('')
}

/** What GitHub says of the receipt's issue, or `null` when it has none or GitHub is not to be asked. */
const issueOf = (receipt) => (receipt.issue !== null && !flags.has('--offline') ? issueInfo(ctx?.root ?? process.cwd(), receipt.issue) : null)

if (sides) {
  const [a, b] = sides.map((side) => {
    const file = side.isFile ? side.path : receiptPath(side.path, ctx.name, task.key)
    return readReceipt(file, () => `No receipt for ${taskName()} in ${ctx.name} under ${side.path}. One is written when a session on that task stops with HARNESS_HOME set to that folder.\nLooked for ${file}${filedWithoutHost(side.path, file)}`)
  })
  try {
    process.stdout.write(renderComparison(a, b, { labels: sides.map((side) => side.path), issue: issueOf(a) }))
  } catch (error) {
    // Damage the check above cannot see, deep inside a receipt.
    fail(`One of the two receipts is damaged and cannot be compared (${error.message}).`)
  }
  process.exit(0)
}

const file = receiptPath(harnessHome(), ctx.name, task.key)
const receipt = readReceipt(file, () => `No receipt yet for ${task.issue !== null ? `#${task.issue}` : task.feature ? `feature ${task.feature}` : task.key} in ${ctx.name}. One is written when a session on that branch stops.\nLooked for ${file}${filedWithoutHost(harnessHome(), file)}`)

if (post && receipt.issue === null) fail(`This receipt is filed under ${receipt.feature ? `the feature number ${receipt.feature}` : receipt.branch ? `the branch ${receipt.branch}` : receipt.task}, which has no issue number, so there is no issue to post it to.`)

if (flags.has('--json')) {
  process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`)
  process.exit(0)
}

let summary
try {
  // The summary, then how each agent came to be filed in this receipt.
  summary = `${renderSummary(receipt, issueOf(receipt))}${filedLine(receipt)}\n`
} catch (error) {
  // Damage the check above cannot see, deep inside the receipt.
  fail(`The receipt at ${file} is damaged and cannot be summarised (${error.message}). It is rebuilt the next time a session on that branch stops. --json prints it as it is.`)
}
process.stdout.write(summary)

if (post) {
  const sent = postIssueComment(ctx.root, receipt.issue, summary)
  if (!sent.ok) fail(`\nNot posted: ${sent.error}`)
  process.stdout.write(`\n${sent.replaced ? 'Replaced the receipt comment' : 'Posted as a comment'} on #${receipt.issue}${sent.url ? `: ${sent.url}` : ''}\n`)
}
