/**
 * #10 · [Task] A new session inherits the state of the task, not a retelling.
 *
 * Work named by a `HARNESS-TASK` line: the first line of the session's first
 * prompt, or of a subagent's brief. The line names the task the way it names
 * it for the receipt, so the state and the receipt agree on which task it is.
 *
 * The transcripts are written in the shape Claude Code 2.1.311 writes them
 * (`helpers/transcript.mjs`); a subagent's is the file of its own under the
 * session's `subagents` folder, every line of it marked `isSidechain`, as seen
 * live on 2026-11-11. The hook, the tool server and git are real; GitHub is a
 * stand-in `gh` first on PATH.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sandbox } from './helpers/sandbox.mjs'
import { callTool, recordState, runHook } from './helpers/state-server.mjs'
import { Transcript, transcriptPaths } from './helpers/transcript.mjs'

const SESSION = '77777777-8888-4999-8aaa-bbbbbbbbbbbb'
const SUBAGENT = 'a5b6c7d8e9f0a1b2c'
const ISSUE_41 = { title: '[Task] Rename the receipt command', body: '## Use case\n\nA person who asks for a receipt types one short command and gets it.\n' }

/** A checkout of acme/shop on GitHub, on `branch`, then detached when `detach` is set. */
function checkout(box, { branch = 'feat/41-rename-receipt', detach = true } = {}) {
  const repo = box.repo('shop', branch)
  box.git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git')
  if (detach) box.git(repo, 'checkout', '-q', '--detach')
  return repo
}

/** The session's transcript, whose first prompt is `prompt`, and the paths of its subagents' transcripts. */
function session(box, cwd, prompt) {
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  new Transcript({ sessionId: SESSION, cwd, branch: 'HEAD' }).prompt(prompt).say('On it.').write(paths.main)
  return paths
}

/** A subagent's own transcript, whose first line is its brief, as Claude Code writes it before the subagent's first tool call. */
function subagent(paths, cwd, brief, agentId = SUBAGENT) {
  new Transcript({ sessionId: SESSION, cwd, branch: 'HEAD', agentId, agentType: 'general-purpose' }).prompt(brief).write(paths.subagent(agentId))
}

/** What the state hook hands a session that starts, is resumed or is compacted in `cwd`; `null` when it adds nothing. */
function startContext(box, cwd, transcriptPath, source = 'startup') {
  const run = runHook(box, { session_id: SESSION, transcript_path: transcriptPath, cwd, hook_event_name: 'SessionStart', source, model: 'claude-test-model-1' })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stderr, '')
  return run.stdout ? JSON.parse(run.stdout).hookSpecificOutput.additionalContext : null
}

const readState = (box, ...parts) => JSON.parse(readFileSync(join(box.harnessHome, 'state', ...parts), 'utf8'))

test('on a detached HEAD, an agent whose first prompt starts with a HARNESS-TASK line records under that task, and the session is handed its state when it is resumed', (t) => {
  // Ruling of 2026-11-11: on a detached HEAD, state is filed only when the prompt or brief has a HARNESS-TASK line.
  const box = sandbox(t)
  const repo = checkout(box)
  box.fakeGh({ issue: ISSUE_41 })
  const paths = session(box, repo, 'HARNESS-TASK acme/shop#41\nRename the receipt command.')
  const asSession = { transcriptPath: paths.main, sessionId: SESSION }

  assert.equal(recordState(box, repo, 'decision', 'Keep the old name as an alias', asSession).text, 'Decision recorded for issue #41 in github.com/acme/shop.')
  assert.equal(recordState(box, repo, 'step', 'Renaming the command', asSession).text, 'Step set for issue #41 in github.com/acme/shop.')

  assert.deepEqual(box.files(), ['state/github.com/acme/shop/41.json'], 'one record, filed where a checkout on the branch would file it')
  const stored = readState(box, 'github.com', 'acme', 'shop', '41.json')
  assert.equal(stored.branch, null, 'no branch was checked out')
  assert.equal(stored.issue_info.title, '[Task] Rename the receipt command', 'the title is asked for in the checkout the line names')
  assert.deepEqual(box.ghCalls().map(({ args, cwd }) => ({ args, cwd })), [{ args: ['issue', 'view', '41', '--json', 'title,body'], cwd: repo }])

  for (const source of ['resume', 'compact']) {
    const context = startContext(box, repo, paths.main, source)
    assert.ok(context, `a ${source}d session is handed the state`)
    assert.match(context, /^Task: issue #41 · "\[Task\] Rename the receipt command", repository github\.com\/acme\/shop$/m, source)
    assert.match(context, /^Current step \(set .+\): Renaming the command$/m, source)
    assert.match(context, /^1\. Keep the old name as an alias$/m, source)
  }
})

test("on a detached HEAD, a subagent whose brief starts with a HARNESS-TASK line records under the brief's task, and one whose brief has none records under the session's", (t) => {
  // Ruling of 2026-11-11: the line of the brief names the subagent's task. One
  // with no line of its own that works where its session does is filed under
  // the session's line, as its receipt is.
  const box = sandbox(t)
  const repo = checkout(box)
  box.fakeGh({ issue: null })
  const paths = session(box, repo, 'HARNESS-TASK acme/shop#41\nRename the receipt command.')
  subagent(paths, repo, 'HARNESS-TASK acme/shop#42\nFix the total on the receipt.')
  subagent(paths, repo, 'Read the README and say what it covers.', 'a0a0a0a0a0a0a0a0a')
  const as = (agentId) => ({ transcriptPath: paths.main, sessionId: SESSION, agentId, agentType: 'general-purpose' })

  assert.equal(recordState(box, repo, 'decision', 'Round the total half up', as(SUBAGENT)).text, 'Decision recorded for issue #42 in github.com/acme/shop.')
  assert.equal(recordState(box, repo, 'decision', 'The README covers the receipt', as('a0a0a0a0a0a0a0a0a')).text, 'Decision recorded for issue #41 in github.com/acme/shop.')

  assert.deepEqual(box.files(), ['state/github.com/acme/shop/41.json', 'state/github.com/acme/shop/42.json'])
  assert.deepEqual(readState(box, 'github.com', 'acme', 'shop', '42.json').decisions.map((entry) => entry.text), ['Round the total half up'])
  assert.deepEqual(readState(box, 'github.com', 'acme', 'shop', '41.json').decisions.map((entry) => entry.text), ['The README covers the receipt'])
})

test('a HARNESS-TASK line names the task even on a branch named for another one, as it does for the receipt', (t) => {
  // Ruling of 2026-11-11: the line outranks the branch, as it does when the receipt is filed.
  const box = sandbox(t)
  const repo = checkout(box, { branch: 'feat/41-rename-receipt', detach: false })
  const paths = session(box, repo, 'HARNESS-TASK acme/shop#43\nWork on the refund screen from this checkout.')

  assert.equal(recordState(box, repo, 'step', 'Drafting the refund screen', { transcriptPath: paths.main, sessionId: SESSION }).text, 'Step set for issue #43 in github.com/acme/shop.')
  assert.deepEqual(box.files(), ['state/github.com/acme/shop/43.json'])
  assert.equal(readState(box, 'github.com', 'acme', 'shop', '43.json').branch, 'feat/41-rename-receipt', 'the branch it was recorded from is kept as such')
  assert.match(startContext(box, repo, paths.main, 'resume'), /^Task: issue #43 /m)
})

test('on a detached HEAD with no HARNESS-TASK line nothing is filed, the agent is told why in one sentence, and the session start says so without logging an error', (t) => {
  // Ruling of 2026-11-11: otherwise nothing is filed and the agent is told why in one sentence.
  const box = sandbox(t)
  const repo = checkout(box)
  const paths = session(box, repo, 'Rename the receipt command.')

  const refused = callTool(box, repo, 'record', { kind: 'decision', text: 'Keep the old name as an alias' }, { transcriptPath: paths.main, sessionId: SESSION })
  assert.equal(refused.isError, true)
  assert.equal(refused.text, "HEAD is on no branch (a detached HEAD) and this agent's prompt or brief does not start with a HARNESS-TASK line, so there is no task to keep state for and nothing was recorded.")

  const sentence = "HEAD is on no branch (a detached HEAD), so no branch names the task here: the harness keeps the state of this work only when the session's first prompt starts with a HARNESS-TASK line that names it."
  assert.equal(startContext(box, repo, join(box.projects, 'project', 'not-written-yet.jsonl'), 'startup'), sentence, 'at startup, before any prompt')
  assert.equal(startContext(box, repo, paths.main, 'resume'), sentence, 'and when the first prompt has no line')

  const malformed = session(box, repo, 'HARNESS-TASK acme/shop 41\nRename the receipt command.')
  const told = callTool(box, repo, 'record', { kind: 'decision', text: 'Keep the old name as an alias' }, { transcriptPath: malformed.main, sessionId: SESSION })
  assert.equal(told.isError, true)
  assert.match(told.text, /^HEAD is on no branch \(a detached HEAD\) and the first line of this agent's prompt or brief starts with HARNESS-TASK but is not in the form HARNESS-TASK <owner>\/<repo>#<issue>, or /)
  assert.match(told.text, /, so there is no task to keep state for and nothing was recorded\.$/)

  assert.deepEqual(box.files(), [], 'nothing filed, and nothing logged: there was no fault')
})
