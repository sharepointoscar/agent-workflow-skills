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
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { sandbox } from './helpers/sandbox.mjs'
import { AGENT, COMMITS, SESSION, bashPayload, promptPayload, runTopicsHook, sessionStartPayload, topicsErrors, writeDetail } from './helpers/topics.mjs'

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

  // Claude Code sends the same compaction event for every agent of the session, with no agent_id
  // (the 2026-11-14 probe): no event says whose conversation was compacted, so every agent is
  // handed its topic again. Bear's ruling of 2026-11-14 on #12.
  assert.ok(runTopicsHook(box, bashPayload(repo, 'git commit -m four', { agentId: AGENT })).denied)
  assert.equal(runTopicsHook(box, bashPayload(repo, 'git commit -m four', { agentId: AGENT })).answer, null, 'the subagent has the topic now')
  start('compact')
  assert.ok(runTopicsHook(box, bashPayload(repo, 'git commit -m five', { agentId: AGENT })).denied?.includes(COMMITS.body), 'after a compaction the subagent is handed the topic again')
  assert.ok(runTopicsHook(box, bashPayload(repo, 'git commit -m six')).denied?.includes(COMMITS.body), 'and so is the main session')
  assert.deepEqual(topicsErrors(box), [])
})

test('a compaction or a clear of any agent of a session, sent with no agent_id as Claude Code sends it, hands every agent of that session its topics again, and no agent of another session', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, COMMITS)
  const other = 'cccccccc-2222-4333-8444-555555555555'
  const second = 'a5656565656565656'
  const call = (options) => runTopicsHook(box, bashPayload(repo, 'git commit -m x', options))
  const agents = [{}, { agentId: AGENT }, { agentId: second }, { sessionId: other }, { sessionId: other, agentId: AGENT }]
  const handOver = () => {
    for (const options of agents) {
      call(options)
      assert.equal(call(options).answer, null, `handed over: ${JSON.stringify(options)}`)
    }
  }

  for (const source of ['compact', 'clear']) {
    handOver()
    // What the probe of 2026-11-14 saw Claude Code send when a subagent's conversation was compacted.
    const event = { ...sessionStartPayload({ cwd: repo, source }), prompt_id: 'prompt-compact', model: 'claude-test-model-1' }
    assert.equal(event.agent_id, undefined, 'the event names no agent')
    assert.equal(runTopicsHook(box, event).answer, null, `SessionStart (${source}) says nothing`)
    for (const options of [{ agentId: AGENT }, { agentId: second }, {}]) {
      assert.ok(call(options).denied?.includes(COMMITS.body), `after a ${source}, ${JSON.stringify(options)} is handed the topic again`)
    }
    for (const options of [{ sessionId: other }, { sessionId: other, agentId: AGENT }]) {
      assert.equal(call(options).answer, null, `a ${source} of one session leaves another as it was: ${JSON.stringify(options)}`)
    }
  }
  assert.deepEqual(topicsErrors(box), [])
})

test('a compaction removes only the records of the session: a file still being written and a lock beside them are left, and a session with no records has nothing to remove', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, COMMITS)

  // Nothing is kept yet for any session: a compaction or a clear has nothing to do, and says nothing.
  for (const source of ['compact', 'clear']) {
    assert.equal(runTopicsHook(box, sessionStartPayload({ cwd: repo, source })).answer, null, `SessionStart (${source}) with no records at all says nothing`)
  }
  assert.ok(!existsSync(join(box.harnessHome, 'topics')), 'and makes no folder')
  // Another session has records; this one has none.
  assert.ok(runTopicsHook(box, bashPayload(repo, 'git commit -m x', { sessionId: 'cccccccc-2222-4333-8444-555555555555' })).denied)
  assert.equal(runTopicsHook(box, sessionStartPayload({ cwd: repo, source: 'compact' })).answer, null, 'a session with no folder of its own has nothing to remove')
  assert.deepEqual(topicsErrors(box), [], 'and nothing goes wrong')

  for (const options of [{}, { agentId: AGENT }]) {
    assert.ok(runTopicsHook(box, bashPayload(repo, 'git commit -m y', options)).denied)
    assert.equal(runTopicsHook(box, bashPayload(repo, 'git commit -m y', options)).answer, null)
  }
  const folder = join(box.harnessHome, 'topics', SESSION)
  // What a writer leaves in the folder while it works: the file it renames into place, and the lock
  // of a new subagent's first record, taken by a process still running (this one) before the record exists.
  const writing = `main.json.${process.pid + 1}.tmp`
  writeFileSync(join(folder, writing), '{"version":1,"added":[],"held":[],"unfound":[],"reported":[]}\n')
  const lock = 'agent-a9898989898989898.json.lock'
  mkdirSync(join(folder, lock))
  writeFileSync(join(folder, lock, `owner-${process.pid}-0123456789ab`), `${JSON.stringify({ pid: process.pid, host: hostname(), taken_at: new Date().toISOString() })}\n`)
  assert.equal(runTopicsHook(box, sessionStartPayload({ cwd: repo, source: 'compact' })).answer, null)
  assert.deepEqual(readdirSync(folder).sort(), [lock, writing].sort(), 'the records are removed, and the file being written and the lock are left as they are')
  assert.deepEqual(topicsErrors(box), [], 'neither is read as a record')
})

test('a session id of one dot or two is filed in a folder of its own under topics/, so its records never land beside the harness settings, and its compaction removes nothing of anyone else', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, COMMITS)
  // The person's harness settings, in the folder two dots would point at from a session's folder.
  const settings = join(box.harnessHome, 'config.json')
  mkdirSync(box.harnessHome, { recursive: true })
  writeFileSync(settings, '{"note":"the person\'s own harness settings"}\n')
  const other = 'cccccccc-2222-4333-8444-555555555555'
  assert.ok(runTopicsHook(box, bashPayload(repo, 'git commit -m x', { sessionId: other })).denied)
  assert.equal(runTopicsHook(box, bashPayload(repo, 'git commit -m x', { sessionId: other })).answer, null, 'another session has its topic')

  for (const sessionId of ['..', '.']) {
    assert.ok(runTopicsHook(box, bashPayload(repo, 'git commit -m y', { sessionId })).denied?.includes(COMMITS.body), `the session "${sessionId}" is handed the topic`)
    assert.equal(runTopicsHook(box, bashPayload(repo, 'git commit -m y', { sessionId })).answer, null, `and the session "${sessionId}" counts it as handed over`)
    assert.ok(!existsSync(join(box.harnessHome, 'main.json')), `the record of the session "${sessionId}" is not in the harness home itself`)
    assert.ok(!existsSync(join(box.harnessHome, 'topics', 'main.json')), `nor in topics/ itself`)
    assert.equal(runTopicsHook(box, sessionStartPayload({ cwd: repo, source: 'compact', sessionId })).answer, null)
    assert.ok(existsSync(settings), `a compaction of the session "${sessionId}" leaves the person's harness settings`)
    assert.ok(runTopicsHook(box, bashPayload(repo, 'git commit -m z', { sessionId })).denied?.includes(COMMITS.body), `and hands the session "${sessionId}" its topic again`)
  }
  const folders = readdirSync(join(box.harnessHome, 'topics'))
  assert.equal(folders.length, 3, `one folder for each of the three sessions: ${folders.join(', ')}`)
  assert.ok(folders.every((name) => name !== '.' && name !== '..' && !name.endsWith('.json')), 'each is a folder name of its own')
  assert.equal(runTopicsHook(box, bashPayload(repo, 'git commit -m x', { sessionId: other })).answer, null, 'the other session still has its topic')
  assert.deepEqual(topicsErrors(box), [])
})
