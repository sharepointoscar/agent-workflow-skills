/**
 * #10 · [Task] A new session inherits the state of the task, not a retelling.
 *
 * Ruling of 2026-11-11: a pending approval, a failure or a decision can be
 * marked resolved, with a short note and a time. A resolved entry stays in
 * the record, and a new session is told the open entries first and the
 * resolved ones in one line. The tool server, the hook before each call and
 * the hook that starts a session are run as the child processes Claude Code
 * starts, in real repositories. Nothing is mocked.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { INITIALIZE, INITIALIZED, STATE_HOOK, callTool, recordState, serve } from './helpers/state-server.mjs'

const STATE_COMMAND = join(PLUGIN_ROOT, 'scripts', 'state.mjs')
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
const SESSION = '55555555-6666-4777-8888-999999999999'

const stateFile = (box, repo, task) => join(box.harnessHome, 'state', repo, `${task}.json`)
const readState = (box, repo, task) => JSON.parse(readFileSync(stateFile(box, repo, task), 'utf8'))
const resolve = (box, cwd, args) => callTool(box, cwd, 'resolve', args)

/** What the state hook hands a session starting in `cwd`. */
function contextAt(box, cwd) {
  const payload = { session_id: SESSION, transcript_path: join(box.projects, 'project', `${SESSION}.jsonl`), cwd, hook_event_name: 'SessionStart', source: 'startup', model: 'claude-test-model-1' }
  const run = spawnSync(process.execPath, [STATE_HOOK], { input: JSON.stringify(payload), env: box.env, encoding: 'utf8', cwd })
  assert.equal(run.status, 0, run.stderr)
  return JSON.parse(run.stdout).hookSpecificOutput.additionalContext
}

test('an agent marks a pending approval, a failure or a decision resolved with a short note, and the entry stays in the record with the note and the time', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  box.fakeGh({ issue: null }) // the tests may not talk to GitHub

  const { answer } = serve(box, repo, [INITIALIZE, INITIALIZED, { jsonrpc: '2.0', id: 1, method: 'tools/list' }])
  const tools = answer(1).result.tools
  assert.deepEqual(tools.map((tool) => tool.name), ['record', 'resolve', 'show'])
  const schema = tools[1].inputSchema
  assert.deepEqual(schema.required, ['kind', 'entry', 'note'])
  assert.deepEqual(schema.properties.kind.enum, ['approval', 'decision', 'failure'])
  assert.equal(schema.properties.entry.type, 'integer')
  assert.equal(schema.properties.entry.minimum, 1)
  assert.equal(schema.properties.note.type, 'string')
  assert.equal(schema.additionalProperties, false)
  assert.match(tools[1].description, /resolved/)

  recordState(box, repo, 'approval', 'Merging the branch into main')
  recordState(box, repo, 'failure', 'The suite timed out on the lock test')
  recordState(box, repo, 'decision', 'Use one state file per task')
  recordState(box, repo, 'artifact', 'plugins/harness/lib/state.mjs')

  assert.deepEqual(resolve(box, repo, { kind: 'approval', entry: 1, note: 'Bear approved the merge in chat' }), { text: 'Pending approval 1 resolved for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.', isError: false, error: null })
  assert.equal(resolve(box, repo, { kind: 'failure', entry: 1, note: 'Fixed by raising the lock timeout' }).text, 'Failure 1 resolved for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.')
  assert.equal(resolve(box, repo, { kind: 'decision', entry: 1, note: 'Replaced: one file per task and host' }).text, 'Decision 1 resolved for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.')

  const stored = readState(box, 'shop', '10')
  assert.equal(stored.pending_approvals.length, 1, 'the resolved entry stays in the record')
  const [approval] = stored.pending_approvals
  assert.equal(approval.text, 'Merging the branch into main')
  assert.match(approval.recorded_at, ISO_TIME)
  assert.deepEqual(Object.keys(approval.resolved), ['note', 'resolved_at'])
  assert.equal(approval.resolved.note, 'Bear approved the merge in chat')
  assert.match(approval.resolved.resolved_at, ISO_TIME)
  assert.equal(stored.failures[0].resolved.note, 'Fixed by raising the lock timeout')
  assert.equal(stored.decisions[0].resolved.note, 'Replaced: one file per task and host')
  assert.equal(stored.artifacts[0].resolved, undefined)
  assert.equal(stored.updated_at, stored.decisions[0].resolved.resolved_at, 'resolving is a change to the record')

  // Resolving it again changes nothing, and says when it was resolved.
  const before = readFileSync(stateFile(box, 'shop', '10'), 'utf8')
  const again = resolve(box, repo, { kind: 'approval', entry: 1, note: 'Approved twice' })
  assert.equal(again.isError, false)
  assert.equal(again.text, `Pending approval 1 of issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop was already resolved (${approval.resolved.resolved_at}): nothing changed.`)
  assert.equal(readFileSync(stateFile(box, 'shop', '10'), 'utf8'), before, 'byte for byte')

  // A person and an agent both see it resolved, with the note.
  const line = new RegExp(`^ {4}1\\. Merging the branch into main \\(\\d{4}-[^)]+\\), resolved ${approval.resolved.resolved_at.replace(/\./g, '\\.')}: Bear approved the merge in chat$`, 'm')
  assert.match(callTool(box, repo, 'show').text, line)
  const shown = spawnSync(process.execPath, [STATE_COMMAND, 'show', '--offline'], { cwd: repo, env: box.env, encoding: 'utf8' }).stdout
  assert.match(shown, line)
  assert.match(shown, /^- Waiting for a person's approval: 1, 1 of them resolved$/m)
  assert.match(shown, /^- Artifacts: 1\n/m)

  // Asked for again after it was resolved, an approval is a new wait.
  assert.equal(recordState(box, repo, 'approval', 'Merging the branch into main').text, 'Pending approval recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.')
  assert.deepEqual(readState(box, 'shop', '10').pending_approvals.map((entry) => entry.resolved?.note ?? null), ['Bear approved the merge in chat', null])
})

test('a new session is told the open entries first, numbered as the record numbers them, and the resolved ones in one line', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  box.fakeGh({ issue: null })
  recordState(box, repo, 'approval', 'Merging the branch into main')
  recordState(box, repo, 'approval', 'Deleting the old branch')
  recordState(box, repo, 'decision', 'Use one state file per task')
  recordState(box, repo, 'failure', 'The suite timed out on the lock test')
  recordState(box, repo, 'failure', 'The live run could not reach GitHub')
  recordState(box, repo, 'step', 'Waiting for the old branch to be deleted')
  resolve(box, repo, { kind: 'approval', entry: 1, note: 'Bear approved the merge in chat' })
  resolve(box, repo, { kind: 'failure', entry: 1, note: 'Fixed by raising the lock timeout' })

  const context = contextAt(box, repo)
  const lines = context.split('\n')

  assert.match(context, /^Waiting for a person's approval \(1 open, 1 resolved\):\n2\. Deleting the old branch$/m, 'the open one, under the number the record gives it')
  assert.match(context, /^Decisions \(1\):\n1\. Use one state file per task$/m)
  assert.match(context, /^Failures \(1 open, 1 resolved\):\n2\. The live run could not reach GitHub$/m)
  assert.match(context, /^Artifacts \(0\): none recorded\.$/m)

  const resolvedLines = lines.filter((line) => line.startsWith('Resolved'))
  assert.equal(resolvedLines.length, 1, 'the resolved ones are one line')
  assert.match(resolvedLines[0], /^Resolved \(2\), the newest first: failure 1 "The suite timed out on the lock test", resolved \d{4}-[^:]+:\d\d:\d\d\.\d{3}Z: Fixed by raising the lock timeout; pending approval 1 "Merging the branch into main", resolved \d{4}-[^:]+:\d\d:\d\d\.\d{3}Z: Bear approved the merge in chat$/)
  assert.ok(lines.indexOf(resolvedLines[0]) > lines.findIndex((line) => line.startsWith('Artifacts (')), 'after every open entry')
  assert.ok(!lines.includes('1. Merging the branch into main'), 'a resolved entry is not listed with the open ones')
  assert.match(context, /`mcp__plugin_harness_state__resolve` tool/, 'and the session is told how to resolve one')
  assert.ok(context.endsWith('The `mcp__plugin_harness_state__show` tool shows the whole record.'))

  // Everything resolved: the list says none is open.
  resolve(box, repo, { kind: 'approval', entry: 2, note: 'Deleted by Bear' })
  assert.match(contextAt(box, repo), /^Waiting for a person's approval \(0 open, 2 resolved\): none open\.$/m)
})

test('a resolve the tool cannot carry out is refused with what to send instead, and nothing changes', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  box.fakeGh({ issue: null })

  const none = resolve(box, repo, { kind: 'approval', entry: 1, note: 'Approved' })
  assert.equal(none.isError, true)
  assert.equal(none.text, 'Issue #10 (its title is not known: no state is recorded for it yet) in shop has no pending approvals, so there is no pending approval 1. Nothing was resolved.')
  assert.deepEqual(box.files().filter((file) => file.startsWith('state/')), [], 'no state file is started to resolve nothing')

  recordState(box, repo, 'approval', 'Merging the branch into main')
  recordState(box, repo, 'artifact', 'plugins/harness/lib/state.mjs')
  const before = readFileSync(stateFile(box, 'shop', '10'), 'utf8')

  const refusals = [
    [{ kind: 'approval', entry: 3, note: 'Approved' }, 'Issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop has 1 pending approval, so there is no pending approval 3. Nothing was resolved.'],
    [{ kind: 'artifact', entry: 1, note: 'Done' }, '`kind` is one of approval, decision, failure, and "artifact" is none of them: only a pending approval, a decision or a failure is resolved. Nothing was resolved.'],
    [{ kind: 'step', entry: 1, note: 'Done' }, '`kind` is one of approval, decision, failure, and "step" is none of them: only a pending approval, a decision or a failure is resolved. Nothing was resolved.'],
    [{ entry: 1, note: 'Approved' }, 'The resolve tool needs `kind`: one of approval, decision, failure. Nothing was resolved.'],
    [{ kind: 'approval', note: 'Approved' }, 'The resolve tool needs `entry`: the number the record gives the entry. Nothing was resolved.'],
    [{ kind: 'approval', entry: 0, note: 'Approved' }, '`entry` is a whole number from 1, the number the record gives the entry, and this is 0. Nothing was resolved.'],
    [{ kind: 'approval', entry: 1.5, note: 'Approved' }, '`entry` is a whole number from 1, the number the record gives the entry, and this is 1.5. Nothing was resolved.'],
    [{ kind: 'approval', entry: '1', note: 'Approved' }, '`entry` is a whole number from 1, the number the record gives the entry, and this is text. Nothing was resolved.'],
    [{ kind: 'approval', entry: 1 }, 'The resolve tool needs `note`: how it was resolved, one line of at most 200 characters. Nothing was resolved.'],
    [{ kind: 'approval', entry: 1, note: 7 }, '`note` is text, and this is a number. Nothing was resolved.'],
    [{ kind: 'approval', entry: 1, note: ' \n ' }, 'No note was given on how it was resolved, so nothing was resolved.'],
    [{ kind: 'approval', entry: 1, note: 'n'.repeat(201) }, 'The note is at most 200 characters and this one is 201. Say it shorter; nothing was resolved.'],
    [{ kind: 'approval', entry: 1, note: 'Approved', text: 'Merging' }, 'The resolve tool takes no `text`. It takes kind, entry and note. Nothing was resolved.'],
  ]
  for (const [args, message] of refusals) {
    const refused = resolve(box, repo, args)
    assert.equal(refused.error, null, 'a refusal is a result the agent reads, not a protocol error')
    assert.equal(refused.isError, true, JSON.stringify(args))
    assert.equal(refused.text, message)
  }
  assert.equal(readFileSync(stateFile(box, 'shop', '10'), 'utf8'), before, 'nothing changed')
  assert.equal(resolve(box, repo, { kind: 'approval', entry: 1, note: 'n'.repeat(200) }).isError, false, 'a note of exactly the longest length is taken')
})
