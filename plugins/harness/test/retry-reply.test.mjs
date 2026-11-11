/**
 * #9 · [Task] The same failing command is stopped after three attempts.
 *
 * An agent that keeps failing the same way is stopped and sent to a person,
 * instead of trying the same thing again until the session is used up.
 *
 * What lets a stopped command be tried again: the person replying, which is
 * the escalation the refusal asks for, and nothing else that starts a turn.
 *
 * Claude Code runs the prompt hook (`UserPromptSubmit`) for a message a person
 * sends, and also for a background subagent reporting back and for a wake-up
 * the agent scheduled for itself. The hook is handed the same fields for all
 * three, and a scheduled wake-up carries whatever text the agent chose. Who
 * started the turn is written in the session's transcript, after the hook has
 * run. Each test here replays that order with the fields and the transcript
 * lines seen live on 2.1.311: the hook first, the transcript line after it.
 *
 * A headless session writes a person's prompt with `promptSource: "sdk"` and
 * no `origin`. An interactive session writes it with `origin: { kind:
 * "human" }` and says in `promptSource` how it was sent: `"typed"`,
 * `"queued"` while the agent worked, or `"suggestion_accepted"`. A turn Claude
 * Code started itself is `promptSource: "system"` in both, with or without an
 * `origin`. The interactive lines here carry the fields read from a real
 * interactive 2.1.311 transcript, and no others.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

const RETRY_HOOK = join(PLUGIN_ROOT, 'hooks', 'retry.mjs')
const SESSION = '11111111-2222-4333-8444-555555555555'
const SUBAGENT = 'a1b2c3d4e5f60718'
const TESTS_FAILED = 'Exit code 1\nFAIL cart.test.js\n  expected total 12, received 10'
const NOTIFICATION = '<task-notification>\n<task-id>a5359422c795f9f5f</task-id>\n<status>completed</status>\n<summary>Agent "Run the checks" finished</summary>\n<result>DONE</result>\n</task-notification>'

/**
 * The lines Claude Code writes in a session's transcript for the message that
 * starts a turn, by who started it. `unmarked` is a line that does not say.
 */
const WRITTEN_AS = {
  person: (promptId, text) => [{ type: 'user', promptId, permissionMode: 'bypassPermissions', promptSource: 'sdk', turnOrigin: 'sdk', turnPosition: { promptIndex: 0, turnIndex: 1 }, message: { role: 'user', content: text } }],
  'subagent report': (promptId, text) => [
    { type: 'user', promptId, isMeta: true, turnCompanion: true, queueSkipAttachments: true, message: { role: 'user', content: '<system-reminder>\n<tools-used-before-summary>Bash</tools-used-before-summary>\n</system-reminder>' } },
    { type: 'user', promptId, permissionMode: 'bypassPermissions', origin: { kind: 'task-notification', producer: 'session-task', runId: '0mwci3yey-6fd7451f' }, promptSource: 'system', turnOrigin: 'task_notification', message: { role: 'user', content: text } },
  ],
  'scheduled wake-up': (promptId, text) => [{ type: 'user', promptId, isMeta: true, promptSource: 'system', turnOrigin: 'scheduled', message: { role: 'user', content: text } }],
  unmarked: (promptId, text) => [{ type: 'user', promptId, message: { role: 'user', content: text } }],
  // An interactive session, as read from a real one.
  typed: (promptId, text) => [{ type: 'user', promptId, promptSource: 'typed', origin: { kind: 'human' }, message: { role: 'user', content: text } }],
  queued: (promptId, text) => [{ type: 'user', promptId, promptSource: 'queued', origin: { kind: 'human' }, message: { role: 'user', content: text } }],
  'suggestion accepted': (promptId, text) => [{ type: 'user', promptId, promptSource: 'suggestion_accepted', origin: { kind: 'human' }, message: { role: 'user', content: text } }],
  'agent notification': (promptId, text) => [{ type: 'user', promptId, promptSource: 'system', origin: { kind: 'task-notification', producer: 'session-task', runId: '0mwci3yey-6fd7451f' }, message: { role: 'user', content: text } }],
  'scheduled prompt': (promptId, text) => [{ type: 'user', promptId, promptSource: 'system', message: { role: 'user', content: text } }],
  // Lines Claude Code has not been seen to write, to pin down what is done with them.
  'system, with a human origin': (promptId, text) => [{ type: 'user', promptId, promptSource: 'system', origin: { kind: 'human' }, message: { role: 'user', content: text } }],
  'an origin of a kind not known': (promptId, text) => [{ type: 'user', promptId, promptSource: 'typed', origin: { kind: 'channel' }, message: { role: 'user', content: text } }],
  'an origin that is not an object': (promptId, text) => [{ type: 'user', promptId, promptSource: 'sdk', origin: 'human', message: { role: 'user', content: text } }],
  // A prompt written in more than one line.
  'typed, beside a line that says nothing': (promptId, text) => [{ type: 'user', promptId, promptSource: null, origin: null, isMeta: true, message: { role: 'user', content: '<system-reminder>\n</system-reminder>' } }, ...WRITTEN_AS.typed(promptId, text)],
  'typed, beside a line of the system': (promptId, text) => [...WRITTEN_AS.typed(promptId, text), ...WRITTEN_AS['scheduled prompt'](promptId, text)],
  'typed, beside a line not recognised': (promptId, text) => [...WRITTEN_AS.typed(promptId, text), ...WRITTEN_AS['an origin of a kind not known'](promptId, text)],
}

/** Every line of the harness error log, parsed; empty when nothing was logged. */
const logged = (box) => {
  const log = join(box.harnessHome, 'logs', 'errors.log')
  return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
}

const counts = (box, sessionId = SESSION) => JSON.parse(readFileSync(join(box.harnessHome, 'retry', `${sessionId}.json`), 'utf8'))
const countOf = (box, command, sessionId) => Object.values(counts(box, sessionId).commands).find((entry) => entry.command === command)

/**
 * One session as Claude Code runs it. `turn(who, text)` starts a turn the way
 * `who` starts one; `fail(command)` is a Bash call that is asked for, let
 * through and fails; `refused(command)` asks for one and requires a refusal.
 */
function conversation(box, cwd, sessionId = SESSION) {
  const transcript = join(box.projects, 'project', `${sessionId}.jsonl`)
  let promptId = null
  let calls = 0

  const hook = (payload) => {
    const done = spawnSync(process.execPath, [RETRY_HOOK], { input: JSON.stringify(payload), env: box.env, encoding: 'utf8', cwd })
    assert.equal(done.status, 0, `the hook exits 0 whatever it decides; stderr: ${done.stderr}`)
    return done.stdout
  }
  const write = (entry) => {
    mkdirSync(dirname(transcript), { recursive: true })
    appendFileSync(transcript, `${JSON.stringify({ parentUuid: null, isSidechain: false, uuid: randomUUID(), timestamp: new Date().toISOString(), userType: 'external', entrypoint: 'sdk-cli', cwd, sessionId, version: '2.1.311', ...entry })}\n`)
  }
  const event = (name, more, agentId) => ({
    session_id: sessionId,
    transcript_path: transcript,
    cwd,
    ...(promptId ? { prompt_id: promptId } : {}),
    permission_mode: 'bypassPermissions',
    ...(agentId ? { agent_id: agentId, agent_type: 'general-purpose' } : {}),
    hook_event_name: name,
    ...more,
  })
  const bash = (command, toolUseId) => ({ tool_name: 'Bash', tool_input: { command, description: 'under test' }, tool_use_id: toolUseId })

  /** Ask for a command. Returns the id of the call and the reason it was refused with, or `null` when it was let through. */
  const ask = (command, agentId) => {
    const toolUseId = `toolu_reply_${++calls}`
    const out = hook(event('PreToolUse', bash(command, toolUseId), agentId))
    return { toolUseId, reason: out ? JSON.parse(out).hookSpecificOutput.permissionDecisionReason : null }
  }

  return {
    transcript,
    sessionId,
    /**
     * A turn starts. Claude Code hands the prompt to the hook, and only then
     * writes it in the transcript. `written: false` leaves it unwritten;
     * `promptId: null` is a Claude Code that sends no prompt id.
     */
    turn(who, text, { agentId = null, written = true, id = randomUUID() } = {}) {
      promptId = id
      assert.equal(hook(event('UserPromptSubmit', { prompt: text }, agentId)), '', 'the prompt hook prints nothing: what it printed would be added to what the agent reads')
      if (written) for (const entry of WRITTEN_AS[who](id ?? randomUUID(), text)) write(entry)
    },
    ask: (command, { agentId = null } = {}) => ask(command, agentId).reason,
    fail(command, { error = TESTS_FAILED, agentId = null } = {}) {
      const { toolUseId, reason } = ask(command, agentId)
      assert.equal(reason, null, `\`${command}\` is let through`)
      assert.equal(hook(event('PostToolUseFailure', { ...bash(command, toolUseId), error, is_interrupt: false, duration_ms: 12 }, agentId)), '')
      // The result of a call is written under the prompt it was made for, and says nothing of who sent that prompt.
      write({ type: 'user', promptId, toolUseResult: 'Error: Exit code 1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: true, content: error }] } })
    },
    failed(command, times, options) {
      for (let n = 0; n < times; n += 1) this.fail(command, options)
    },
    refused(command, why, options) {
      const reason = this.ask(command, options)
      assert.match(reason ?? 'the command was let through', /^Refused by the harness: this command was not run\./, why)
      return reason
    },
  }
}

test('a person who replies lets a stopped command be tried again: it gets three new attempts, and a command that was not stopped keeps its count', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = conversation(box, repo)

  session.turn('person', 'Run the checks and fix what fails.')
  assert.deepEqual(box.files(), [], 'a prompt in a session where nothing has failed writes nothing down')
  session.failed('npm test', 3)
  session.failed('npm run lint', 2)
  session.refused('npm test', 'three failures with the same error stop the command')

  session.turn('person', 'The database was down. I restarted it, try again.')
  session.fail('npm test')
  const released = countOf(box, 'npm test')
  assert.equal(released.failures, 1, 'the reply let it run, and its count started again: this failure is the first')
  assert.ok(!Number.isNaN(Date.parse(released.released_at)), 'the record says a reply released it, and when')

  session.failed('npm test', 2)
  assert.match(session.refused('npm test', 'three new failures stop it again'), /3 identical attempts at this command have failed/, 'three, not six')

  session.fail('npm run lint')
  assert.match(session.refused('npm run lint', 'the reply cleared nothing for a command that was not stopped: two failures before it and one after make three'), /3 identical attempts/)
  assert.deepEqual(logged(box), [], 'none of it was an error')
})

test('only a person releases a stopped command: a background subagent reporting back and a wake-up the agent scheduled for itself leave it stopped', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = conversation(box, repo)

  session.turn('person', 'Run the checks and fix what fails.')
  session.failed('npm test', 3)
  session.refused('npm test')

  session.turn('subagent report', NOTIFICATION)
  session.refused('npm test', 'a subagent reporting back starts a turn, and is not a person')

  // The agent chose these words when it scheduled the wake-up. The hook is handed them exactly as it is handed a typed message.
  session.turn('scheduled wake-up', 'The database is back, try again.')
  session.refused('npm test', 'a wake-up the agent set for itself reads like a reply, and is not one')
  session.refused('npm test', 'and it stays stopped however often it is asked for', { agentId: SUBAGENT })

  session.turn('person', 'Go on.')
  session.fail('npm test')
  assert.equal(countOf(box, 'npm test').failures, 1, 'the person replying is what lets it run')
  assert.deepEqual(logged(box), [], 'none of it was an error')
})

test("a person's reply is not lost under what arrives after it, and what is kept about prompts stays short", (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = conversation(box, repo)

  session.turn('person', 'Run the checks and fix what fails.')
  session.failed('npm test', 3)
  session.refused('npm test')

  session.turn('person', 'Try again.')
  for (let n = 0; n < 20; n += 1) session.turn(n % 2 ? 'subagent report' : 'scheduled wake-up', n % 2 ? NOTIFICATION : 'carry on')
  assert.ok(counts(box).replies.length <= 8, `prompts that are not yet known to be a person's are kept eight at a time, not ${counts(box).replies.length}`)

  session.fail('npm test', { agentId: SUBAGENT })
  assert.equal(countOf(box, 'npm test').failures, 1, 'the reply holds through twenty turns nobody typed, and for a subagent that asks')
})

test('a reply releases only what was stopped before it: the prompt that starts a run, and a reply given while a command still had attempts left, release nothing later', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = conversation(box, repo)

  session.turn('person', 'Run the checks and fix what fails.')
  session.failed('npm test', 2)
  session.turn('person', 'Keep going.')
  session.fail('npm test')
  session.refused('npm test', 'two failures before the reply and one after it make three: nobody has replied since it was stopped')
  session.refused('npm test', 'a run with nobody in it stays stopped')

  session.turn('person', 'Try once more.')
  session.fail('npm test')
  assert.equal(countOf(box, 'npm test').failures, 1, 'a reply that comes after it was stopped does release it')
})

test("a prompt inside a subagent, and a person's reply in another session, are not a reply to this one", (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = conversation(box, repo)
  const elsewhere = conversation(box, repo, '99999999-2222-4333-8444-555555555555')

  session.turn('person', 'Run the checks and fix what fails.')
  session.failed('npm test', 3)
  session.refused('npm test')

  // Written exactly as a person's message is, so that only where it arrived tells it apart.
  session.turn('person', 'Try again.', { agentId: SUBAGENT })
  session.refused('npm test', 'a prompt that arrives inside a subagent comes from the agent that started it')

  elsewhere.turn('person', 'Try again.')
  elsewhere.failed('npm test', 3)
  elsewhere.turn('person', 'And again.')
  session.refused('npm test', 'a reply in another session is not a reply here')
  elsewhere.fail('npm test')

  session.turn('person', 'Try again.')
  session.fail('npm test')
  assert.equal(countOf(box, 'npm test').failures, 1)
})

test("when Claude Code's transcript does not say a person sent a prompt, the prompt is not taken for a reply: the command stays stopped and the error log says why", (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const unknown = {
    'a prompt that is never written in the transcript': (session) => session.turn('person', 'Try again.', { written: false }),
    'a prompt whose line does not say who sent it': (session) => session.turn('unmarked', 'Try again.'),
    'a prompt that came with no id': (session) => session.turn('person', 'Try again.', { id: null }),
  }

  Object.entries(unknown).forEach(([what, arrive], n) => {
    const session = conversation(box, repo, `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`)
    session.turn('person', 'Run the checks and fix what fails.')
    session.failed('npm test', 3)
    session.refused('npm test')

    const before = logged(box).length
    arrive(session)
    session.refused('npm test', `${what}: nothing says a person sent it, so the command stays stopped`)
    const said = logged(box).slice(before)
    assert.ok(said.length >= 1 && said.every((line) => line.hook === 'retry'), `${what}: the error log says so`)
    assert.match(said[0].error, /not taken for a person's reply/, what)

    session.turn('person', 'Try again.')
    session.fail('npm test')
  })
})

test('a prompt that is not taken for a reply is written in the error log once, however often the stopped command is asked for', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')

  const session = conversation(box, repo)
  session.turn('person', 'Run the checks and fix what fails.')
  session.failed('npm test', 3)
  session.turn('unmarked', 'Try again.')
  for (let n = 0; n < 5; n += 1) session.refused('npm test', 'asked for five times, refused five times')
  assert.equal(logged(box).length, 1, 'one line for the one prompt, not one for every time the command was asked for')
  session.turn('unmarked', 'And again.')
  for (let n = 0; n < 5; n += 1) session.refused('npm test')
  assert.equal(logged(box).length, 2, 'and one more for the next prompt that does not say who sent it')

  // A transcript that cannot be read at all: there is a folder where the file should be.
  const unreadable = conversation(box, repo, 'eeeeeeee-0000-4000-8000-000000000001')
  unreadable.turn('person', 'Run the checks and fix what fails.')
  unreadable.failed('npm test', 3)
  rmSync(unreadable.transcript)
  mkdirSync(unreadable.transcript)
  unreadable.turn('person', 'Try again.', { written: false })
  for (let n = 0; n < 5; n += 1) unreadable.refused('npm test', 'nothing can be read about the prompt, so the command stays stopped')
  const said = logged(box).slice(2)
  assert.equal(said.length, 1, 'one line again, however often it is asked for')
  assert.match(said[0].error, /not taken for a person's reply/)
  assert.match(said[0].reading, /EISDIR/, 'and the line says why the transcript could not be read')
})

test("in an interactive session a person's reply lets a stopped command be tried again, whether it was typed, queued while the agent worked, or a suggested prompt the person accepted", (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')

  ;['typed', 'queued', 'suggestion accepted'].forEach((sent, n) => {
    const session = conversation(box, repo, `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`)
    session.turn('typed', 'Run the checks and fix what fails.')
    session.failed('npm test', 3)
    session.refused('npm test')

    session.turn('agent notification', NOTIFICATION)
    session.refused('npm test', 'a background agent reporting back is not a person')
    session.turn('scheduled prompt', 'The database is back, try again.')
    session.refused('npm test', 'a prompt the agent scheduled is not a person')

    session.turn(sent, 'The database was down. I restarted it, try again.')
    session.fail('npm test')
    assert.equal(countOf(box, 'npm test', session.sessionId).failures, 1, `a prompt a person sent, written as ${sent}, let the command run: this failure is the first of three new attempts`)
  })
  assert.deepEqual(logged(box), [], 'none of it was an error')
})

test('a turn the transcript says the system started is never a reply, whatever else its line says', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = conversation(box, repo)

  session.turn('typed', 'Run the checks and fix what fails.')
  session.failed('npm test', 3)
  session.turn('system, with a human origin', 'Try again.')
  session.refused('npm test', 'the system started the turn, and no origin written beside that makes it a person')
  assert.deepEqual(counts(box).replies, [], 'it is known for what it is, so it is not kept to be asked about again')
  assert.deepEqual(logged(box), [], 'and it is not an error')
})

test('a prompt whose line says something not recognised is not taken for a reply: the command stays stopped and the error log says so once', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')

  ;['an origin of a kind not known', 'an origin that is not an object'].forEach((what, n) => {
    const session = conversation(box, repo, `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`)
    session.turn('typed', 'Run the checks and fix what fails.')
    session.failed('npm test', 3)

    const before = logged(box).length
    session.turn(what, 'Try again.')
    for (let asks = 0; asks < 3; asks += 1) session.refused('npm test', `${what}: nothing recognised says a person sent it, so the command stays stopped`)
    const said = logged(box).slice(before)
    assert.equal(said.length, 1, `${what}: written in the error log once`)
    assert.match(said[0].error, /not taken for a person's reply/, what)

    session.turn('typed', 'Try again.')
    session.fail('npm test')
  })
})

test("when a prompt is written in several lines, a line that says nothing does not stand in a person's way, and a line of the system or one not recognised does", (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = conversation(box, repo)

  session.turn('typed', 'Run the checks and fix what fails.')
  session.failed('npm test', 3)

  session.turn('typed, beside a line of the system', 'Try again.')
  session.refused('npm test', 'one line says the system started the turn, so it is not a reply')
  assert.deepEqual(counts(box).replies, [], 'and it is known for what it is')
  assert.deepEqual(logged(box), [], 'without being an error')

  session.turn('typed, beside a line not recognised', 'Try again.')
  session.refused('npm test', 'one line says something not recognised, so it is not taken for a reply')
  session.refused('npm test')
  assert.equal(logged(box).length, 1, 'and the error log says so once')

  session.turn('typed, beside a line that says nothing', 'Try again.')
  session.fail('npm test')
  assert.equal(countOf(box, 'npm test').failures, 1, 'a line with nothing to say about who sent the prompt leaves the reply a reply')
})
