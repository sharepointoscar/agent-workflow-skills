/**
 * The topics hook: hands an agent the rules a prompt or a tool call calls
 * for, from the person's detail files, once per conversation.
 *
 * - `UserPromptSubmit`: the topics the prompt calls for, and that the agent
 *   has not been handed, are added to what it reads with the prompt.
 * - `PreToolUse`: a call that needs a topic the agent has not been handed is
 *   held back once, with the topic's rules in place of a result, and the
 *   agent is told to make the same call again. Text a `PreToolUse` hook adds
 *   without holding the call back reaches the agent only after the call has
 *   run, so holding it back is the only way to have the rules read first.
 *   The topic counts as handed over once that refusal is in the agent's
 *   transcript before one of its calls of a later message: a call made at
 *   the same time as the held one, in the same message, is held back too,
 *   pointing to it, even when the refusal was written before it. A call
 *   the hook cannot find in the transcript within `WAIT_MS` is held back once
 *   for that, and the next is let through, with the reason in the error log.
 *   A call with no id, a session with no transcript at the path Claude Code
 *   sends or no path at all, or an agent id that is not a plain file name,
 *   from which no path is built, cannot be looked for: the topic counts as
 *   handed over as soon as the call is held back, and one line in the error
 *   log says why.
 * - `SessionStart`: when a conversation was compacted or cleared, what it
 *   held is gone. Claude Code sends the same event for the session's own
 *   conversation and for a subagent's, with no `agent_id`, so the record of
 *   every agent of the session is removed and each is handed every topic
 *   again when called for. Records of sessions over a week old are removed.
 *
 * It fails open, as every hook of the harness but the gates hook does: when
 * the detail files or its record cannot be read or written, the call runs
 * and the prompt goes on, and the reason is one line in the error log. A call
 * it cannot record holding back is never held back, since it would be held
 * back again every time.
 */

import { statSync } from 'node:fs'
import { guard, pass, denyToolCall } from './hook.mjs'
import { harnessHome, logError } from './home.mjs'
import { HOLD_LEAD, NOT_FOUND_LEAD, PROMPT_LEAD, SAME_TIME_LEAD, compose, detailFolder, loadTopics, pointTo, tooLongMessage, topicsForCall, topicsForPrompt } from './topics.mjs'
import { forgetSession, prune, readRecord, recordFile, updateRecord } from './topics-store.mjs'
import { readTranscript, subagentTranscript } from './transcript.mjs'

const NAME = 'topics'

/** How long a call is waited for in the agent's transcript: a subagent's was written up to 823 ms after its hook started (the 2026-11-14 probe). */
export const WAIT_MS = 3000

const POLL_MS = 100

/** When, after the hook starts, it stops waiting for the record the second time, so it answers inside the 30 s Claude Code gives it. */
const BUDGET_MS = 25000

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

export function topicsHook() {
  guard(NAME, (input) => {
    switch (input.hook_event_name) {
      case 'UserPromptSubmit':
        return onPrompt(input)
      case 'PreToolUse':
        return beforeCall(input)
      case 'SessionStart':
        return onSessionStart(input)
      default:
        return pass()
    }
  })
}

/** The detail files, with each problem in them written to the error log once for this agent. */
function load(input, file) {
  const { topics, problems } = loadTopics(detailFolder())
  if (problems.length > 0) report(input, file, problems)
  return topics
}

function report(input, file, problems) {
  const keys = problems.map((problem) => `${problem.file}\n${problem.error}`)
  let fresh = problems
  if (file !== null) {
    try {
      fresh = updateRecord(file, (record) => {
        const unseen = problems.filter((_, index) => !record.reported.includes(keys[index]))
        record.reported = [...record.reported, ...unseen.map((problem) => `${problem.file}\n${problem.error}`)]
        return unseen
      })
    } catch {
      fresh = problems
    }
  }
  for (const problem of fresh) logError(NAME, new Error(problem.error), { event: input.hook_event_name, file: problem.file })
}

/** The record of the agent this input is from, or `null` when the input names no session. */
function recordOf(input) {
  try {
    return recordFile(harnessHome(), input.session_id, input.agent_id)
  } catch (error) {
    logError(NAME, error, { event: input.hook_event_name })
    return null
  }
}

/** What the person is shown of the topics too long to hand over, or nothing. */
function tellOf(input, tooLong) {
  if (tooLong.length === 0) return {}
  for (const topic of tooLong) logError(NAME, new Error(tooLongMessage(topic)), { event: input.hook_event_name, file: topic.file })
  return { systemMessage: `Harness: ${tooLong.map(tooLongMessage).join(' ')}` }
}

function onPrompt(input) {
  const file = recordOf(input)
  const wanted = topicsForPrompt(load(input, file), input.prompt)
  if (wanted.length === 0) return pass()

  // A topic held for a call is in the conversation already: the refusal that carries it reached the agent before this prompt.
  let known = []
  if (file !== null) {
    try {
      const record = readRecord(file)
      known = [...record.added, ...record.held.map((hold) => hold.topic)]
    } catch (error) {
      logError(NAME, error, { event: input.hook_event_name, file })
    }
  }
  const fresh = wanted.filter((topic) => !known.includes(topic.topic))
  if (fresh.length === 0) return pass()

  const answer = compose(fresh, PROMPT_LEAD, 'Each comes with the next prompt or call that needs it.')
  if (file !== null) {
    try {
      updateRecord(file, (record) => {
        settle(record, answer.handed.map((topic) => topic.topic))
      })
    } catch (error) {
      // The rules still go out: an agent handed them twice has lost nothing.
      logError(NAME, error, { event: input.hook_event_name, file })
    }
  }
  return { ...tellOf(input, answer.tooLong), hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: answer.text } }
}

/** Mark `names` handed over: in the agent's conversation from now on. */
function settle(record, names) {
  record.added = [...new Set([...record.added, ...names])]
  record.held = record.held.filter((hold) => !names.includes(hold.topic))
  record.unfound = record.unfound.filter((topic) => !names.includes(topic))
}

/** Hold the call `id` back with the rules of `topics`, recording whose refusal carries them. */
function holdWith(record, topics, id, own) {
  const composed = compose(topics, HOLD_LEAD, 'They come when you make this call again.')
  const names = composed.handed.map((topic) => topic.topic)
  // With no transcript to look in, there is no telling when the refusal is read: the topics count as handed over at once, and `holdOrPass` logs why.
  if (own === null) settle(record, names)
  else record.held = [...record.held.filter((hold) => !names.includes(hold.topic)), ...names.map((topic) => ({ topic, id }))]
  return composed
}

/**
 * The agent's own transcript, where the hook looks for the call and for the
 * refusals before it: the session's `transcript_path`, or for a subagent its
 * transcript beside it, as Claude Code sends a subagent's hooks the
 * session's path (the 2026-11-14 probe). `null` when there is none to look
 * in, with `why`: the call has no id to find it by, the hook was sent no
 * transcript path or none is on disk there, or the agent id is not a plain
 * file name, so no path is built from it. Any other error reading the path is
 * thrown, and the hook fails open.
 */
function ownTranscript(input) {
  if (typeof input.tool_use_id !== 'string' || input.tool_use_id === '') return { path: null, why: 'the call has no tool_use_id to find it by' }
  const main = input.transcript_path
  if (typeof main !== 'string' || main === '') return { path: null, why: 'the hook was sent no transcript path' }
  try {
    statSync(main)
  } catch (error) {
    if (error.code === 'ENOENT') return { path: null, why: `the transcript ${main} is not on disk` }
    throw error
  }
  if (typeof input.agent_id !== 'string' || input.agent_id === '') return { path: main, why: null }
  const path = subagentTranscript(main, input.agent_id)
  if (path === null) return { path: null, why: `the agent id ${JSON.stringify(input.agent_id.slice(0, 80))} is not a plain file name, so no path is built from it` }
  return { path, why: null }
}

/**
 * Read the transcript at `path`: whether the call `current` is in it, and
 * which of the calls `held` the model read the result of before it wrote
 * `current`: the result is before `current`, and the two calls are not of one
 * message. Claude Code starts the first call of a message while the model is
 * still writing the next, and records its result as soon as it is done, so a
 * refusal can be written between two calls of one message, which the model
 * wrote before it read that refusal. The calls of one message share its
 * `message.id`; a line with none is read by its order alone. Only the lines
 * of the conversation count: an `api-request-blob` line carries the same ids
 * and is neither a call nor a result.
 */
function scan(path, current, held) {
  const results = new Set()
  const messageOf = new Map()
  let found = false
  let message = null
  readTranscript(path, (entry) => {
    const blocks = Array.isArray(entry.message?.content) ? entry.message.content : []
    if (entry.type === 'assistant') {
      const id = typeof entry.message?.id === 'string' && entry.message.id !== '' ? entry.message.id : null
      for (const block of blocks) {
        if (block?.type !== 'tool_use') continue
        if (held.includes(block.id) && id !== null) messageOf.set(block.id, id)
        if (block.id === current) {
          found = true
          message = id
        }
      }
      if (found) return false
    }
    if (entry.type === 'user') {
      for (const block of blocks) if (block?.type === 'tool_result' && held.includes(block.tool_use_id)) results.add(block.tool_use_id)
    }
    return true
  })
  const before = new Set([...results].filter((holder) => message === null || messageOf.get(holder) !== message))
  return { found, before }
}

/** `scan`, again every `POLL_MS` until the call is in the transcript or `WAIT_MS` have passed. */
function lookFor(path, current, held) {
  const deadline = Date.now() + WAIT_MS
  for (;;) {
    const seen = scan(path, current, held)
    const left = deadline - Date.now()
    if (seen.found || left <= 0) return seen
    sleep(Math.min(POLL_MS, left))
  }
}

/**
 * Decide on the call `id` for the topics `pending`, each held for the call
 * whose refusal carries its rules, from what `seen` found in the agent's
 * transcript. A topic whose refusal is before the call is handed over. A call
 * found before the refusal was made at the same time: it is held back,
 * pointing to the refusal. A call not found is held back once; the next not
 * found is let through, and the topic counts as handed over.
 */
function decide(record, { pending, seen, id, own }) {
  const again = []
  const sameTime = []
  const notFound = []
  const letThrough = []
  for (const { topic, id: holder } of pending) {
    if (record.added.includes(topic.topic)) continue
    const hold = record.held.find((entry) => entry.topic === topic.topic)
    // Emptied meanwhile, by a compaction: the topic is handed over again.
    if (!hold) again.push(topic)
    // Held meanwhile for another call: its refusal carries the rules.
    else if (hold.id !== holder) sameTime.push(topic)
    else if (seen.found && seen.before.has(holder)) settle(record, [topic.topic])
    else if (seen.found) sameTime.push(topic)
    else if (record.unfound.includes(topic.topic)) {
      settle(record, [topic.topic])
      letThrough.push({ topic, holder })
    } else {
      record.unfound = [...record.unfound, topic.topic]
      notFound.push(topic)
    }
  }
  if (again.length > 0) return { hold: holdWith(record, again, id, own), letThrough }
  if (sameTime.length > 0) return { deny: pointTo(SAME_TIME_LEAD, sameTime), letThrough }
  if (notFound.length > 0) return { deny: pointTo(NOT_FOUND_LEAD, notFound), letThrough }
  return { letThrough }
}

function beforeCall(input) {
  const started = Date.now()
  const file = recordOf(input)
  if (file === null) return pass()
  const needed = topicsForCall(load(input, file), input)
  if (needed.length === 0) return pass()
  try {
    return holdOrPass(input, file, needed, started)
  } catch (error) {
    logError(NAME, error, { event: input.hook_event_name, file })
    return pass()
  }
}

function holdOrPass(input, file, needed, started) {
  const { path: own, why } = ownTranscript(input)
  const id = input.tool_use_id

  // Under the lock: hold the call back with the topics no call carries yet, or name the calls whose refusals carry the rest.
  // With no transcript to look in, the topics count as handed over at once, and the caller is told which.
  const first = updateRecord(file, (record) => {
    const unsettled = needed.filter((topic) => !record.added.includes(topic.topic))
    if (unsettled.length === 0) return null
    const holderOf = (topic) => record.held.find((hold) => hold.topic === topic.topic)?.id ?? null
    const fresh = unsettled.filter((topic) => holderOf(topic) === null || holderOf(topic) === id)
    if (fresh.length > 0) return { hold: holdWith(record, fresh, id, own), unlooked: own === null ? fresh : [] }
    if (own === null) {
      settle(record, unsettled.map((topic) => topic.topic))
      return { unlooked: unsettled }
    }
    return { pending: unsettled.map((topic) => ({ topic, id: holderOf(topic) })) }
  })
  if (first === null) return pass()
  // Outside the lock: one line each time the hook could not look, naming why.
  if ((first.unlooked ?? []).length > 0) {
    const names = first.unlooked.map((topic) => topic.topic).join(', ')
    logError(NAME, new Error(`${why}, so the hook cannot tell when the agent reads the refusal with the rules for ${names}: they count as handed over from the call ${id ?? 'with no id'} on, and calls made at the same time run`), { event: input.hook_event_name, ...(typeof input.transcript_path === 'string' && input.transcript_path !== '' ? { file: input.transcript_path } : {}) })
  }
  if (first.hold) return { ...tellOf(input, first.hold.tooLong), ...denyToolCall(first.hold.text) }
  if (!first.pending) return pass()

  // Outside the lock, as waiting up to WAIT_MS inside it would outlast it: a lock held over two seconds is taken over.
  const seen = lookFor(own, id, first.pending.map((entry) => entry.id))

  // Under the lock again, within the time Claude Code gives the hook.
  const last = updateRecord(file, (record) => decide(record, { pending: first.pending, seen, id, own }), { waitMs: Math.max(1000, BUDGET_MS - (Date.now() - started)) })
  for (const { topic, holder } of last.letThrough) {
    logError(NAME, new Error(`the call ${id} was not found in the agent's transcript within ${WAIT_MS} ms; a call was already held back once for the topic ${topic.topic} because it was not found, so this call was let through and the topic counts as handed over; its rules went out in the refusal of the call ${holder}`), { event: input.hook_event_name, file: own })
  }
  if (last.hold) return { ...tellOf(input, last.hold.tooLong), ...denyToolCall(last.hold.text) }
  if (last.deny) return denyToolCall(last.deny)
  return pass()
}

function onSessionStart(input) {
  const home = harnessHome()
  for (const { folder, error } of prune(home, input.session_id)) logError(NAME, error, { event: input.hook_event_name, file: folder })
  if (input.source === 'compact' || input.source === 'clear') {
    let failed
    try {
      failed = forgetSession(home, input.session_id)
    } catch (error) {
      failed = [{ file: null, error }]
    }
    for (const { file, error } of failed) logError(NAME, error, { event: input.hook_event_name, ...(file ? { file } : {}) })
  }
  return pass()
}
