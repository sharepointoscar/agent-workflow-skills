/**
 * #12 · [Task] The global rules load as a short map, with detail on demand:
 * every session starts with a short guide holding the rules that apply to
 * every message, and the harness loads the rest when the work calls for it.
 *
 * What the harness keeps of the topics each agent has been handed is kept
 * for a week after it last changed, as the retry limit keeps its records,
 * and removed when a session starts, so the harness home does not fill with
 * sessions long over.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { sandbox } from './helpers/sandbox.mjs'
import { COMMITS, bashPayload, runTopicsHook, sessionStartPayload, writeDetail } from './helpers/topics.mjs'

test('the record of a session that has not changed for more than a week is removed when a session starts, and a recent one is kept', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, COMMITS)
  const old = 'eeeeeeee-2222-4333-8444-555555555555'
  const recent = 'ffffffff-2222-4333-8444-555555555555'
  for (const session of [old, recent]) assert.ok(runTopicsHook(box, bashPayload(repo, 'git commit -m x', { sessionId: session })).denied)
  const folder = join(box.harnessHome, 'topics')
  assert.deepEqual(readdirSync(folder).sort(), [old, recent].sort(), 'one folder for each session')

  const eightDaysAgo = (Date.now() - 8 * 24 * 3600 * 1000) / 1000
  for (const entry of [join(folder, old, 'main.json'), join(folder, old)]) utimesSync(entry, eightDaysAgo, eightDaysAgo)
  assert.equal(runTopicsHook(box, sessionStartPayload({ cwd: repo, source: 'startup', sessionId: '99999999-2222-4333-8444-555555555555' })).answer, null)

  assert.ok(!existsSync(join(folder, old)), 'the session over a week old is removed')
  assert.ok(existsSync(join(folder, recent, 'main.json')), 'the recent one is kept')
  assert.equal(runTopicsHook(box, bashPayload(repo, 'git commit -m x', { sessionId: recent })).answer, null, 'and still counts its topic as added')
})
