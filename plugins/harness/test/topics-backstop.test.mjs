/**
 * #12 · [Task] The global rules load as a short map, with detail on demand:
 * every session starts with a short guide holding the rules that apply to
 * every message, and the harness loads the rest when the work calls for it.
 *
 * How to test, step 3 (negative): an agent runs `git commit` with the rules
 * about commits not yet in its context. The first call is refused with those
 * rules attached, and the same command then runs. Text a `PreToolUse` hook
 * adds without refusing arrives after the command has run (the 2026-11-10
 * probe on the issue), so a refusal is the only way to have the rules read
 * first; the deny reason reaches the model in full (the 2026-11-13 probe).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { sandbox } from './helpers/sandbox.mjs'
import { AGENTS, COMMITS, PULLS, bashPayload, callPayload, runTopicsHook, topicsErrors, writeDetail } from './helpers/topics.mjs'

test('an agent that runs git commit without the rules about commits is refused once, with those rules attached, and the same command then runs', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  for (const fixture of [COMMITS, PULLS, AGENTS]) writeDetail(box, fixture)

  const first = runTopicsHook(box, bashPayload(repo, 'git commit -m "fix the total"'))
  assert.ok(first.denied, 'the first git commit is refused')
  assert.ok(first.denied.includes(COMMITS.body), 'with the rules about commits attached, word for word')
  assert.match(first.denied, /~\/\.claude\/rules-detail\/branches-and-commits\.md/, 'naming the file they came from')
  assert.match(first.denied, /same call again/, 'and telling the agent to make the same call again')
  assert.match(first.denied, /Nothing was run/, 'and that nothing ran, so there is nothing to undo or work around')
  assert.ok(!first.denied.includes('FIXTURE-PULLS'), 'only the topic the command needs')

  assert.equal(runTopicsHook(box, bashPayload(repo, 'git commit -m "fix the total"')).answer, null, 'the same command then runs')
  assert.equal(runTopicsHook(box, bashPayload(repo, 'git commit --amend --no-edit')).answer, null, 'and so does any later commit')

  for (const line of ['ls src', 'git status', 'echo "git push is next"', 'git log --grep commit']) {
    assert.equal(runTopicsHook(box, bashPayload(repo, line)).answer, null, `a command that needs no topic is never refused: ${line}`)
  }

  const hidden = runTopicsHook(box, bashPayload(repo, 'cd src && rtk git push origin feat/12-topics'))
  assert.ok(hidden.denied?.includes(PULLS.body), 'a command is found behind cd and rtk, as every hook of the harness reads a line')
})

test('a tool, and a file tool writing a path, can each call for a topic, and a call that needs none is never refused', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, AGENTS)

  const agent = runTopicsHook(box, callPayload({ cwd: repo, tool: 'Agent', input: { description: 'review', prompt: 'review the diff', subagent_type: 'general-purpose' } }))
  assert.ok(agent.denied?.includes(AGENTS.body), 'starting a subagent calls for the topic its tools name')

  const other = 'aaaaaaaa-2222-4333-8444-555555555555'
  assert.equal(runTopicsHook(box, callPayload({ cwd: repo, tool: 'Edit', input: { file_path: join(repo, 'src', 'total.mjs'), old_string: 'a', new_string: 'b' }, sessionId: other })).answer, null, 'an edit outside docs/ needs nothing')
  assert.equal(runTopicsHook(box, callPayload({ cwd: repo, tool: 'Read', input: { file_path: join(repo, 'docs', 'guide.md') }, sessionId: other })).answer, null, 'reading a file under docs/ writes nothing there')
  const write = runTopicsHook(box, callPayload({ cwd: repo, tool: 'Write', input: { file_path: 'docs/guide.md', content: 'x' }, sessionId: other }))
  assert.ok(write.denied?.includes(AGENTS.body), 'a relative path is read from the call\'s directory, and writing under docs/ calls for the topic')
  assert.deepEqual(topicsErrors(box), [])
})
