/**
 * #12 · [Task] The global rules load as a short map, with detail on demand:
 * every session starts with a short guide holding the rules that apply to
 * every message, and the harness loads the rest when the work calls for it.
 *
 * An agent can make several calls in one message, and Claude Code runs the
 * topics hook before each. The rules a call needs are in the conversation
 * only once the refusal that carries them is there, before the call: so of
 * the calls made at the same time, every one that needs a topic not handed
 * over yet is held back, the first with the rules and the others pointing to
 * them, and a call made after the refusal runs.
 *
 * The hook reads the agent's own transcript to know where its call is: the
 * session's `transcript_path` for the session itself, and
 * `<that path without .jsonl>/subagents/agent-<agent id>.jsonl` for a
 * subagent, as Claude Code 2.1.311 sends a subagent's hooks the parent's
 * path (the 2026-11-14 probes). In the session's own transcript the call is
 * there when the hook starts, five times of five; in a subagent's it was
 * written up to 823 ms later, so the hook waits for it up to 3 s.
 *
 * Every line written here is in the shape Claude Code 2.1.311 wrote in the
 * live run of 2026-11-14: one line per call, the calls of one message sharing
 * its id, a refusal written as the call's result with `is_error` and
 * "PreToolUse:<tool> hook error: <reason>", and `api-request-blob` lines that
 * carry the same tool ids and are neither a call nor a result. Ids, paths
 * and text are made up.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { sandbox } from './helpers/sandbox.mjs'
import { AGENT, COMMITS, SESSION, TOPICS_HOOK, bashPayload, promptPayload, runTopicsHook as runWritingTranscript, topicsErrors, writeDetail } from './helpers/topics.mjs'
import { subagentsDir } from '../lib/transcript.mjs'
import { HOLD_LEAD } from '../lib/topics.mjs'

// These tests write each transcript themselves, line by line, as the order of the lines is what they test.
const runTopicsHook = (box, payload) => runWritingTranscript(box, payload, { transcript: false })

let serial = 0
let clock = Date.parse('2026-11-14T06:00:00.000Z')

/** The transcript of one agent of the session, written as Claude Code writes it. */
class Conversation {
  constructor(repo, { agentId = null } = {}) {
    Object.assign(this, { repo, agentId })
    // The path the hook is sent, as `callPayload` sends it, and for a subagent its own transcript beside it.
    this.main = join(repo, '.transcript.jsonl')
    this.path = agentId ? join(subagentsDir(this.main), `agent-${agentId}.jsonl`) : this.main
    mkdirSync(dirname(this.path), { recursive: true })
    this.line({ type: 'user', message: { role: 'user', content: 'commit the fix when the tests pass' } })
  }

  line(entry) {
    clock += 1000
    const line = { parentUuid: null, isSidechain: this.agentId !== null, uuid: `uuid_topics_parallel_${process.pid}_${++serial}`, timestamp: new Date(clock).toISOString(), userType: 'external', entrypoint: 'sdk-cli', cwd: this.repo, sessionId: SESSION, version: '2.1.311', gitBranch: 'feat/12-topics', ...(this.agentId ? { agentId: this.agentId } : {}), ...entry }
    appendFileSync(this.path, `${JSON.stringify(line)}\n`)
  }

  /**
   * One message of the model, with the calls in `payloads`: one line for each, all with the message's id.
   * `id` writes more calls of a message already begun. Returns the message's id.
   */
  message(payloads, id = `msg_topics_parallel_${++serial}`) {
    for (const payload of payloads) {
      this.line({ type: 'assistant', message: { id, type: 'message', role: 'assistant', content: [{ type: 'tool_use', id: payload.tool_use_id, name: payload.tool_name, input: payload.tool_input, caller: { type: 'direct' } }], stop_reason: 'tool_use' } })
    }
    return id
  }

  /** The result Claude Code writes for a call a `PreToolUse` hook denied with `reason`. */
  refused(payload, reason) {
    const text = `PreToolUse:${payload.tool_name} hook error: ${reason}`
    this.line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: text, is_error: true, tool_use_id: payload.tool_use_id }] }, toolUseResult: `Error: ${text}`, toolDenialKind: 'permission-rule', permissionDecision: { decision: 'reject', source: 'hook', reasonType: 'hook', reasonCode: 'hook:PreToolUse' } })
  }

  /** What Claude Code records of the next request: it carries the calls' ids, and it is neither a call nor a result. */
  blob(payloads) {
    appendFileSync(this.path, `${JSON.stringify({ type: 'api-request-blob', sessionId: SESSION, hash: `hash_${++serial}`, message: { role: 'assistant', content: payloads.map((payload) => ({ type: 'tool_use', id: payload.tool_use_id, name: payload.tool_name, input: payload.tool_input, caller: { type: 'direct' } })) } })}\n`)
  }
}

/** Start the topics hook as Claude Code does, without waiting for it. Resolves to what it answered and how long it took. */
function startHook(box, payload) {
  const started = Date.now()
  const child = spawn(process.execPath, [TOPICS_HOOK], { env: box.env, cwd: box.root, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  let err = ''
  child.stdout.on('data', (chunk) => (out += chunk))
  child.stderr.on('data', (chunk) => (err += chunk))
  child.stdin.end(JSON.stringify(payload))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('the topics hook did not answer within 60 s'))
    }, 60000)
    child.on('close', (code) => {
      clearTimeout(timer)
      try {
        assert.equal(code, 0, `the topics hook exits 0 whatever it decides; stderr: ${err}`)
        const answer = out ? JSON.parse(out) : null
        const said = answer?.hookSpecificOutput ?? {}
        resolve({ answer, denied: said.permissionDecision === 'deny' ? said.permissionDecisionReason : null, ms: Date.now() - started })
      } catch (error) {
        reject(error)
      }
    })
  })
}

/** Three calls an agent makes in one message, each needing the topic about commits. */
const threeCalls = (repo, options = {}) => ['git commit -am "fix the total"', 'git checkout -b feat/12-total', 'git commit --amend --no-edit'].map((command) => bashPayload(repo, command, options))

/** What a call held back because another call made at the same time carries its rules says. */
function assertPointsToTheOther(denied, what) {
  assert.ok(denied, `${what}: held back`)
  assert.ok(!denied.includes(COMMITS.body), `${what}: the rules are not handed over twice`)
  assert.ok(!denied.startsWith(HOLD_LEAD), `${what}: it is not the refusal that carries the rules`)
  assert.match(denied, /Nothing was run/, `${what}: nothing ran`)
  assert.match(denied, /at the same time as another call that was held back/, `${what}: it points to the other call's answer`)
  assert.match(denied, /make this call again/, `${what}: it tells the agent to make the call again`)
  assert.match(denied, /~\/\.claude\/rules-detail\/branches-and-commits\.md/, `${what}: it names the rules it needs`)
}

test('of the calls an agent makes at the same time, every one that needs a topic not handed over is held back, one with the rules and the others pointing to it, and the calls made again after the refusals run', async (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, COMMITS)
  const conversation = new Conversation(repo)

  const first = threeCalls(repo)
  conversation.message(first)
  const answers = await Promise.all(first.map((payload) => startHook(box, payload)))
  assert.deepEqual(answers.map((answer) => answer.denied !== null), [true, true, true], 'every call of the message is held back')
  const withRules = answers.filter((answer) => answer.denied.includes(COMMITS.body))
  assert.equal(withRules.length, 1, 'one of them carries the rules')
  assert.ok(withRules[0].denied.startsWith(HOLD_LEAD))
  for (const answer of answers.filter((answer) => answer !== withRules[0])) assertPointsToTheOther(answer.denied, 'another call of the same message')

  // Claude Code writes each refusal as its call's result, then asks the model again.
  first.forEach((payload, index) => conversation.refused(payload, answers[index].denied))
  conversation.blob(first)
  const again = threeCalls(repo)
  conversation.message(again)
  const later = await Promise.all(again.map((payload) => startHook(box, payload)))
  assert.deepEqual(later.map((answer) => answer.answer), [null, null, null], 'made again after the refusals, every call runs')

  assert.equal(runTopicsHook(box, promptPayload({ cwd: repo, prompt: 'commit it' })).answer, null, 'and the topic counts as handed over for a prompt too')
  assert.deepEqual(topicsErrors(box), [])
})

test('a call made at the same time as the call held back with the rules is held back even when that refusal is already written, after it', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, COMMITS)
  const conversation = new Conversation(repo)

  const [held, beside] = threeCalls(repo)
  conversation.message([held, beside])
  const refusal = runTopicsHook(box, held).denied
  assert.ok(refusal?.includes(COMMITS.body), 'the first call is held back with the rules')
  // Claude Code may run the second call's hook after it has written the first call's refusal (the 2026-11-14 probe ran them 800 ms apart).
  conversation.refused(held, refusal)
  conversation.blob([held, beside])
  assertPointsToTheOther(runTopicsHook(box, beside).denied, 'the call written before the refusal')
  conversation.refused(beside, 'held')

  const next = bashPayload(repo, 'git commit -am "fix the total"')
  conversation.message([next])
  assert.equal(runTopicsHook(box, next).answer, null, 'a call of the next message runs: the refusal is before it')
  assert.deepEqual(topicsErrors(box), [])
})

test('a call of the same message as the call held back with the rules is held back even when that refusal is written before it, as the model wrote both calls before it read the refusal', (t) => {
  // Claude Code 2.1.311 starts the first call of a message while the model is still writing the next
  // (its streaming tool executor runs a call as soon as its block arrives), and records the call's
  // result as soon as it is done, before the rest of the message. So a fast refusal can be written
  // between two calls of one message. The calls of one message share the message's id.
  const box = sandbox(t)
  writeDetail(box, COMMITS)
  for (const agentId of [null, AGENT]) {
    const what = agentId ? 'a subagent' : 'the main session'
    const repo = box.repo(agentId ? 'shop-agent' : 'shop', 'feat/12-topics')
    const session = new Conversation(repo)
    const conversation = agentId ? new Conversation(repo, { agentId }) : session
    const [held, beside] = threeCalls(repo, agentId ? { agentId } : {})

    const message = conversation.message([held])
    const refusal = runTopicsHook(box, held).denied
    assert.ok(refusal?.includes(COMMITS.body), `${what}: the first call is held back with the rules`)
    conversation.refused(held, refusal)
    // The model is still writing the same message when the refusal is recorded.
    conversation.message([beside], message)
    const denied = runTopicsHook(box, beside).denied
    assertPointsToTheOther(denied, `${what}: the call of the same message, written after the refusal`)
    conversation.refused(beside, denied)

    const next = bashPayload(repo, 'git commit -am "fix the total"', agentId ? { agentId } : {})
    conversation.message([next])
    assert.equal(runTopicsHook(box, next).answer, null, `${what}: a call of the next message runs, as the model read the refusal before it`)
  }
  assert.deepEqual(topicsErrors(box), [])
})

test('a prompt that calls for a topic just handed over in the refusal of a call adds nothing more, and the next call runs', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, COMMITS)
  const conversation = new Conversation(repo)

  const held = bashPayload(repo, 'git commit -am "fix the total"')
  conversation.message([held])
  const refusal = runTopicsHook(box, held).denied
  assert.ok(refusal?.includes(COMMITS.body), 'the call is held back with the rules')
  conversation.refused(held, refusal)
  // Nothing between the refusal and the person's next prompt: the topic is still held, not yet counted as handed over.
  assert.equal(runTopicsHook(box, promptPayload({ cwd: repo, prompt: 'now commit it' })).answer, null, 'the prompt adds nothing: the rules are in the refusal before it')

  const next = bashPayload(repo, 'git commit -am "fix the total"')
  conversation.message([next])
  assert.equal(runTopicsHook(box, next).answer, null, 'and the next call runs')
  assert.deepEqual(topicsErrors(box), [])
})

test('a subagent\'s calls are read in its own transcript, not in the session\'s', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, COMMITS)
  const session = new Conversation(repo)
  const agent = new Conversation(repo, { agentId: AGENT })

  const [held, beside] = threeCalls(repo, { agentId: AGENT })
  agent.message([held, beside])
  const refusal = runTopicsHook(box, held).denied
  assert.ok(refusal?.includes(COMMITS.body), 'the subagent\'s first call is held back with the rules')
  agent.refused(held, refusal)
  // The session's own transcript says the opposite: the refusal first, the call after it. A hook that read it would let the call run.
  session.refused(held, refusal)
  session.message([beside])
  assertPointsToTheOther(runTopicsHook(box, beside).denied, 'the subagent\'s call of the same message')
  agent.refused(beside, 'held')

  const next = bashPayload(repo, 'git commit -am "fix the total"', { agentId: AGENT })
  agent.message([next])
  assert.equal(runTopicsHook(box, next).answer, null, 'its call of the next message runs')
  assert.deepEqual(topicsErrors(box), [])
})

test('a subagent\'s call that reaches its transcript after the hook starts is waited for, and runs once it is there after the refusal', async (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, COMMITS)
  new Conversation(repo)
  const agent = new Conversation(repo, { agentId: AGENT })

  const held = bashPayload(repo, 'git commit -am "fix the total"', { agentId: AGENT })
  agent.message([held])
  const refusal = runTopicsHook(box, held).denied
  assert.ok(refusal?.includes(COMMITS.body))
  agent.refused(held, refusal)

  const late = bashPayload(repo, 'git commit -am "fix the total"', { agentId: AGENT })
  const answer = startHook(box, late)
  await new Promise((resolve) => setTimeout(resolve, 400))
  agent.message([late])
  const { answer: said, ms } = await answer
  assert.equal(said, null, 'the call runs: once written, it is after the refusal')
  assert.ok(ms >= 400, `the hook waited for the call to be written (${ms} ms)`)
  assert.ok(ms < 2500, `and answered once it was, not at the end of its wait (${ms} ms)`)
  assert.deepEqual(topicsErrors(box), [])
})

test('a subagent\'s call not in its transcript within 3 s is held back once, saying why, and the next such call runs, with the reason in the error log', async (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, COMMITS)
  new Conversation(repo)
  const agent = new Conversation(repo, { agentId: AGENT })

  const held = bashPayload(repo, 'git commit -am "fix the total"', { agentId: AGENT })
  agent.message([held])
  const refusal = runTopicsHook(box, held).denied
  assert.ok(refusal?.includes(COMMITS.body))
  agent.refused(held, refusal)

  const unseen = bashPayload(repo, 'git commit -am "fix the total"', { agentId: AGENT })
  // A line that carries the call's id but is not the call: it is not read as one.
  agent.blob([unseen])
  const once = await startHook(box, unseen)
  assert.ok(once.denied, 'held back')
  assert.ok(once.ms >= 2900, `after waiting 3 s for the call to be written (${once.ms} ms)`)
  assert.ok(!once.denied.includes(COMMITS.body), 'the rules are not handed over twice')
  assert.ok(!once.denied.startsWith(HOLD_LEAD))
  assert.doesNotMatch(once.denied, /at the same time as another call/, 'for a reason of its own')
  assert.match(once.denied, /could not find this call in the conversation/, 'saying the hook could not find the call')
  assert.match(once.denied, /Nothing was run/)
  assert.match(once.denied, /make this call again/i)
  assert.deepEqual(topicsErrors(box), [], 'a call held back is not an error')
  agent.refused(unseen, once.denied)

  const again = await startHook(box, bashPayload(repo, 'git commit -am "fix the total"', { agentId: AGENT }))
  assert.equal(again.answer, null, 'the next call not found runs: the hook holds a call back for this once')
  const logged = topicsErrors(box)
  assert.equal(logged.length, 1, 'and says why in the error log, once')
  assert.equal(logged[0].event, 'PreToolUse')
  assert.match(logged[0].error, /branches-and-commits/, 'naming the topic')
  assert.match(logged[0].error, /not found/, 'and that the call was not found')

  const after = await startHook(box, bashPayload(repo, 'git checkout -b feat/12-total', { agentId: AGENT }))
  assert.equal(after.answer, null, 'from then on the topic counts as handed over')
  assert.ok(after.ms < 2500, `and the hook no longer waits for it (${after.ms} ms)`)
  assert.equal(topicsErrors(box).length, 1)
})

test('a person reading the error log about a call let through because it was not found is told it is that call\'s first attempt, after another call was held back for the topic, never that it was made a second time', async (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, COMMITS)
  new Conversation(repo)
  const agent = new Conversation(repo, { agentId: AGENT })

  const held = bashPayload(repo, 'git commit -am "fix the total"', { agentId: AGENT })
  agent.message([held])
  const refusal = runTopicsHook(box, held).denied
  assert.ok(refusal?.includes(COMMITS.body))
  agent.refused(held, refusal)

  // One call not found, held back for that; then another call, made once, also not found.
  const first = bashPayload(repo, 'git commit -am "fix the total"', { agentId: AGENT })
  const once = await startHook(box, first)
  assert.match(once.denied ?? 'let through', /could not find this call in the conversation/)
  agent.refused(first, once.denied)
  const other = bashPayload(repo, 'git checkout -b feat/12-total', { agentId: AGENT })
  assert.equal((await startHook(box, other)).answer, null, 'the other call runs')

  const logged = topicsErrors(box)
  assert.equal(logged.length, 1)
  const line = logged[0].error
  assert.ok(line.includes(other.tool_use_id), 'the line names the call let through')
  assert.doesNotMatch(line, /second time/, 'and does not say that call was made a second time: it was made once')
  assert.match(line, /a call was already held back once for the topic branches-and-commits because it was not found/, 'it says another call was held back for the topic before')
  assert.match(line, /so this call was let through/)
  assert.ok(line.includes(held.tool_use_id), 'and names the call whose refusal carried the rules')
})

test('a session whose transcript is not on disk, or a call with no id, is held back once as before, and with the transcript on disk a call of the same message is held back too', (t) => {
  const box = sandbox(t)
  writeDetail(box, COMMITS)

  // No transcript at the path the hook is sent: there is nothing to read, so a call held back counts as handed over at once.
  const bare = box.repo('bare', 'feat/12-topics')
  const [held, beside] = threeCalls(bare)
  assert.ok(runTopicsHook(box, held).denied?.includes(COMMITS.body))
  const started = Date.now()
  assert.equal(runTopicsHook(box, beside).answer, null, 'with no transcript on disk the next call runs')
  assert.ok(Date.now() - started < 2500, 'without waiting for a transcript that is not there')

  const noId = box.repo('no-id', 'feat/12-topics')
  new Conversation(noId)
  const [first, second] = threeCalls(noId, { sessionId: 'dddddddd-2222-4333-8444-555555555555' }).map(({ tool_use_id, ...payload }) => payload)
  assert.ok(runTopicsHook(box, first).denied?.includes(COMMITS.body))
  assert.equal(runTopicsHook(box, second).answer, null, 'a call with no id cannot be found, so the next call runs as before')

  // The same two calls with the transcript on disk.
  const kept = box.repo('kept', 'feat/12-topics')
  const conversation = new Conversation(kept)
  const [one, two] = threeCalls(kept, { sessionId: 'eeeeeeee-2222-4333-8444-555555555555' })
  conversation.message([one, two])
  assert.ok(runTopicsHook(box, one).denied?.includes(COMMITS.body))
  assertPointsToTheOther(runTopicsHook(box, two).denied, 'with the transcript on disk, the call of the same message')
  const logged = topicsErrors(box)
  assert.equal(logged.length, 2, 'the two cases the hook cannot look for each write one line, and the case with the transcript on disk none')
  assert.match(logged[0].error, /is not on disk/)
  assert.match(logged[1].error, /no tool_use_id/)
})

test('a call the hook cannot look for in its transcript is held back with the rules and says why in the error log, once: a transcript not on disk, no transcript path, a call with no id, or an agent id that is not a plain file name, from which no path is built', (t) => {
  const box = sandbox(t)
  writeDetail(box, COMMITS)
  const lines = (count, what) => {
    const logged = topicsErrors(box)
    assert.equal(logged.length, count, what)
    return logged.at(-1)
  }
  const assertNames = (line, payload, why) => {
    assert.equal(line.event, 'PreToolUse')
    assert.match(line.error, why, 'the line says why the hook cannot look')
    assert.match(line.error, /branches-and-commits/, 'it names the topic')
    if (payload.tool_use_id) assert.ok(line.error.includes(payload.tool_use_id), 'and the call')
    assert.match(line.error, /counts? as handed over/, 'and that the rules count as handed over')
  }

  // A session that keeps no transcript at the path the hook is sent.
  const bare = box.repo('bare', 'feat/12-topics')
  const [held, next] = threeCalls(bare)
  assert.ok(runTopicsHook(box, held).denied?.includes(COMMITS.body), 'with no transcript on disk, the call is held back with the rules')
  const missing = lines(1, 'and the hook says so in the error log')
  assertNames(missing, held, /is not on disk/)
  assert.ok(missing.error.includes(held.transcript_path), 'naming the transcript it was sent')
  assert.equal(runTopicsHook(box, next).answer, null, 'the next call runs')
  lines(1, 'with no second line')

  // No transcript path at all.
  const noPath = box.repo('no-path', 'feat/12-topics')
  const [first, second] = threeCalls(noPath, { sessionId: 'ffffffff-2222-4333-8444-555555555555' }).map(({ transcript_path, ...payload }) => payload)
  assert.ok(runTopicsHook(box, first).denied?.includes(COMMITS.body), 'with no transcript path, the call is held back with the rules')
  assertNames(lines(2, 'and the hook says so in the error log'), first, /no transcript path/)
  assert.equal(runTopicsHook(box, second).answer, null, 'the next call runs')
  lines(2, 'with no second line')

  // A call with no id, in a session whose transcript is on disk.
  const noId = box.repo('no-id', 'feat/12-topics')
  new Conversation(noId)
  const [nameless, after] = threeCalls(noId, { sessionId: 'abababab-2222-4333-8444-555555555555' }).map(({ tool_use_id, ...payload }) => payload)
  assert.ok(runTopicsHook(box, nameless).denied?.includes(COMMITS.body), 'a call with no id is held back with the rules')
  assertNames(lines(3, 'and the hook says so in the error log'), nameless, /no tool_use_id/)
  assert.equal(runTopicsHook(box, after).answer, null, 'the next call runs')
  lines(3, 'with no second line')

  // An agent id that is not a plain file name. A transcript waits where a path built from it would point,
  // with both calls in one message and no refusal: a hook that read it would hold the second back.
  const odd = box.repo('odd-agent', 'feat/12-topics')
  new Conversation(odd)
  const agentId = 'x/../../decoy'
  const decoy = new Conversation(odd, { agentId })
  assert.ok(existsSync(decoy.path) && decoy.path.startsWith(odd), `the decoy is inside the repository: ${decoy.path}`)
  const [one, two] = threeCalls(odd, { sessionId: 'cdcdcdcd-2222-4333-8444-555555555555', agentId })
  decoy.message([one, two])
  assert.ok(runTopicsHook(box, one).denied?.includes(COMMITS.body), 'a subagent call whose agent id is not a file name is held back with the rules')
  const unsafe = lines(4, 'and the hook says so in the error log')
  assertNames(unsafe, one, /not a plain file name/)
  assert.equal(runTopicsHook(box, two).answer, null, 'the next call runs: no transcript is read for that id')
  lines(4, 'with no second line')
})
