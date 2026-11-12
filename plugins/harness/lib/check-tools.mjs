/**
 * The tools of the check server: what an agent calls to declare the check of
 * its task and to read it.
 *
 * Which task a call is for, and which agent made it, is never an argument:
 * the ticket the check hook left for the call says so, from what Claude Code
 * told the hook (`state-tickets.mjs`). An argument could be got wrong, or
 * made up.
 */

import { CHECKS_MAX, CHECK_TEXT_MAX, COMMAND_MAX, DECLARED_IS_DATA, FILES_MAX, RefusedContract, SHOW_TOOL, TOOL_PREFIX, UnreadableCheck, AGREE_TOOL, DECLARE_TOOL, agreeCheck, checkContract, contractDigest, checkPath, contractLines, declareCheck, readCheck } from './check.mjs'
import { harnessHome } from './home.mjs'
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
  if (record.agreed) return { text: `The check of ${label} in ${ctx.name} was replaced, and the new one is agreed by a person at the approval prompt. The one it replaces is kept in the file.`, isError: false }
  return { text: `Check declared for ${label} in ${ctx.name}. It is proposed, not agreed: "done" is refused until a person agrees to it. ${HOW_TO_AGREE}.`, isError: false }
}

/** Record that a person agreed, when the hook held this call at their prompt and they approved the contract that is still there. */
function agreeFor(caller) {
  const where = whereFor(caller, 'agree')
  const { ctx, label, file } = where
  const record = readFor(where, 'agree')
  if (!record) throw new Refusal(`No check is declared for ${label} in ${ctx.name}, so there is nothing to agree to. Declare it with the ${DECLARE_TOOL} tool first.`)
  if (record.agreed) return { text: `The check of ${label} in ${ctx.name} was already agreed (${record.agreed.by}, ${record.agreed.at}): nothing changed.`, isError: false }
  if (caller.held !== 'agree' || typeof caller.digest !== 'string') throw new Refusal(`Only a person agrees to a check, at the approval prompt this call is held at, and this call was not held there. Nothing was agreed. Call the ${AGREE_TOOL} tool again.`)
  const { outcome } = agreeCheck(file, caller.digest, caller)
  if (outcome === 'changed') throw new Refusal(`The check of ${label} in ${ctx.name} changed since the person was shown it, so their approval was for another check. Nothing was agreed. Call the ${AGREE_TOOL} tool again, and they are shown the check as it is now.`)
  if (outcome !== 'agreed') throw new Refusal(`The check of ${label} in ${ctx.name} changed while it was being agreed. Nothing was agreed. Call the ${AGREE_TOOL} tool again.`)
  return { text: `Check agreed for ${label} in ${ctx.name}, by a person at the approval prompt. An agent can no longer change it.`, isError: false }
}

function showFor(caller) {
  const where = whereFor(caller, 'show')
  const record = readFor(where, 'show')
  if (!record) return { text: `No check is declared for ${where.label} in ${where.ctx.name}. Declare it with the ${DECLARE_TOOL} tool before the work.`, isError: false }
  return { text: [`Check of ${where.label} in ${where.ctx.name}, state: ${record.agreed ? 'ready' : 'proposed'}`, DECLARED_IS_DATA, '', ...contractLines(record.contract)].join('\n'), isError: false }
}

const CARRY_OUT = { declare: declareFor, agree: agreeFor, show: showFor }

/** Carry out one call of a check tool: `{ text, isError }`. */
export function callCheckTool(tool, args, meta) {
  // The ticket is taken first, so it is used up whatever becomes of the call.
  const ticket = takeTicket(harnessHome(), meta['claudecode/toolUseId'])
  try {
    const checked = checkArguments(CHECK_TOOLS, tool, args)
    return CARRY_OUT[tool](callerOf(tool, ticket), checked)
  } catch (error) {
    if (error instanceof Refusal || error instanceof NoPlace) return { text: error.message, isError: true }
    throw error
  }
}

export { SHOW_TOOL }
