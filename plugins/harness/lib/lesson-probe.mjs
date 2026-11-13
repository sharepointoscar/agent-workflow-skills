/**
 * Whether a lesson's artifact exists, and whether it stops the lesson's
 * reproduction.
 *
 * The reproduction is run against the real enforcer, as it would meet it: a
 * mechanical rule's own check, with the mode the settings give it; the check
 * of the task, as a person agreed it; the task graph's own table of what a
 * label requires, and its own check of the tasks of a graph. Nothing here
 * decides anything of its own. An entry in a rules file refuses nothing, so
 * its reproduction is never run.
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { UnreadableCheck, checkPath, readCheck } from './check.mjs'
import { agreementOf, evaluate, transcriptsOf } from './check-state.mjs'
import { claimOf } from './check-stop.mjs'
import { CHECKS, LABELS, LABEL_NAMES, requiredBy } from './graph-labels.mjs'
import { NEVER_SHARED, RefusedGraph, checkNodes } from './graph.mjs'
import { harnessHome, tildify } from './home.mjs'
import { ACCEPTED, RefusedLesson, SPLIT_RULE, listed, quoted, ticked } from './lesson.mjs'
import { RULES_PATH } from './receipt.mjs'
import { RULES } from './rules/catalog.mjs'
import { invocations } from './rules/command.mjs'
import { STOP_CHECKS } from './rules/stop.mjs'
import { TOOL_CHECKS } from './rules/tool.mjs'
import { judge } from './rules/verdict.mjs'
import { NoPlace, placeOf } from './state-place.mjs'
import { oneLine, taskLabel } from './state.mjs'
import { readTranscript, subagentsDir } from './transcript.mjs'

/** What each mechanical rule is checked against, so what reproduces it. */
const RUN_AGAINST = { 'git-add-all': 'command', 'commit-on-default-branch': 'command', 'pr-squash-or-rebase': 'command', 'bare-issue-number': 'message' }
/** The mechanical rules no reproduction can be run against, and why. */
const NOT_REPRODUCED = { 'uncommitted-files': 'is checked against the files of a checkout, so no command or message reproduces it' }
const RUN_SAID = { command: 'a command', message: 'the last message of a turn' }

/** The one rule of the task graph that splits the work (`lib/lesson.mjs`). */
export { SPLIT_RULE }

const AGENT_ID = /^[A-Za-z0-9_-]{1,128}$/

const rulesSaid = () => {
  const by = (kind) => Object.keys(RUN_AGAINST).filter((rule) => RUN_AGAINST[rule] === kind).map(ticked)
  return `The rules a reproduction can be run against are ${listed(by('command'))}, with a \`command\`, and ${listed(by('message'))}, with a \`message\`.`
}

/** The mechanical rule `artifact` names, when there is one a reproduction can be run against. */
function ruleOf(artifact, reproduction) {
  const { rule } = artifact
  if (!Object.hasOwn(RULES, rule)) throw new RefusedLesson(`${quoted(rule)} is not a mechanical rule of the harness. Its rules are ${listed(Object.keys(RULES).map(ticked))}.`)
  if (Object.hasOwn(NOT_REPRODUCED, rule)) throw new RefusedLesson(`${ticked(rule)} ${NOT_REPRODUCED[rule]}, and a lesson is accepted only when its constraint stops its reproduction. ${rulesSaid()}`)
  if (!Object.hasOwn(RUN_AGAINST, rule)) throw new RefusedLesson(`The harness has no way yet to reproduce what the rule ${ticked(rule)} stops. ${rulesSaid()}`)
  const kind = RUN_AGAINST[rule]
  if (reproduction[kind] === undefined) throw new RefusedLesson(`The rule ${ticked(rule)} is checked against ${RUN_SAID[kind]}, so its reproduction is a \`${kind}\`.`)
  return { kind: 'rule', rule }
}

/** The acceptance check `artifact` names, of the task of the calling agent: it is declared, and has that check. */
function checkOf(artifact, caller) {
  const { ctx, task } = placeOf({ cwd: caller.cwd, transcriptPath: caller.transcript_path, agentId: caller.agent_id }, 'nothing was recorded')
  const label = taskLabel({ task: task.key, issue: task.issue, branch: task.branch })
  let record
  try {
    record = readCheck(checkPath(harnessHome(), ctx.name, task.key))
  } catch (error) {
    if (!(error instanceof UnreadableCheck)) throw error
    throw new RefusedLesson(`The check file of ${label} in ${ctx.name} could not be read: ${error.message}. Tell the person.`)
  }
  if (!record) throw new RefusedLesson(`No check is declared for ${label} in ${ctx.name}, so there is no acceptance check ${quoted(artifact.check)} to point at. Declare the check of the task first, with the check server's declare tool.`)
  if (!record.contract.checks.some((check) => check.id === artifact.check)) throw new RefusedLesson(`The check of ${label} in ${ctx.name} has no acceptance check ${quoted(artifact.check)}. Its checks are ${record.contract.checks.map((check) => quoted(check.id)).join(', ')}.`)
  return { kind: 'check', check: artifact.check, repo: ctx.name, task: task.key, label }
}

/** The rule of the task graph `artifact` names: a gate the table of labels has, or the rule that splits the work. */
function graphOf(artifact, reproduction) {
  const labels = listed(LABEL_NAMES.map(ticked))
  if (artifact.rule !== undefined) {
    if (artifact.rule !== SPLIT_RULE) throw new RefusedLesson(`The rule of the task graph that splits the work is ${ticked(SPLIT_RULE)}: ${NEVER_SHARED}. ${quoted(artifact.rule)} is not one.`)
    try {
      checkNodes(reproduction.nodes)
    } catch (error) {
      if (!(error instanceof RefusedGraph)) throw error
      if (!error.message.includes(NEVER_SHARED)) throw new RefusedLesson(`The task graph refuses the tasks of the reproduction for another reason, so they do not show two tasks owning one file: ${error.message}`)
    }
    return { kind: 'graph', rule: SPLIT_RULE }
  }
  if (!Object.hasOwn(LABELS, artifact.label)) throw new RefusedLesson(`\`artifact.label\` is one of the labels of the task graph, ${labels}, and ${quoted(artifact.label)} is none of them.`)
  if (!Object.hasOwn(CHECKS, artifact.check)) throw new RefusedLesson(`\`artifact.check\` is one of the checks a label can require, ${listed(Object.keys(CHECKS).map(ticked))}, and ${quoted(artifact.check)} is none of them.`)
  const required = requiredBy(artifact.label)
  if (!required.includes(artifact.check)) throw new RefusedLesson(`The task graph has no such gate: a change labelled ${ticked(artifact.label)} needs ${listed(required.map(ticked))}, not ${ticked(artifact.check)}. What a label requires is a table written in the plugin (lib/graph-labels.mjs).`)
  if (!Object.hasOwn(LABELS, reproduction.label)) throw new RefusedLesson(`\`reproduction.label\` is one of the labels of the task graph, ${labels}, and ${quoted(reproduction.label)} is none of them.`)
  return { kind: 'graph', label: artifact.label, check: artifact.check }
}

/** `file` as a path: `~` is the home folder, and a relative path starts where the agent works. */
function pathOf(file, cwd) {
  if (file === '~' || file.startsWith('~/')) return join(homedir(), file.slice(1))
  if (isAbsolute(file)) return file
  if (typeof cwd !== 'string' || !cwd) throw new RefusedLesson(`\`artifact.file\` is a path from the root or from ~, as ${quoted(file)} cannot be read from where this agent works.`)
  return resolve(cwd, file)
}

/** The instruction files the transcripts of the calling agent show were loaded, each as `~/…` where it is under the home folder. */
function loadedBy(caller) {
  const loaded = new Set()
  const paths = []
  if (typeof caller.transcript_path === 'string' && caller.transcript_path) {
    paths.push(caller.transcript_path)
    if (caller.agent_id && AGENT_ID.test(caller.agent_id)) paths.push(join(subagentsDir(caller.transcript_path), `agent-${caller.agent_id}.jsonl`))
  }
  for (const path of paths) {
    readTranscript(path, (entry) => {
      if (entry.type !== 'attachment' || entry.attachment?.type !== 'instructions') return
      for (const file of [].concat(entry.attachment.files ?? [])) if (typeof file?.path === 'string') loaded.add(tildify(file.path))
    })
  }
  return loaded
}

/** Whether the file at `path` holds `entry` word for word: `null` when there is no such file. */
function holds(path, entry) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
  return text.includes(entry) || oneLine(text).includes(entry)
}

/**
 * The entry in a rules file `artifact` names, where a mechanical check can
 * see it: the global rules file, whose version every receipt records, or an
 * instruction file the agent's own transcript shows was loaded, whose hash
 * the receipt records too. The file holds the entry word for word.
 */
function memoryOf(artifact, caller) {
  const path = pathOf(artifact.file, caller.cwd)
  const file = tildify(path)
  const global = file === RULES_PATH
  if (!global && !loadedBy(caller).has(file)) {
    throw new RefusedLesson(`${file} is not a file a mechanical check can see. The receipt of a task records the version of the global rules, ${RULES_PATH}, and the instruction files the agent's transcript shows were loaded, and no other file. Name one of those, or record the lesson with no artifact, as guidance only.`)
  }
  const held = holds(path, artifact.entry)
  if (held === null) throw new RefusedLesson(`${file} does not exist, so it holds no entry.`)
  if (!held) throw new RefusedLesson(`${file} does not hold the entry word for word, so it is not an artifact yet. Add the entry to the file first, or quote it as the file has it.`)
  return { kind: 'memory', file, entry: artifact.entry, scope: global ? 'global rules' : 'loaded instructions' }
}

/**
 * The lesson `shape` (`shapeOf()`) with its artifact found where it is: the
 * rule in the catalog of rules, the check of the calling agent's task, the
 * gate in the table of labels, the entry in its rules file. `caller` is who
 * made the call, as the hook told the server. Throws `RefusedLesson`, or
 * `NoPlace` when a check is named and nothing names the agent's task.
 */
export function resolveLesson(shape, caller) {
  const { artifact, reproduction } = shape
  if (!artifact) return shape
  const found = artifact.kind === 'rule' ? ruleOf(artifact, reproduction) : artifact.kind === 'check' ? checkOf(artifact, caller) : artifact.kind === 'graph' ? graphOf(artifact, reproduction) : memoryOf(artifact, caller)
  return { ...shape, artifact: found }
}

/** How a lesson is accepted: enforced, when its artifact can stop its reproduction; a rules change; or guidance only. */
export function acceptanceOf(lesson) {
  if (!lesson.artifact) return ACCEPTED.guidance
  if (lesson.artifact.kind === 'memory') return lesson.artifact.scope === 'global rules' ? ACCEPTED.rulesChange : ACCEPTED.guidance
  return ACCEPTED.enforced
}

/** The findings of a mechanical rule against the reproduction, and what a refusal of it does. */
function ruleFindings({ rule }, reproduction, cwd) {
  if (RUN_AGAINST[rule] === 'command') {
    const calls = invocations(reproduction.command, cwd)
    return { findings: TOOL_CHECKS.flatMap((check) => check(calls)).filter((finding) => finding.rule === rule), refuses: 'refuses it', runs: 'so the command runs' }
  }
  const input = { hook_event_name: 'Stop', last_assistant_message: reproduction.message, cwd: null }
  return { findings: STOP_CHECKS.flatMap((check) => check(input)).filter((finding) => finding.rule === rule), refuses: 'sends it back', runs: 'so the turn ends' }
}

function ruleProbe(lesson, { cwd, root }) {
  const { rule } = lesson.artifact
  if (!Object.hasOwn(RUN_AGAINST, rule)) return { stopped: false, why: `the harness has no way to reproduce what the rule ${ticked(rule)} stops` }
  const where = typeof cwd === 'string' && cwd ? cwd : process.cwd()
  const { findings, refuses, runs } = ruleFindings(lesson.artifact, lesson.reproduction, where)
  if (!findings.length) return { stopped: false, why: `the rule ${ticked(rule)} finds nothing wrong with ${lesson.reproduction.command !== undefined ? `the command ${ticked(lesson.reproduction.command)}` : `a turn that ends with ${quoted(lesson.reproduction.message)}`}` }
  const verdict = judge(findings, where, root())
  if (verdict.blocked.length) return { stopped: true, why: `the rule ${ticked(rule)} ${refuses}` }
  if (verdict.warned.length) return { stopped: false, why: `the rule ${ticked(rule)} is set to warn, ${runs}` }
  if (verdict.unchecked.length) return { stopped: false, why: `the rule ${ticked(rule)} could not be checked: ${verdict.unchecked[0].found}` }
  return { stopped: false, why: `the rule ${ticked(rule)} is switched off, ${runs}` }
}

/** The checkout of the task the acceptance check `artifact` is of, when the agent that asks works in it; `null` otherwise. */
function checkoutOf(artifact, { cwd, transcriptPath, agentId }) {
  try {
    const { ctx, task } = placeOf({ cwd, transcriptPath, agentId }, 'nothing is checked')
    return ctx.name === artifact.repo && task.key === artifact.task ? ctx.root : null
  } catch (error) {
    if (error instanceof NoPlace) return null
    throw error
  }
}

function checkProbe(lesson, { cwd, transcriptPath, agentId }) {
  const { check, repo, task, label } = lesson.artifact
  const claim = claimOf(lesson.reproduction.message)
  if (!claim.verified) return { stopped: false, why: `the harness holds a turn to its acceptance checks only when it reports the task passed, verified or certified, and ${quoted(lesson.reproduction.message)} does not` }
  let record
  try {
    record = readCheck(checkPath(harnessHome(), repo, task))
  } catch (error) {
    if (!(error instanceof UnreadableCheck)) throw error
    return { stopped: false, why: `the check file of ${label} in ${repo} could not be read: ${error.message}` }
  }
  if (!record) return { stopped: false, why: `no check is declared for ${label} in ${repo}` }
  if (!record.contract.checks.some((each) => each.id === check)) return { stopped: false, why: `the check of ${label} in ${repo} no longer has the acceptance check ${quoted(check)}` }
  const agreement = agreementOf(record, transcriptsOf(record, transcriptPath))
  if (!agreement.counts) return { stopped: false, why: `the check of ${label} in ${repo} is not agreed by a person${agreement.why ? ` (${agreement.why})` : ''}, so an agent can still change it, and a proposal holds no pass` }
  // Only the lesson's own check counts: one that already has a pass that counts sends back no turn, whatever another check does (#15).
  const own = evaluate(record, { root: checkoutOf(lesson.artifact, { cwd, transcriptPath, agentId }), transcriptPath }).checks.find((each) => each.id === check)
  if (own.result === 'pass') return { stopped: false, why: `the acceptance check ${quoted(check)} of ${label} in ${repo} has a pass that counts, so it no longer sends back a turn that reports the task passed` }
  return { stopped: true, why: `a turn that reports ${label} passed is sent back until an agent that built none of the work records a pass for ${quoted(check)}` }
}

function graphProbe(lesson) {
  const { artifact, reproduction } = lesson
  if (artifact.rule !== undefined) {
    try {
      checkNodes(reproduction.nodes)
    } catch (error) {
      if (!(error instanceof RefusedGraph)) throw error
      if (error.message.includes(NEVER_SHARED)) return { stopped: true, why: 'the task graph refuses them, as two of them can own the same file' }
      return { stopped: false, why: `the task graph refuses them for another reason: ${error.message}` }
    }
    return { stopped: false, why: 'the task graph takes these tasks: no two of them can own the same file' }
  }
  const required = requiredBy(reproduction.label)
  if (!required) return { stopped: false, why: `the task graph has no label ${ticked(reproduction.label)}` }
  // Only the lesson's own gate counts: a task with another label is held by the gate of that label, whatever it requires (#15).
  if (required.includes(artifact.check) && reproduction.label !== artifact.label) return { stopped: false, why: `a task labelled ${ticked(reproduction.label)} is held to ${ticked(artifact.check)} by the gate of its own label, not by the gate of ${ticked(artifact.label)} this lesson names` }
  if (required.includes(artifact.check)) return { stopped: true, why: `the task graph requires ${ticked(artifact.check)} of a change labelled ${ticked(reproduction.label)}` }
  return { stopped: false, why: `a task labelled ${ticked(reproduction.label)} needs only ${listed(required.map(ticked))}, so it passes without ${ticked(artifact.check)}` }
}

/**
 * Whether the artifact of the enforced `lesson` stops its reproduction now:
 * `{ stopped, why }`, `why` saying what stops it or what lets it through.
 * Only the lesson's own artifact counts: a reproduction another rule, check or
 * gate refuses is not stopped by it. `cwd` is where the reproduction is run,
 * `transcriptPath` the transcript of the agent that asks, `agentId` that
 * subagent's id, and `root()` the root-owned settings file as `readRootFile()`
 * reads it. Whether an acceptance check has a pass that counts is read from
 * the checkout of its task, when the agent that asks works in it; elsewhere
 * no pass counts, as the stop hook counts none where no checkout is found.
 */
export function probe(lesson, { cwd = null, transcriptPath = null, agentId = null, root }) {
  const kind = lesson.artifact?.kind
  if (kind === 'rule') return ruleProbe(lesson, { cwd, root })
  if (kind === 'check') return checkProbe(lesson, { cwd, transcriptPath, agentId })
  if (kind === 'graph') return graphProbe(lesson)
  return { stopped: false, why: kind === 'memory' ? 'an entry in a rules file refuses nothing' : 'there is no artifact to stop it' }
}

/** Whether the rules file of the memory `artifact` still holds its entry: `true`, `false`, or `null` when there is no such file. */
export function memoryHoldsNow(artifact) {
  try {
    return holds(pathOf(artifact.file, null), artifact.entry)
  } catch {
    return null
  }
}
