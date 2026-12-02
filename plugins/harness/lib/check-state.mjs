/**
 * The state a task's check is in, and what is missing for "done".
 *
 * Nothing here is stored. The state is worked out each time it is asked,
 * from the check file (what was declared, who agreed, what a verifying agent
 * recorded), the transcripts (what ran) and git (what the diff touches, which
 * commit the work is at). So it cannot be set by an agent: it can only be
 * earned.
 *
 *   proposed      declared, and no person has agreed yet: no agreement is
 *                 stored, or the one stored is not a person's approval of
 *                 that call as the transcript records it (`agreementOf()`)
 *   ready         agreed, and nothing has run
 *   building      the proof is incomplete
 *   blocked       the proof cannot be completed: the declared test cannot
 *                 fail, or a declared file was edited before the test was
 *                 seen failing. A person has to agree to a new check.
 *   needs_review  red run, green run and suite run after the last edit, and
 *                 a diff inside the declared files: all a builder can do
 *   failed        a different agent ran an agreed check and it failed
 *   verified      a different agent recorded a pass for every agreed check,
 *                 on the current commit with a clean tree
 */

import { AGREE_TOOL, DECLARED_IS_DATA, DECLARE_TOOL, UnreadableCheck, VERIFY_TOOL, checkPath, contractLines, inFiles, quoted, readCheck } from './check.mjs'
import { callRecordOf, evidenceOf } from './check-evidence.mjs'
import { EMPTY_TREE, changedSince, treeOf } from './check-tree.mjs'
import { git } from './git.mjs'
import { harnessHome } from './home.mjs'

const short = (sha) => (typeof sha === 'string' ? sha.slice(0, 7) : 'none')
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`
const NAMED_FILES = 10

/** The same agent: the same session and, for a subagent, the same id. */
export const sameAgent = (a, b) => (a.session_id ?? null) === (b.session_id ?? null) && (a.agent_id ?? null) === (b.agent_id ?? null)

/**
 * What the work changed since the check was declared: every file that
 * differs from the commit it started from, committed or not, and every new
 * file git does not ignore. `outside` are those not among the declared files.
 */
function scopeOf(root, record) {
  if (!root) return { known: false, why: 'no checkout of the repository was found here', changed: [], outside: [] }
  const base = record.base_commit ?? EMPTY_TREE
  const changed = changedSince(root, base)
  if (changed === null) return { known: false, why: `git could not compare the work with the commit it started from (${short(base)})`, changed: [], outside: [] }
  return { known: true, changed, outside: changed.filter((file) => !inFiles(record.contract.files, file)) }
}

/** A run as it is quoted: its exit code, the tool call that showed it, and when. */
const runShown = (run) => `exit ${run.exit}, tool call ${run.tool_use_id}, ${run.at}`

/** What is said of the test or the suite when no run of it counts as green. */
function noGreen(what, last, unknown, lastEdit, declared) {
  const later = unknown && (!last || unknown.at > last.at) ? ` A later run could not be judged (tool call ${unknown.tool_use_id}): ${unknown.why}.` : ''
  const rerun = `Run it as declared, with nothing after it: ${quoted(declared)}.`
  if (!last) return `${what} has not been seen running${lastEdit ? ' since the check was declared' : ''}.${later} ${rerun}`
  if (last.exit !== 0) return `${what} last exited ${last.exit} (tool call ${last.tool_use_id}, ${last.at}).${later}`
  const since = lastEdit.unseen ? 'was changed after that, by a command the harness could not read as an edit' : `was edited after that (${lastEdit.at})`
  return `${what} was not run after the last edit: it last exited 0 at ${last.at}, and ${quoted(lastEdit.file)} ${since}.${later} ${rerun}`
}

/** The transcripts a check is read from: those its record names, and that of the session that asks. */
export const transcriptsOf = (record, transcriptPath = null) => [...record.transcripts, ...(transcriptPath ? [{ session_id: null, path: transcriptPath }] : [])]

/** Where a person's approval of one tool call at the prompt is recorded, as seen live on Claude Code 2.1.311 (2026-11-12). */
const PERSON = 'user'
const PERSON_REFUSED = 'user_reject'
const ONE_CALL = 'once'
const LET_THROUGH_BY = { mode: 'the permission mode', classifier: 'the classifier' }

/**
 * Whether the agreement stored in `record` counts, read against the
 * transcripts `transcripts`: `{ counts, why }`. It counts only when the
 * transcript holds the tool call that made it, a call of the agree tool or,
 * for a check replaced or started over, of the declare tool, and the line of
 * its result says a person approved that one call at the prompt:
 * `permissionDecision` with `decision` "accept", a `source` that starts with
 * "user" and is not "user_reject", and `grantScope` "once". Those are the
 * values seen live; a call let through by the permission mode or the
 * classifier has `source` "config", and a grant that outlives the call has
 * not been seen, so it does not count. `why` says why it does not count, or
 * is `null` when none is stored; `tool` is the tool of the call it names, when
 * a transcript holds that call.
 *
 * It is read every time, never stored: an agreement the server was made to
 * store with nobody at the prompt, by a replay of the call, counts for
 * nothing.
 */
export function agreementOf(record, transcripts) {
  const stamp = record.agreed
  if (!stamp) return { counts: false, why: null }
  const id = stamp.tool_use_id
  if (typeof id !== 'string' || !id) return { counts: false, why: 'the agreement names no tool call, so no transcript can show that a person approved it' }
  return personApproval(transcripts, id, { tools: [AGREE_TOOL, DECLARE_TOOL], toolsSaid: 'the agree or declare tool', did: 'agreed to it', where: 'the transcripts of the task' })
}

/**
 * Whether the transcripts `transcripts` show that a person approved the one
 * tool call `id` at the prompt, a call of one of `tools`: `{ counts, why,
 * tool }`, by the rule `agreementOf()` states. `toolsSaid` names the tools
 * for a person, `did` says what the call did ("agreed to it") and `where`
 * which transcripts were read. The task graph holds a reopen and a close of
 * a graph to the same rule (`lib/graph-state.mjs`).
 */
export function personApproval(transcripts, id, { tools, toolsSaid, did, where }) {
  const call = callRecordOf(transcripts, id)
  const not = (why) => ({ counts: false, why, tool: call?.name ?? null })
  if (!call) return not(`the tool call that ${did}, ${id}, is not in ${where}`)
  if (!tools.includes(call.name)) return not(`the tool call it names, ${id}, is a call of ${quoted(call.name)}, not of ${toolsSaid}`)
  if (!call.result) return not(`the tool call that ${did}, ${id}, has no result in the transcript`)
  const approval = personApproved(call, id)
  if (!approval.approved) return not(approval.why)
  return { counts: true, why: null, tool: call.name, input: call.input ?? null }
}

/**
 * Whether the line of the result of the tool call `call`, as
 * `callRecordOf()` found it for the id `id`, says a person approved that one
 * call at the prompt: `{ approved, why }`, with `why` saying why not, or
 * `null`. The test is the one an agreement is held to (`agreementOf()`):
 * `permissionDecision` with `decision` "accept", a `source` that starts with
 * "user" and is not "user_reject", and `grantScope` "once". Also what
 * releases a round of repairs held for a person (`lib/rounds.mjs`).
 */
export function personApproved(call, id) {
  const not = (why) => ({ approved: false, why })
  const decided = call.decided
  if (!decided) return not(`the transcript has no record of who let the tool call ${id} through`)
  const source = typeof decided.source === 'string' ? decided.source : null
  if (call.refused || decided.decision === 'reject') return not(`the transcript records the tool call ${id} as refused${source ? ` (${quoted(source)})` : ''}, so no person approved it`)
  if (decided.decision !== 'accept') return not(`the transcript records the tool call ${id} with the decision ${quoted(String(decided.decision))}, which is not an approval`)
  if (source === 'config') return not(`the transcript records the tool call ${id} as let through by the settings (${LET_THROUGH_BY[decided.reasonType] ?? `reason ${quoted(String(decided.reasonType ?? 'not given'))}`}), not by a person at the prompt`)
  if (!source || !source.startsWith(PERSON) || source === PERSON_REFUSED) return not(`the transcript records the tool call ${id} as let through by ${quoted(String(source ?? 'nothing named'))}, not by a person at the prompt`)
  if (decided.grantScope !== ONE_CALL) return not(`the transcript records the tool call ${id} as approved by a person with ${typeof decided.grantScope === 'string' ? `grantScope ${quoted(decided.grantScope)}` : 'no grantScope'}, and only an approval of that one call (grantScope "once") counts until another grant is seen and ruled on`)
  return { approved: true, why: null }
}

/** What is missing for the builder's "done", in the order it is said: `{ code, text }` each. */
function missingOf(record, evidence, scope, agreement) {
  const { contract } = record
  const missing = []
  const add = (code, text) => missing.push({ code, text })
  const how = `It is a proposal until a person agrees to it, through the ${AGREE_TOOL} tool, which is held for their approval.`
  if (!agreement.counts) add('not-agreed', agreement.why ? `The check is not agreed by a person: ${agreement.why}. ${how}` : `The check is not agreed. ${how}`)
  if (evidence.cannot_fail) {
    add('cannot-fail', `The declared test cannot fail: it exited 0 (tool call ${evidence.cannot_fail.tool_use_id}, ${evidence.cannot_fail.at}) before any declared file was edited, so its passing shows nothing about the change. A person has to agree to a new check, declared with the ${DECLARE_TOOL} tool. To recover: declare a check whose test fails on the code as it is before the change, where a person is asked to agree to it, then run that test and see it fail before the change is made.`)
  } else if (!evidence.red) {
    const unjudged = evidence.unknown_test ? ` A run of it could not be judged (tool call ${evidence.unknown_test.tool_use_id}): ${evidence.unknown_test.why}.` : ''
    if (evidence.first_edit) {
      add(
        'no-red',
        `No red run. The task is blocked: a declared file (${quoted(evidence.first_edit.file)}, ${evidence.first_edit.at}) was ${evidence.first_edit.unseen ? 'changed, by a command the harness could not read as an edit,' : 'edited'} before the declared test was seen failing, and a red run cannot be made up afterwards.${unjudged} To recover: put the declared files back as they were before the change (stash it or revert it), declare the check again with the ${DECLARE_TOOL} tool (the same check will do), where a person is asked to agree to it again and the proof is counted from that moment, then run the declared test and see it fail before the change is made again.`,
      )
    }
    else add('no-red', `No red run: the declared test has not been seen failing.${unjudged} Run it as declared, before any declared file is edited: ${quoted(contract.test_command)}.`)
  }
  if (!evidence.green) add('no-green', `No green run after the last edit: ${noGreen('the declared test', evidence.last_test, evidence.unknown_test, evidence.last_edit, contract.test_command)}`)
  if (!evidence.suite) add('no-suite', `The suite was not seen passing after the last edit: ${noGreen('the suite', evidence.last_suite, evidence.unknown_suite, evidence.last_edit, contract.suite_command)}`)
  if (!scope.known) add('no-diff', `The diff could not be read: ${scope.why}.`)
  else if (scope.outside.length) {
    const more = scope.outside.length > NAMED_FILES ? ` and ${scope.outside.length - NAMED_FILES} more` : ''
    add('outside-files', `The diff touches ${plural(scope.outside.length, 'file')} outside the declared files: ${scope.outside.slice(0, NAMED_FILES).map(quoted).join(', ')}${more}. The declared files are ${contract.files.map(quoted).join(', ')}.`)
  }
  return missing
}

/** Each agreed check with the result that counts for it now, and why a recorded result does not count. */
function checksOf(record, evidence, head, clean) {
  return record.contract.checks.map((check) => {
    const recorded = record.verifications.filter((verification) => verification.check === check.id).at(-1) ?? null
    let result = 'unverified'
    let why = null
    if (!recorded) why = 'no agent has recorded a result for it'
    else if (evidence.builders.some((builder) => sameAgent(builder, recorded))) why = 'the agent that recorded it built the work too'
    else if (recorded.result === 'unverified') why = recorded.note ?? 'the verifying agent could not run it'
    else if (recorded.commit !== head) why = `recorded on commit ${short(recorded.commit)}, and the work is now at ${short(head)}`
    else if (!clean) why = 'the tree has uncommitted changes, so the commit it was recorded on is not what is there'
    else result = recorded.result
    return { ...check, result, why, recorded }
  })
}

/**
 * Work out where the check `record` stands. `root` is the checkout of the
 * repository, or `null` when none was found; `transcriptPath` is the
 * transcript of the session that asks, read besides the ones the record
 * names.
 *
 * Returns `{ state, missing, evidence, scope, checks, head, clean,
 * agreement }`; `agreement` is what `agreementOf()` makes of the agreement.
 * `missing` is what stands between the work and the builder's "done", each
 * as `{ code, text }`.
 */
export function evaluate(record, { root, transcriptPath = null }) {
  const transcripts = transcriptsOf(record, transcriptPath)
  const agreement = agreementOf(record, transcripts)
  // The declared files as they are now, compared with the notes made before each run of the test (`lib/check-tree.mjs`).
  const current = root ? treeOf(root, record.base_commit, (file) => inFiles(record.contract.files, file)) : null
  const evidence = evidenceOf({ contract: record.contract, since: record.declared.at, root, transcripts, trees: record.trees ?? [], current })
  const scope = scopeOf(root, record)
  const head = root ? git(root, 'rev-parse', '--verify', '--quiet', 'HEAD') : null
  const clean = root ? git(root, 'status', '--porcelain') === '' : false
  const missing = missingOf(record, evidence, scope, agreement)
  const checks = checksOf(record, evidence, head, clean)

  let state
  if (!agreement.counts) state = 'proposed'
  else if (evidence.cannot_fail || (!evidence.red && evidence.first_edit)) state = 'blocked'
  else if (missing.length) state = evidence.red || evidence.last_edit || evidence.last_test || evidence.last_suite ? 'building' : 'ready'
  else if (checks.some((check) => check.result === 'fail')) state = 'failed'
  else if (checks.every((check) => check.result === 'pass')) state = 'verified'
  else state = 'needs_review'
  return { state, missing, evidence, scope, checks, head, clean, agreement }
}

/** One line on how far the acceptance checks are. */
export function checksSummary(checks) {
  const current = checks.filter((check) => check.result !== 'unverified').length
  return `${current} of ${plural(checks.length, 'acceptance check')} ${current === 1 ? 'has' : 'have'} a result that counts`
}

/**
 * The check as a person or an agent reads it: the contract, who agreed, the
 * state, what the transcripts show and what is missing. Every text an agent
 * declared or recorded is quoted, and said to be data.
 */
export function renderCheck({ label, repo }, record, evaluation) {
  const { state, missing, evidence, scope, checks, agreement } = evaluation
  const by = (stamp) => `session ${stamp.session_id ?? 'not known'}${stamp.agent_id ? `, subagent ${stamp.agent_id}${stamp.agent_type ? ` (${stamp.agent_type})` : ''}` : ''}`
  const run = (name, found, last) => `    ${name}: ${found ? runShown(found) : last ? `none that counts (the last run: ${runShown(last)})` : 'none seen'}`
  const checkLine = (check, i) => {
    const how = check.recorded?.evidence ? `, tool call ${check.recorded.evidence.tool_use_id} (${check.recorded.evidence.tool}), commit ${short(check.recorded.commit)}` : ''
    const note = check.result === 'unverified' ? ` (${check.why})` : check.recorded?.note ? ` (${quoted(check.recorded.note)})` : ''
    return `    ${i + 1}. ${quoted(check.id)}: ${check.result}${check.result === 'unverified' ? '' : how}${note}`
  }
  const lines = [
    `Check of ${label} in ${repo}, state: ${state}`,
    DECLARED_IS_DATA,
    '',
    `- Declared ${record.declared.at} by ${by(record.declared)}`,
    agreement.counts
      ? `- Agreed by ${record.agreed.by}, ${record.agreed.at} (session ${record.agreed.session_id ?? 'not known'}, tool call ${record.agreed.tool_use_id})`
      : agreement.why
        ? `- Not agreed by a person: ${agreement.why}. A person agrees through the ${AGREE_TOOL} tool, which is held for their approval`
        : `- Not agreed: a person agrees through the ${AGREE_TOOL} tool, which is held for their approval`,
    ...contractLines(record.contract),
    '- What the transcripts show, from the declaration on:',
    run('red run', evidence.red, null),
    run('green run', evidence.green, evidence.last_test),
    run('suite run', evidence.suite, evidence.last_suite),
    `- Files changed since the check was declared: ${scope.known ? `${scope.changed.length}, ${scope.outside.length ? `${scope.outside.length} outside the declared files` : 'none outside the declared files'}` : `not known (${scope.why})`}`,
    `- Results of the acceptance checks, recorded by a different agent than the one that built (${VERIFY_TOOL}):`,
    ...checks.map(checkLine),
    ...(missing.length ? ['- Missing for "done":', ...missing.map((item) => `    - ${item.text}`)] : []),
  ]
  return lines.join('\n')
}

export const RESULT_SCHEMA = 'harness-check-result/1'

/** A run as a receipt keeps it: no command line, which may hold a secret. */
const keptRun = (run) => (run ? { exit: run.exit, tool_use_id: run.tool_use_id, session_id: run.session_id, agent_id: run.agent_id, at: run.at } : null)

/**
 * What the receipt of a task stores of its check, or `null` for a task with
 * no check. `ctx` and `task` are the repository and the task as the receipt
 * hook has them (`repoContext()`, `taskFor()` or a `HARNESS-TASK` line), and
 * `transcriptPath` the transcript of the session that is stopping.
 *
 * It holds the state; the red run, the green run and the suite run, each
 * with its exit code and the tool call that showed it, or `null`; one line
 * per agreed check with its result (`pass`, `fail` or `unverified`), the
 * tool call that showed it and the commit it was run on; and the codes of
 * what is missing for "done". Like the rest of a receipt it holds no command
 * line and no text an agent wrote.
 */
export function checkResult({ ctx, task, transcriptPath = null, home = harnessHome() }) {
  let record
  try {
    record = readCheck(checkPath(home, ctx.name, task.key))
  } catch (error) {
    if (!(error instanceof UnreadableCheck)) throw error
    return { schema: RESULT_SCHEMA, state: 'unreadable', error: error.message }
  }
  if (!record) return null
  const { state, missing, evidence, scope, checks, agreement } = evaluate(record, { root: ctx.root, transcriptPath })
  return {
    schema: RESULT_SCHEMA,
    state,
    declared_at: record.declared.at,
    // An agreement the transcript does not show a person gave is not kept as one.
    agreed: agreement.counts ? record.agreed : null,
    red_run: keptRun(evidence.red),
    green_run: keptRun(evidence.green),
    suite_run: keptRun(evidence.suite),
    files_changed: scope.known ? scope.changed.length : null,
    files_outside: scope.known ? scope.outside.length : null,
    checks: checks.map((check) => {
      const counts = check.result !== 'unverified'
      return { id: check.id, result: check.result, evidence: counts ? (check.recorded.evidence?.tool_use_id ?? null) : null, tool: counts ? (check.recorded.evidence?.tool ?? null) : null, commit: counts ? check.recorded.commit : null, why: check.why }
    }),
    missing: missing.map((item) => item.code),
  }
}
