/**
 * #12 · [Task] The global rules load as a short map, with detail on demand:
 * every session starts with a short guide holding the rules that apply to
 * every message, and the harness loads the rest when the work calls for it.
 *
 * What a hook adds reaches only the agent it ran for: a subagent did not see
 * the text the main session's hooks added (the 2026-11-10 probe on the
 * issue). So a topic added to the main session is not in a subagent's
 * context, and each agent is tracked on its own, by the `agent_id` Claude
 * Code sends with a subagent's calls.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { AGENT, COMMITS, bashPayload, promptPayload, runTopicsHook, topicsErrors, writeDetail } from './helpers/topics.mjs'

test('a subagent is handed the rules its own work calls for, even when the main session already has them, and each agent is tracked apart', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, COMMITS)

  assert.ok(runTopicsHook(box, promptPayload({ cwd: repo, prompt: 'commit it when the tests pass' })).context?.includes(COMMITS.body), 'the main session gets the topic from its prompt')
  assert.equal(runTopicsHook(box, bashPayload(repo, 'git commit -m one')).answer, null, 'so its commit runs at once')

  const sub = runTopicsHook(box, bashPayload(repo, 'git commit -m two', { agentId: AGENT }))
  assert.ok(sub.denied?.includes(COMMITS.body), 'a subagent never saw the main session\'s text, so its first commit is refused with the topic attached')
  assert.equal(runTopicsHook(box, bashPayload(repo, 'git commit -m two', { agentId: AGENT })).answer, null, 'and its second runs')

  const other = runTopicsHook(box, bashPayload(repo, 'git commit -m three', { agentId: 'a3434343434343434' }))
  assert.ok(other.denied?.includes(COMMITS.body), 'another subagent of the same session is tracked apart again')
  assert.equal(runTopicsHook(box, bashPayload(repo, 'git commit -m four')).answer, null, 'and the main session is untouched by either')

  const otherSession = runTopicsHook(box, bashPayload(repo, 'git commit -m five', { sessionId: 'bbbbbbbb-2222-4333-8444-555555555555', agentId: AGENT }))
  assert.ok(otherSession.denied, 'an agent id is tracked within its own session only')
  assert.deepEqual(topicsErrors(box), [])
})
