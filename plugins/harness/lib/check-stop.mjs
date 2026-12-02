/**
 * The end of a turn against the check of its task.
 *
 * A turn whose last message reports the task done, fixed or complete is sent
 * back to work when the record does not show it, with exactly what is
 * missing. One that reports it passed, verified or certified is held to more:
 * a different agent than the builder must have recorded a pass for every
 * agreed check. What an agent says decides only whether the question is asked;
 * the answer comes from the check file, the transcripts and git.
 *
 * Telling a report of done from any other sentence is kept narrow on
 * purpose, and is a list: a sentence counts only when it matches one of
 * `DONE`, holds none of the words in `HEDGES`, and is not a question. A
 * report worded another way is not held, and a turn is sent back at most
 * once (`guard` in `lib/hook.mjs`), so nothing here can trap one.
 *
 * In a checkout whose record cannot be read no task is known, so no record
 * can show the report: the turn is sent back naming the file, and not held
 * to the check of the task its branch names.
 */

import { DECLARE_TOOL, UnreadableCheck, VERIFY_TOOL, checkPath, noteTranscript, quoted, readCheck } from './check.mjs'
import { checksSummary, evaluate, sameAgent } from './check-state.mjs'
import { harnessHome, logError } from './home.mjs'
import { checkLessonsSaid, lessonsForNaming } from './lesson.mjs'
import { NoPlace, placeOf } from './state-place.mjs'
import { oneLine, taskLabel } from './state.mjs'

const FINISHED = '(?:done|complete|completed|finished|fixed|resolved)'

/** What a sentence that reports the task done looks like. */
export const DONE = [
  // "Done.", "All done", "Fixed the total", "Completed": the sentence opens with the word.
  new RegExp(`^(?:all\\s+)?${FINISHED}\\b`, 'i'),
  // "The task is done", "the fix is complete", "everything has been fixed", "it's finished".
  new RegExp(`\\b(?:task|work|issue|bug|fix|feature|change|implementation|everything|all|it|this|that)(?:\\s+(?:is|are|was|has been|have been)|'s)\\s+(?:now\\s+|all\\s+|fully\\s+)?${FINISHED}\\b`, 'i'),
  // "All tests pass", "the tests passed", "every test passes", "tests are green".
  /\btests?\s+(?:now\s+|all\s+)?(?:pass|passes|passed|are passing|are green)\b/i,
  // "The suite is green", "the suite passes".
  /\bsuite\s+(?:is\s+|now\s+)?(?:green|passes|passed|passing)\b/i,
]

/**
 * What a sentence that reports the task checked by somebody looks like: the
 * words passed, verified and certified said of the task, the work or its
 * checks. That is a verifier's claim, and it takes a different agent than
 * the one that built. Tests and a suite that passed are the builder's own
 * claim, and are among `DONE`.
 */
export const VERIFIED = [
  // "Verified.", "Certified: …".
  /^(?:verified|certified)\b/i,
  // "The task is verified", "the change is certified", "everything has been verified".
  /\b(?:task|work|issue|fix|feature|change|implementation|checks?|everything|all|it|this|that)\s+(?:is|are|was|has been|have been)\s+(?:now\s+|all\s+|fully\s+)?(?:verified|certified)\b/i,
  // "Every agreed check passed", "all checks pass".
  /\b(?:every|all|each|both)\s+(?:of\s+the\s+)?(?:agreed\s+|acceptance\s+)*checks?\s+(?:has\s+|have\s+)?(?:passed|pass|passes)\b/i,
  // "The task has passed", "the work passed", "QA passed", "review has passed".
  /\b(?:task|work|issue|fix|feature|change|implementation|qa|review|verification|certification|acceptance)\s+(?:has\s+|have\s+)?passed\b/i,
]

/** A sentence with one of these says what is not so, not yet so, or so only if: it reports nothing done. */
export const HEDGES = /\b(?:not|never|no|nothing|none|cannot|until|unless|once|when|if|will|would|should|must|still|yet|todo|remaining|remains?|needs?|waiting|except|but)\b|n't\b|n’t\b/i

/**
 * Whether `message`, the last message of a turn, reports the task done or
 * its checks verified: `{ done, verified, said }`, `said` being the first
 * sentence that does.
 */
export function claimOf(message) {
  const claim = { done: false, verified: false, said: null }
  if (typeof message !== 'string') return claim
  for (const raw of message.split(/(?<=[.!?:])\s+|\n+/)) {
    const sentence = raw.replace(/^[\s>*_#`-]+/, '').replace(/[\s*_`]+$/, '')
    if (!sentence || sentence.endsWith('?') || HEDGES.test(sentence)) continue
    const done = DONE.some((pattern) => pattern.test(sentence))
    const verified = VERIFIED.some((pattern) => pattern.test(sentence))
    if (done || verified) claim.said ??= sentence
    claim.done ||= done
    claim.verified ||= verified
  }
  return claim
}

const SAID_MAX = 160
const said = (text) => {
  const line = oneLine(text)
  return quoted(line.length > SAID_MAX ? `${line.slice(0, SAID_MAX - 1)}…` : line)
}

/**
 * What stands between a turn that is ending and what its last message
 * reports, or `null` when nothing does or nothing was reported. `input` is
 * what Claude Code tells a `Stop` or `SubagentStop` hook.
 *
 * Returns `{ sentBack, toldPerson }`: the agent's next instruction, and the
 * line a person is told when the turn ends all the same.
 */
export function stopFinding(input) {
  const claim = claimOf(input.last_assistant_message)
  if (!claim.done && !claim.verified) return null

  const caller = { session_id: input.session_id ?? null, agent_id: typeof input.agent_id === 'string' && input.agent_id ? input.agent_id : null }
  let place
  try {
    place = placeOf({ cwd: input.cwd, transcriptPath: typeof input.transcript_path === 'string' ? input.transcript_path : null, agentId: caller.agent_id }, 'nothing is checked')
  } catch (error) {
    // A record that cannot be read names no task, so none can be taken from the branch to hold the report to.
    if (error instanceof NoPlace && error.reason === 'unreadable') return unknownTask(claim, error.message)
    if (error instanceof NoPlace) return null // no task is named here, so there is none to report done
    throw error
  }
  const { ctx, task, line } = place
  const label = taskLabel({ task: task.key, issue: task.issue, branch: task.branch })
  const file = checkPath(harnessHome(), ctx.name, task.key)

  let record
  try {
    record = readCheck(file)
  } catch (error) {
    if (!(error instanceof UnreadableCheck)) throw error
    return finding(claim, label, ctx.name, 'not known', [`The check file could not be read: ${error.message}. Tell the person; the file is ${file}`])
  }
  if (!record) {
    // Only work that names a task is held to a check: an issue, a feature, or a task a HARNESS-TASK line names.
    if (!line && task.issue === null && task.feature === null) return null
    return finding(claim, label, ctx.name, 'no check', [
      `No check is declared for ${label} in ${ctx.name}, so it cannot be reported done or passed. Declare the check first, with the ${DECLARE_TOOL} tool: the test command that must fail first and pass after, the suite command, the files the diff may touch and the acceptance checks. A person then agrees to it.`,
    ])
  }

  noteTranscript(file, { session_id: caller.session_id, transcript_path: input.transcript_path })
  const evaluation = evaluate(record, { root: ctx.root, transcriptPath: input.transcript_path })
  const built = evaluation.evidence.builders.some((builder) => sameAgent(builder, caller))
  // A subagent that built nothing and reports no check verified speaks of its own errand, not of the task.
  if (caller.agent_id && !built && !claim.verified) return null

  const missing = evaluation.missing.map((item) => item.text)
  if (!missing.length) {
    // A check a lesson points at is named with the lesson, so the refusal says which failure it is there to stop (#15).
    const lessons = lessonsToName()
    const lessonsOf = (id) => checkLessonsSaid(lessons, ctx.name, task.key, id)
    for (const check of evaluation.checks.filter((each) => each.result === 'fail')) {
      const lesson = lessonsOf(check.id)
      missing.push(`The acceptance check ${quoted(check.id)} failed when a different agent ran it (tool call ${check.recorded.evidence?.tool_use_id ?? 'not named'}, commit ${String(check.recorded.commit).slice(0, 7)}): do ${quoted(check.action)}, and see ${quoted(check.observation)}.${lesson ? ` ${lesson.charAt(0).toUpperCase()}${lesson.slice(1)}.` : ''}`)
    }
    if (claim.verified && evaluation.state === 'needs_review') {
      const open = evaluation.checks.filter((check) => check.result === 'unverified').map((check) => `${quoted(check.id)} (${[check.why, lessonsOf(check.id)].filter(Boolean).join('; ')})`)
      missing.push(
        `The task is not verified: ${checksSummary(evaluation.checks)}. ${built ? 'This agent built the work, so it cannot verify it: a different agent must' : 'A different agent than the one that built the work must'} run every agreed check and record each result with the ${VERIFY_TOOL} tool. Without a result that counts: ${open.join(', ')}.`,
      )
    }
  }
  return missing.length ? finding(claim, label, ctx.name, evaluation.state, missing) : null
}

/**
 * The lessons a turn sent back names, or none. Naming a lesson never stops a
 * turn being sent back: the Stop hook lets a turn end when it breaks, so
 * whatever goes wrong in reading the lessons is caught here, the reason goes
 * to the error log, and the turn is sent back without them.
 */
function lessonsToName() {
  try {
    return lessonsForNaming()
  } catch (error) {
    logError('check', error, { note: 'a turn was sent back without naming its lessons' })
    return []
  }
}

/** What `claim` reports, as the harness words it. */
const reported = (claim) => (claim.done && claim.verified ? 'the task done and verified' : claim.done ? 'the task done' : 'the task passed, verified or certified')

/** The finding for a report of done in a checkout whose record cannot be read, `why` saying so and naming the file. */
function unknownTask(claim, why) {
  const what = reported(claim)
  return {
    sentBack: `Sent back by the harness: this turn reports ${what} (${said(claim.said)}), and no record can show it. ${why} Do not change, move or remove the file. Tell the person the record cannot be read, and do not report the task done until they have put it right.`,
    toldPerson: `The harness let this turn end, though it reports ${what} and no record can show it. ${why}`,
  }
}

function finding(claim, label, repo, state, missing) {
  const what = reported(claim)
  return {
    sentBack: [
      `Sent back by the harness: this turn reports ${what} (${said(claim.said)}), and the record of ${label} in ${repo} does not show it. State: ${state}.`,
      ['Missing:', ...missing.map((item) => `- ${item}`)].join('\n'),
      "An agent's statement is not proof: the harness reads the commands and their exit codes from the transcripts. Do what is missing, or say plainly what is not done; do not report the task done until the record shows it.",
    ].join('\n\n'),
    toldPerson: `The harness let this turn end, though it reports ${what} and the record of ${label} in ${repo} does not show it (state: ${state}). Missing: ${missing.join(' ')}`,
  }
}
