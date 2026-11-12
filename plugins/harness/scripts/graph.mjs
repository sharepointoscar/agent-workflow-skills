#!/usr/bin/env node
/**
 * Show the task graph of a body of work.
 *
 *   node graph.mjs [show] [--json]
 *   node graph.mjs --args-stdin
 *
 * The body of work is the one the branch of the current directory is named
 * for, or, when its graph is not filed under it, the open graph of the
 * repository that has its issue as one of its tasks: the graph the show tool
 * of the graph server shows. This is what `/harness:graph` runs.
 *
 * It only shows. A graph is declared and its tasks started, failed, passed,
 * reopened and closed through the tools of the plugin's graph server
 * (`servers/graph.mjs`), where the caller is the agent Claude Code names,
 * and reopening and closing are held for a person.
 *
 * `--args-stdin`, given alone, reads what to show from standard input
 * instead, so what a person typed after `/harness:graph` is read by no shell.
 */

import { readFileSync } from 'node:fs'
import { DECLARE_TOOL, renderGraph } from '../lib/graph.mjs'
import { liveView } from '../lib/graph-state.mjs'
import { Refusal, graphFor } from '../lib/graph-tools.mjs'
import { NoPlace } from '../lib/state-place.mjs'
import { oneLine } from '../lib/state.mjs'

const USAGE = `usage: graph.mjs [show] [--json]
       graph.mjs --args-stdin

  show          print the task graph of the work the current branch is named for (the default)
  --json        print the graph file as it is kept
  --args-stdin  read the words from standard input instead of the command line

An orchestrator declares the graph with the ${DECLARE_TOOL} tool of the harness plugin.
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
  let where
  try {
    where = graphFor({ cwd: process.cwd(), transcript_path: null, agent_id: null }, 'show')
  } catch (error) {
    if (error instanceof Refusal || error instanceof NoPlace) fail(error.message)
    throw error
  }
  const { ctx, label, file, record, closed } = where
  const before = closed ? ` The one declared before was closed by a person, at ${closed.at}; it is kept in ${file}.` : ''
  if (!record) fail(`No task graph is declared for ${label} in ${ctx.name}.${before} An orchestrator declares one with the ${DECLARE_TOOL} tool.`)
  if (flags.has('--json')) return process.stdout.write(`${JSON.stringify(record, null, 2)}\n`)
  process.stdout.write(`${renderGraph(record, liveView(record, ctx.root))}\n`)
}

const request = readRequest(process.argv.slice(2))
const words = request ? request.split(' ') : []
const flags = words[0] === 'show' ? words.slice(1) : words
const unknown = flags.filter((flag) => !FLAGS.has(flag))
if (unknown.length) fail(`${unknown[0].startsWith('-') ? `unknown option: ${named(unknown.join(', '))}` : `"${named(unknown[0])}" is not something this command does.`}\n\n${USAGE}`, 2)
if (flags.includes('--help') || flags.includes('-h')) process.stdout.write(USAGE)
else show(new Set(flags))
