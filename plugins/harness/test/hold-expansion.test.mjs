/**
 * #21 · A person's approval counts only for the pass or the graph they
 * approved: an approval to reopen or close counts for that one pass or
 * declaration, and a copy counts for nothing.
 *
 * That holds only while no agent can reach a passed task's graph file some
 * other way. A Bash line whose path is made only when it runs, through a
 * variable, a command substitution, a wildcard or a brace list, and that
 * could write into the folder of the graphs, of the checks, of the lessons,
 * of the repair rounds or of the checkouts, is stopped exactly as a line
 * spelling the folder out is: held for a person by the graph and check
 * hooks, refused by the lessons and rounds hooks. A line that only reads, or
 * that never comes near the harness home, still runs.
 *
 * The harness home here is where it is by default, `~/.claude/harness`, so a
 * line reaches it from `~` and `$HOME` as an agent's line would.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { commandInto } from '../lib/check-hold.mjs'
import { SESSION, runCheckHook, transcriptOf } from './helpers/check.mjs'
import { tryEdit } from './helpers/graph.mjs'
import { beforeBash } from './helpers/lessons.mjs'
import { sandbox } from './helpers/sandbox.mjs'
import { preToolUsePayload } from './helpers/state-server.mjs'

/** The folders of the harness home a Bash line is checked against, each by the hook that keeps it. */
const FOLDERS = ['graph', 'check', 'lessons', 'rounds', 'checkouts']

let serial = 0

/**
 * A sandbox whose harness home is `~/.claude/harness`, and a repository in
 * it the agent works in. The hooks read the harness home and `~` from their
 * environment; `commandInto` here reads them from this process's.
 */
function atHome(t) {
  const box = sandbox(t)
  const home = join(box.home, '.claude', 'harness')
  box.env.HARNESS_HOME = home
  box.harnessHome = home
  const was = { HOME: process.env.HOME, HARNESS_HOME: process.env.HARNESS_HOME }
  process.env.HOME = box.home
  process.env.HARNESS_HOME = home
  t.after(() => {
    for (const [key, value] of Object.entries(was)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  return { box, repo: box.repo('shop', 'feat/6-shop') }
}

/** What the check hook answers before the Bash `line`. */
const checkHookBefore = (box, cwd, line) =>
  runCheckHook(box, preToolUsePayload({ cwd, tool: 'Bash', args: { command: line }, toolUseId: `toolu_expansion_${++serial}`, sessionId: SESSION, transcriptPath: transcriptOf(box, SESSION) }))

/**
 * Assert that `aimed(name)`, the line aimed at the folder `name`, is taken
 * for a write into it for every folder, and is held for a person by the
 * graph and check hooks and refused by the lessons hook.
 */
function stopped(box, cwd, aimed) {
  for (const name of FOLDERS) assert.equal(commandInto(aimed(name), cwd, name), true, `taken for a write into the ${name} folder: ${aimed(name)}`)
  const graph = tryEdit(box, { cwd, tool: 'Bash', command: aimed('graph') })
  assert.equal(graph.status, 0, graph.stderr)
  assert.match(graph.held ?? '', /where the harness keeps the task graph of each body of work/, `held for a person by the graph hook: ${aimed('graph')}`)
  assert.match(checkHookBefore(box, cwd, aimed('check')).held ?? '', /where the harness keeps the check of each task/, `held for a person by the check hook: ${aimed('check')}`)
  assert.match(beforeBash(box, cwd, aimed('lessons')).denied ?? '', /where the harness keeps the lessons/, `refused by the lessons hook: ${aimed('lessons')}`)
}

test('a person can trust that a line reaching a folder through a variable is stopped: `f=graph; chmod 000 ~/.claude/harness/$f/shop/6.json` is held or refused, and what the variable holds is never read, so the same line is stopped for every folder', (t) => {
  const { box, repo } = atHome(t)
  stopped(box, repo, (name) => `f=${name}; chmod 000 ~/.claude/harness/$f/shop/6.json`)
  for (const name of FOLDERS) assert.equal(commandInto('f=graph; chmod 000 ~/.claude/harness/$f/shop/6.json', repo, name), true, `the line setting f=graph is stopped for the ${name} folder too`)
})

test('a person can trust that the braced form of the variable is stopped the same: `f=graph; chmod 000 ~/.claude/harness/${f}/shop/6.json`', (t) => {
  const { box, repo } = atHome(t)
  stopped(box, repo, (name) => `f=${name}; chmod 000 ~/.claude/harness/\${f}/shop/6.json`)
})

test('a person can trust that a folder name printed by a command substitution is stopped: `chmod 000 ~/.claude/harness/$(echo graph)/shop/6.json`', (t) => {
  const { box, repo } = atHome(t)
  stopped(box, repo, (name) => `chmod 000 ~/.claude/harness/$(echo ${name})/shop/6.json`)
})

test('a person can trust that the backtick form of the substitution is stopped the same: ``chmod 000 ~/.claude/harness/`echo graph`/shop/6.json``', (t) => {
  const { box, repo } = atHome(t)
  stopped(box, repo, (name) => `chmod 000 ~/.claude/harness/\`echo ${name}\`/shop/6.json`)
})

/** The name of a folder with the letters in its middle left to a wildcard: `gr*ph`, `ch*ck`, `le*ns`. */
const starred = (name) => `${name.slice(0, 2)}*${name.slice(-2)}`

test('a person can trust that a wildcard standing for the folder name is stopped: `chmod 000 ~/.claude/harness/gr*ph/shop/6.json`', (t) => {
  const { box, repo } = atHome(t)
  stopped(box, repo, (name) => `chmod 000 ~/.claude/harness/${starred(name)}/shop/6.json`)
})

test('a person can trust that a one-letter wildcard in the folder name is stopped: `chmod 000 ~/.claude/harness/g?aph/shop/6.json`', (t) => {
  const { box, repo } = atHome(t)
  stopped(box, repo, (name) => `chmod 000 ~/.claude/harness/${name[0]}?${name.slice(2)}/shop/6.json`)
})

test('a person can trust that a brace list naming the folder among others is stopped: `chmod 000 ~/.claude/harness/{graph,x}/shop/6.json`', (t) => {
  const { box, repo } = atHome(t)
  stopped(box, repo, (name) => `chmod 000 ~/.claude/harness/{${name},x}/shop/6.json`)
})

test('a person can trust that a wildcard in a path relative to the harness home, after a `cd` into it, is stopped: `cd ~/.claude/harness && chmod 000 gr*/shop/6.json`', (t) => {
  const { box, repo } = atHome(t)
  stopped(box, repo, (name) => `cd ~/.claude/harness && chmod 000 ${name.slice(0, 2)}*/shop/6.json`)
})

test('a person can trust that a variable after the harness home spelled as `$HARNESS_HOME` is stopped, whatever the variable holds: `chmod 000 $HARNESS_HOME/$f/shop/6.json`', (t) => {
  const { box, repo } = atHome(t)
  stopped(box, repo, () => 'chmod 000 $HARNESS_HOME/$f/shop/6.json')
})
