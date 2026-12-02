/**
 * The tools of the check server: what an agent calls to declare the check of
 * its task and to read it.
 *
 * Which task a call is for, and which agent made it, is never an argument:
 * the ticket the check hook left for the call says so, from what Claude Code
 * told the hook (`state-tickets.mjs`). An argument could be got wrong, or
 * made up.
 */

import { join } from 'node:path'
import { AGREE_TOOL, CHECKS_MAX, CHECK_TEXT_MAX, COMMAND_MAX, DECLARE_TOOL, FILES_MAX, NOTE_MAX, RESULTS, RefusedContract, SHOW_TOOL, TOOL_PREFIX, UnreadableCheck, VERIFY_TOOL, addVerification, agreeCheck, checkContract, checkPath, contractDigest, declareCheck, quoted, readCheck } from './check.mjs'
import { callsOf } from './check-evidence.mjs'
import { agreementOf, checksSummary, evaluate, renderCheck, sameAgent, transcriptsOf } from './check-state.mjs'
import { harnessHome } from './home.mjs'
import { oneLine } from './state.mjs'
import { subagentsDir } from './transcript.mjs'
import { NoPlace, placeOf } from './state-place.mjs'
import { taskLabel } from './state.mjs'
import { takeTicket } from './state-tickets.mjs'

const text = (description) => ({ type: 'string', description })

/** The tools as `tools/list` gives them. */
export const CHECK_TOOLS = [
  {
    name: 'declare',
    description: `Declare the check of this task before the work: what "done" will mean for it. The harness later reads the commands and exit codes from the transcripts, and accepts no statement as proof. Declare it when the failing test exists and before you touch any of the declared files: the test command has to be seen failing first, and one that already passes is refused as a check that cannot fail. The check is a proposal until a person agrees to it (the ${AGREE_TOOL} tool, which is held for their approval); once agreed, only a person can change it. The task is the one your branch, or the HARNESS-TASK line that opens your prompt or brief, names.`,
    inputSchema: {
      type: 'object',
      properties: {
        test_command: text(`The test command that must fail on the current code and pass after the change, exactly as it will be run: one command, or commands joined by &&, of at most ${COMMAND_MAX} characters. Not piped, not followed by || or ;.`),
        suite_command: text('The full-suite command that must pass after the last edit, written the same way.'),
        files: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: FILES_MAX, description: 'The files the diff may touch, as paths or patterns from the top of the repository: src/**, test/*.mjs, README.md. ** crosses folders, * does not.' },
        checks: {
          type: 'array',
          minItems: 1,
          maxItems: CHECKS_MAX,
          description: 'The acceptance checks, as a person would observe them. A different agent than the one that builds runs every one of them before the task is verified.',
          items: {
            type: 'object',
            properties: {
              id: text('A short name in lower-case letters, digits and hyphens, such as total-shown.'),
              action: text(`What a person does: one line of at most ${CHECK_TEXT_MAX} characters.`),
              observation: text('What they must then see, on one line.'),
            },
            required: ['id', 'action', 'observation'],
            additionalProperties: false,
          },
        },
      },
      required: ['test_command', 'suite_command', 'files', 'checks'],
      additionalProperties: false,
    },
  },
  {
    name: 'agree',
    description: `Ask the person to agree to the check that was declared for this task. The call is held at their approval prompt with the check in front of them: only their approval there agrees to it, and with nobody there to answer it stays a proposal. It takes no arguments: who agreed is never something an agent says.`,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'verify',
    description: `Record the result of one agreed acceptance check of this task, after running it: pass, fail or unverified, with the id of the tool call that showed it. Only an agent that built none of the work can verify: one whose transcript holds none of the edits. A check whose tool was unavailable, or whose app could not be started, is unverified, never pass. A pass or a fail is recorded against the current commit, so the tree must be clean. The task is verified when a different agent than the builder recorded a pass for every agreed check on the current commit.`,
    inputSchema: {
      type: 'object',
      properties: {
        check: text('The id of the acceptance check, as the check declares it.'),
        result: { type: 'string', enum: RESULTS, description: 'pass: you did the action and saw the required observation. fail: you did it and did not. unverified: you could not run it.' },
        evidence: text('The id of the tool call in your own transcript that showed the result: the tool_use id of the command or tool use, such as toolu_…. Needed for pass and fail.'),
        note: text(`What was seen, or why the check could not be run: one line of at most ${NOTE_MAX} characters.`),
      },
      required: ['check', 'result'],
      additionalProperties: false,
    },
  },
  {
    name: 'show',
    description: 'Show the check of this task: the contract that was declared, whether a person agreed to it, the state the task is in, and what the transcripts show of it so far.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
]

/** What a call that did nothing says it did not do, by tool. */
export const OUTCOME = { declare: 'nothing was declared', agree: 'nothing was agreed', verify: 'nothing was recorded', show: 'there is nothing to show' }

const sentence = (words) => words.charAt(0).toUpperCase() + words.slice(1)
const listed = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)
const typeOf = (value) => (value === undefined ? 'missing' : value === null ? 'null' : Array.isArray(value) ? 'a list' : typeof value === 'object' ? 'an object' : typeof value === 'string' ? 'text' : `a ${typeof value}`)
const named = (words) => (words.length > 80 ? `${words.slice(0, 79)}…` : words)

/** A call the tool refuses: the text says why and what to send instead. */
export class Refusal extends Error {}

/** The arguments of a call of `tool`: named, none the tool does not take, none it needs missing. Throws `Refusal`. */
function checkArguments(tools, tool, args) {
  const schema = tools.find((each) => each.name === tool).inputSchema
  const takes = Object.keys(schema.properties)
  const outcome = `${sentence(OUTCOME[tool])}.`
  const takesWhat = takes.length ? `It takes ${listed(takes)}.` : 'It takes no arguments.'
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new Refusal(`The ${tool} tool takes named arguments, and this call gave ${typeOf(args)}. ${takesWhat} ${outcome}`)
  const unknown = Object.keys(args).filter((key) => !takes.includes(key))
  if (unknown.length) throw new Refusal(`The ${tool} tool takes no \`${named(unknown[0])}\`. ${takesWhat} ${outcome}`)
  const missing = (schema.required ?? []).filter((key) => !Object.hasOwn(args, key))
  if (missing.length) throw new Refusal(`The ${tool} tool needs \`${missing[0]}\`: ${schema.properties[missing[0]].description} ${outcome}`)
  return args
}

/** Which agent made the call: the ticket the check hook left for it. Throws `Refusal` when there is none. */
function callerOf(tool, ticket) {
  if (ticket && ticket.tool === `${TOOL_PREFIX}${tool}`) return ticket
  throw new Refusal(
    `The harness could not tell which agent made this call: the hook that runs before each call of this tool left no note of it, so ${OUTCOME[tool]}. The hooks of the harness plugin are not running in this session: they are turned off when \`disableAllHooks\` is set in the settings, and the plugin's hooks.json must be loaded with it.`,
  )
}

/** The task of the calling agent, how it is named, and the file of its check. */
export function whereFor(caller, tool) {
  const { ctx, task } = placeOf({ cwd: caller.cwd, transcriptPath: caller.transcript_path, agentId: caller.agent_id }, OUTCOME[tool])
  return { ctx, task, label: taskLabel({ task: task.key, issue: task.issue, branch: task.branch }), file: checkPath(harnessHome(), ctx.name, task.key) }
}

/** The check in `file`, or a refusal that says it cannot be read. */
function readFor({ label, ctx, file }, tool) {
  try {
    return readCheck(file)
  } catch (error) {
    if (!(error instanceof UnreadableCheck)) throw error
    throw new Refusal(`The check file of ${label} in ${ctx.name} could not be read: ${error.message}, so ${OUTCOME[tool]}. Tell the person; the file is ${file}`)
  }
}

const HOW_TO_AGREE = `A person agrees to it through the ${AGREE_TOOL} tool, which is held for their approval`

function declareFor(caller, args) {
  const where = whereFor(caller, 'declare')
  const { ctx, task, label, file } = where
  let contract
  try {
    contract = checkContract(args)
  } catch (error) {
    if (error instanceof RefusedContract) throw new Refusal(`${error.message} Nothing was declared.`)
    throw error
  }
  readFor(where, 'declare')
  // A person approved this very contract at the prompt the hook held the call at.
  const approved = caller.held === 'replace' && caller.digest === contractDigest(contract)
  const { record, outcome } = declareCheck(file, { ctx, task }, contract, caller, { approved })
  if (outcome === 'same') return { text: `Already declared for ${label} in ${ctx.name}: nothing changed.`, isError: false }
  if (outcome === 'agreed-already') throw new Refusal(`The check of ${label} in ${ctx.name} was agreed by a person (${record.agreed.at}), and only a person can change it: a new declaration is held at their approval prompt, and this call was not approved there. Call the ${DECLARE_TOOL} tool again if the check has to change, and say why to the person. Nothing was declared.`)
  if (outcome === 'restarted') return { text: `The check of ${label} in ${ctx.name} was declared again and is agreed by a person at the approval prompt: the proof is counted from now (${record.declared.at}). Run the declared test and see it fail before any declared file is edited. The declaration it restarts is kept in the file.`, isError: false }
  if (record.agreed) return { text: `The check of ${label} in ${ctx.name} was replaced, and the new one is agreed by a person at the approval prompt. The one it replaces is kept in the file.`, isError: false }
  return { text: `Check declared for ${label} in ${ctx.name}. It is proposed, not agreed: "done" is refused until a person agrees to it. ${HOW_TO_AGREE}.`, isError: false }
}

/** Record that a person agreed, when the hook held this call at their prompt and they approved the contract that is still there. */
function agreeFor(caller) {
  const where = whereFor(caller, 'agree')
  const { ctx, label, file } = where
  const record = readFor(where, 'agree')
  if (!record) throw new Refusal(`No check is declared for ${label} in ${ctx.name}, so there is nothing to agree to. Declare it with the ${DECLARE_TOOL} tool first.`)
  // An agreement is read against the transcripts every time: one stored that no transcript shows a person gave can be given again.
  const agreement = agreementOf(record, transcriptsOf(record, caller.transcript_path))
  if (agreement.counts) return { text: `The check of ${label} in ${ctx.name} was already agreed (${record.agreed.by}, ${record.agreed.at}): nothing changed.`, isError: false }
  if (caller.held !== 'agree' || typeof caller.digest !== 'string') throw new Refusal(`Only a person agrees to a check, at the approval prompt this call is held at, and this call was not held there. Nothing was agreed. Call the ${AGREE_TOOL} tool again.`)
  const { outcome } = agreeCheck(file, caller.digest, caller, { over: Boolean(record.agreed) })
  if (outcome === 'changed') throw new Refusal(`The check of ${label} in ${ctx.name} changed since the person was shown it, so their approval was for another check. Nothing was agreed. Call the ${AGREE_TOOL} tool again, and they are shown the check as it is now.`)
  if (outcome !== 'agreed') throw new Refusal(`The check of ${label} in ${ctx.name} changed while it was being agreed. Nothing was agreed. Call the ${AGREE_TOOL} tool again.`)
  return { text: `Check agreed for ${label} in ${ctx.name}, by a person at the approval prompt. An agent can no longer change it.`, isError: false }
}

/** What an agent id looks like: it is put into a path, so nothing else is. */
const AGENT_ID = /^[A-Za-z0-9_-]{1,128}$/
const EVIDENCE_SHOWN = 160

/** The tool call `id` of the calling agent's own transcript, when it ran and came back; else `null`. A call of a check tool is never one. */
export function ownCall(caller, id) {
  if (typeof caller.transcript_path !== 'string' || !caller.transcript_path) return null
  if (caller.agent_id && !AGENT_ID.test(caller.agent_id)) return null
  const path = caller.agent_id ? join(subagentsDir(caller.transcript_path), `agent-${caller.agent_id}.jsonl`) : caller.transcript_path
  return callsOf(path, { sessionId: caller.session_id, agentId: caller.agent_id ?? null }).find((call) => call.id === id && !call.name.startsWith(TOOL_PREFIX)) ?? null
}

/** Record what a verifying agent found for one acceptance check. */
function verifyFor(caller, args) {
  const where = whereFor(caller, 'verify')
  const { ctx, label, file } = where
  const nothing = 'Nothing was recorded.'
  for (const name of ['check', 'result', 'evidence', 'note']) {
    if (Object.hasOwn(args, name) && typeof args[name] !== 'string') throw new Refusal(`\`${name}\` is text. ${nothing}`)
  }
  if (!RESULTS.includes(args.result)) throw new Refusal(`\`result\` is pass, fail or unverified, and "${named(oneLine(args.result))}" is none of them. ${nothing}`)
  const note = Object.hasOwn(args, 'note') ? oneLine(args.note) : null
  if (note !== null && note.length > NOTE_MAX) throw new Refusal(`\`note\` is ${note.length} characters, and at most ${NOTE_MAX} are kept. ${nothing}`)

  const record = readFor(where, 'verify')
  if (!record) throw new Refusal(`No check is declared for ${label} in ${ctx.name}, so there is nothing to verify. ${nothing}`)
  const agreement = agreementOf(record, transcriptsOf(record, caller.transcript_path))
  if (!agreement.counts) throw new Refusal(`The check of ${label} in ${ctx.name} is not agreed${agreement.why ? ` by a person: ${agreement.why}` : ''}. It is a proposal until a person agrees to it, and a proposal is not verified. ${nothing}`)
  const check = record.contract.checks.find((each) => each.id === args.check)
  if (!check) throw new Refusal(`The check of ${label} in ${ctx.name} has no acceptance check "${named(oneLine(args.check))}". Its checks are ${record.contract.checks.map((each) => quoted(each.id)).join(', ')}. ${nothing}`)
  if (!ctx.root) throw new Refusal(`No checkout of ${ctx.name} was found where this agent works, so the commit a result belongs to is not known. ${nothing}`)

  const before = evaluate(record, { root: ctx.root, transcriptPath: caller.transcript_path })
  if (before.evidence.builders.some((builder) => sameAgent(builder, caller))) {
    throw new Refusal(`This agent built the work of ${label} in ${ctx.name}: its own transcript holds edits to the repository, or the red run. A different agent must verify, one that made none of the edits. ${nothing} The task stays at ${before.state === 'verified' || before.state === 'failed' ? 'needs_review' : before.state}.`)
  }

  let evidence = null
  if (Object.hasOwn(args, 'evidence')) {
    const call = ownCall(caller, args.evidence)
    if (!call) throw new Refusal(`"${named(oneLine(args.evidence))}" is not a tool call of this agent that ran and came back. \`evidence\` is the id of the command or tool use in your own transcript that showed the result. ${nothing}`)
    if (before.evidence.last_edit && new Date(call.finished).toISOString() < before.evidence.last_edit.at) throw new Refusal(`The tool call ${call.id} ran before the last edit (${quoted(before.evidence.last_edit.file)}, ${before.evidence.last_edit.at}), so it shows nothing about the work as it is now. Run the check again and record that. ${nothing}`)
    // A pass is shown by a call that worked. Where the check is that a command fails, the call that shows it tests for the failure and passes.
    if (args.result === 'pass' && call.failed) throw new Refusal(`The tool call ${call.id} failed${call.exit === null ? '' : ` (it exited ${call.exit})`}, and a call that failed does not show a pass. Record what it showed, a fail, or run the check so that the call passes when the required observation holds (a command that must fail: \`<command>; test $? -eq <code>\`) and record that call. ${nothing}`)
    const shownAs = oneLine(typeof call.input.command === 'string' ? call.input.command : call.name)
    evidence = { tool_use_id: call.id, tool: call.name, shown: shownAs.length > EVIDENCE_SHOWN ? `${shownAs.slice(0, EVIDENCE_SHOWN - 1)}…` : shownAs }
  } else if (args.result !== 'unverified') {
    throw new Refusal(`A ${args.result} needs \`evidence\`: the id of the tool call in your own transcript that showed it. A check that could not be run is recorded as unverified. ${nothing}`)
  }
  if (args.result !== 'unverified' && (!before.head || !before.clean)) {
    throw new Refusal(`A result is recorded against a commit, and ${before.head ? 'the tree has uncommitted changes' : 'there is no commit yet'}. Have the work committed, run the check on that commit, and record it then. ${nothing}`)
  }

  const written = addVerification(file, record.digest, { check: check.id, result: args.result, evidence, note, commit: before.head, clean: before.clean }, caller)
  if (!written) throw new Refusal(`The check of ${label} in ${ctx.name} changed while this result was being recorded. ${nothing} Read it again with the ${SHOW_TOOL} tool.`)
  const after = evaluate(written, { root: ctx.root, transcriptPath: caller.transcript_path })
  const on = before.head ? `, on commit ${before.head.slice(0, 7)}` : ''
  return { text: `Check ${quoted(check.id)} recorded as ${args.result} for ${label} in ${ctx.name}${on}. State: ${after.state}: ${checksSummary(after.checks)}.`, isError: false }
}

function showFor(caller) {
  const where = whereFor(caller, 'show')
  const record = readFor(where, 'show')
  if (!record) return { text: `No check is declared for ${where.label} in ${where.ctx.name}. Declare it with the ${DECLARE_TOOL} tool before the work.`, isError: false }
  return { text: renderCheck({ label: where.label, repo: where.ctx.name }, record, evaluate(record, { root: where.ctx.root, transcriptPath: caller.transcript_path })), isError: false }
}

const CARRY_OUT = { declare: declareFor, agree: agreeFor, verify: verifyFor, show: showFor }

/** Carry out one call of a check tool: `{ text, isError }`. */
export function callCheckTool(tool, args, meta) {
  // The ticket is taken first, so it is used up whatever becomes of the call.
  const ticket = takeTicket(harnessHome(), meta['claudecode/toolUseId'])
  try {
    const checked = checkArguments(CHECK_TOOLS, tool, args)
    // The id of the call goes with the caller: an agreement names the call a person approved, for the transcript to be read against.
    const id = meta['claudecode/toolUseId']
    return CARRY_OUT[tool]({ ...callerOf(tool, ticket), tool_use_id: typeof id === 'string' && id ? id : null }, checked)
  } catch (error) {
    if (error instanceof Refusal || error instanceof NoPlace) return { text: error.message, isError: true }
    throw error
  }
}
