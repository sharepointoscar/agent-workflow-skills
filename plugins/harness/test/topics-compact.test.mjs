/**
 * #12 · [Task] The global rules load as a short map, with detail on demand:
 * every session starts with a short guide holding the rules that apply to
 * every message, and the harness loads the rest when the work calls for it.
 *
 * A topic is in an agent's context from the moment it is added until the
 * conversation is compacted or cleared, when Claude Code runs `SessionStart`
 * with `compact` or `clear` as its source. So a topic is added once, and once
 * more after each of those.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { AGENT, COMMITS, bashPayload, promptPayload, runTopicsHook, sessionStartPayload, topicsErrors, writeDetail } from './helpers/topics.mjs'

test('a topic already added is not added again, and after the conversation is compacted or cleared it is added again', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, COMMITS)
  const prompt = (text) => runTopicsHook(box, promptPayload({ cwd: repo, prompt: text }))
  const start = (source) => assert.equal(runTopicsHook(box, sessionStartPayload({ cwd: repo, source })).answer, null, `SessionStart (${source}) says nothing`)

  assert.ok(prompt('commit this').context?.includes(COMMITS.body), 'added the first time')
  assert.equal(prompt('commit that too').answer, null, 'not added again: it is in context already')
  assert.equal(runTopicsHook(box, bashPayload(repo, 'git commit -m one')).answer, null, 'and the commit is not refused for it')

  for (const source of ['startup', 'resume']) {
    start(source)
    assert.equal(prompt('commit again').answer, null, `${source} keeps what the conversation holds, so the topic is not added again`)
  }

  start('compact')
  assert.ok(prompt('commit this').context?.includes(COMMITS.body), 'after a compaction the topic is added again')
  assert.equal(runTopicsHook(box, bashPayload(repo, 'git commit -m two')).answer, null, 'and counts as added')

  start('clear')
  const refused = runTopicsHook(box, bashPayload(repo, 'git commit -m three'))
  assert.ok(refused.denied?.includes(COMMITS.body), 'after the conversation is cleared, the backstop hands the topic over again')
  assert.equal(runTopicsHook(box, bashPayload(repo, 'git commit -m three')).answer, null)

  // A subagent's conversation is its own: the main session's compaction leaves it as it was.
  assert.ok(runTopicsHook(box, bashPayload(repo, 'git commit -m four', { agentId: AGENT })).denied)
  start('compact')
  assert.equal(runTopicsHook(box, bashPayload(repo, 'git commit -m five', { agentId: AGENT })).answer, null, 'the subagent still has the topic')
  assert.ok(runTopicsHook(box, bashPayload(repo, 'git commit -m six')).denied, 'the main session does not')
  assert.deepEqual(topicsErrors(box), [])
})
