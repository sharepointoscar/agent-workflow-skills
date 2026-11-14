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

import { guard, pass, denyToolCall } from './hook.mjs'
import { harnessHome, logError } from './home.mjs'
import { HOLD_LEAD, PROMPT_LEAD, compose, detailFolder, loadTopics, tooLongMessage, topicsForCall, topicsForPrompt } from './topics.mjs'
import { forgetSession, prune, readRecord, recordFile, updateRecord } from './topics-store.mjs'

const NAME = 'topics'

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

  let added = []
  if (file !== null) {
    try {
      added = readRecord(file).added
    } catch (error) {
      logError(NAME, error, { event: input.hook_event_name, file })
    }
  }
  const fresh = wanted.filter((topic) => !added.includes(topic.topic))
  if (fresh.length === 0) return pass()

  const answer = compose(fresh, PROMPT_LEAD, 'Each comes with the next prompt or call that needs it.')
  if (file !== null) {
    try {
      updateRecord(file, (record) => {
        record.added = [...new Set([...record.added, ...answer.handed.map((topic) => topic.topic)])]
      })
    } catch (error) {
      // The rules still go out: an agent handed them twice has lost nothing.
      logError(NAME, error, { event: input.hook_event_name, file })
    }
  }
  return { ...tellOf(input, answer.tooLong), hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: answer.text } }
}

function beforeCall(input) {
  const file = recordOf(input)
  if (file === null) return pass()
  const needed = topicsForCall(load(input, file), input)
  if (needed.length === 0) return pass()

  let answer = null
  try {
    answer = updateRecord(file, (record) => {
      const fresh = needed.filter((topic) => !record.added.includes(topic.topic))
      if (fresh.length === 0) return null
      const composed = compose(fresh, HOLD_LEAD, 'They come when you make this call again.')
      record.added = [...new Set([...record.added, ...composed.handed.map((topic) => topic.topic)])]
      return composed
    })
  } catch (error) {
    logError(NAME, error, { event: input.hook_event_name, file })
    return pass()
  }
  if (answer === null) return pass()
  return { ...tellOf(input, answer.tooLong), ...denyToolCall(answer.text) }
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
