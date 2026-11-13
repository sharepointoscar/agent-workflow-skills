/**
 * Lessons: a failure recorded once, as a constraint on the layer that owns
 * it, so the same class of failure is stopped by the system next time.
 *
 * A lesson is a pointer, not a rule of its own. It names the failure, its
 * class, the layer that owns it and the artifact of that layer that stops
 * it: a mechanical rule, an acceptance check, a rule of the task graph, or
 * an entry in a rules file. The artifact is one the plugin already has. The
 * lessons store holds no rule and refuses nothing: whatever refuses is the
 * artifact, and its refusal names the lesson (`lib/rules/verdict.mjs`,
 * `lib/check-stop.mjs`, `lib/graph-tools.mjs`).
 *
 * A lesson is accepted only when its constraint stops its reproduction
 * (`lib/lesson-probe.mjs`). One with no artifact is guidance only, which only
 * a person accepts, at the approval prompt. One whose artifact is an entry in
 * the global rules awaits the baseline comparison a person records.
 *
 * The lessons are kept in one file, `<harness home>/lessons/lessons.json`,
 * which no agent may write (`lib/lesson-hook.mjs`); the lessons server
 * writes it, under a lock.
 */

import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { harnessHome, logError } from './home.mjs'
import { oneLine } from './state.mjs'
import { readJson, withLock, writeJsonAtomic } from './store.mjs'

export const LESSONS_SCHEMA = 'harness-lessons/1'

/** The tools reach the model as `mcp__plugin_harness_lessons__<tool>`. */
export const TOOL_PREFIX = 'mcp__plugin_harness_lessons__'
export const RECORD_TOOL = `${TOOL_PREFIX}record`
export const LIST_TOOL = `${TOOL_PREFIX}list`
export const BASELINE_TOOL = `${TOOL_PREFIX}baseline`

/** Every layer a lesson can name, the kind of artifact it owns, and that kind as a person reads it. */
export const LAYERS = {
  'harness: tools and permissions': { kind: 'rule', owns: 'mechanical rules' },
  'harness: memory': { kind: 'memory', owns: 'entries in a rules file' },
  'loop: required check': { kind: 'check', owns: 'acceptance checks' },
  'graph: split or gate rule': { kind: 'graph', owns: 'rules of the task graph' },
}
export const LAYER_NAMES = Object.keys(LAYERS)

/** Each kind of artifact as a person reads it. */
const KIND_SAID = { rule: 'a mechanical rule', memory: 'an entry in a rules file', check: 'an acceptance check', graph: 'a rule of the task graph' }
const KINDS = Object.keys(KIND_SAID)

/** What each kind of artifact names, besides its kind. */
const ARTIFACT_KEYS = { rule: ['rule'], check: ['check'], graph: ['label', 'check', 'rule'], memory: ['file', 'entry'] }
const REPRODUCTION_KEYS = ['command', 'message', 'label', 'nodes']

/** How a lesson was accepted. Whether its reproduction is stopped is worked out each time it is listed, never stored. */
export const ACCEPTED = { enforced: 'enforced', guidance: 'guidance only', rulesChange: 'rules change' }
/** What a person records the baseline comparison showed. */
export const BASELINE_RESULTS = ['gain', 'no-gain']

/** A lesson is a constraint, not a transcript: each text is one line, and short. */
export const FAILURE_MAX = 300
export const CLASS_MAX = 120
export const MESSAGE_MAX = 1000
export const COMMAND_MAX = 500
export const ENTRY_MAX = 500
export const FILE_MAX = 1024
export const NAME_MAX = 60
export const NOTE_MAX = 300
const NODES_MAX_CHARS = 8000

/** The one rule of the task graph that splits the work. */
export const SPLIT_RULE = 'never-shared'

/** A lesson the harness refuses to take, with what to send instead. The tools add what was not done. */
export class RefusedLesson extends Error {}

/** The lessons file could not be read. */
export class UnreadableLessons extends Error {}

export const quoted = (text) => JSON.stringify(String(text ?? ''))
export const ticked = (text) => `\`${String(text ?? '').replace(/`/g, "'")}\``
export const listed = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const typeOf = (value) => (value === undefined ? 'missing' : value === null ? 'null' : Array.isArray(value) ? 'a list' : typeof value === 'object' ? 'an object' : typeof value === 'string' ? 'text' : `a ${typeof value}`)
const named = (words) => (words.length > 80 ? `${words.slice(0, 79)}…` : words)

/** One line of text of at most `max` characters, or a refusal that names the argument. */
export function lineOf(name, value, max, what) {
  if (typeof value !== 'string') throw new RefusedLesson(`\`${name}\` is text, ${what}, and this is ${typeOf(value)}.`)
  const text = oneLine(value)
  if (!text) throw new RefusedLesson(`\`${name}\` is empty. It is ${what}.`)
  if (text.length > max) throw new RefusedLesson(`\`${name}\` is ${text.length} characters, and at most ${max} are kept. It is ${what}: a lesson is a constraint, not a transcript.`)
  return text
}

/** The object `value` holds under `name`, with none of the keys it does not take. */
function objectOf(name, value, takes) {
  if (!isRecord(value)) throw new RefusedLesson(`\`${name}\` is an object, and this is ${typeOf(value)}.`)
  const unknown = Object.keys(value).find((key) => !takes.includes(key))
  if (unknown !== undefined) throw new RefusedLesson(`\`${name}\` takes no \`${named(oneLine(unknown))}\`. It takes ${listed(takes.map(ticked))}.`)
  return value
}

const LAYERS_SAID = `The layers are ${listed(LAYER_NAMES.map(quoted))}, and each owns one kind of artifact: ${LAYER_NAMES.map((name) => `${quoted(name)} ${LAYERS[name].owns}`).join(', ')}.`

/** The layer `value` names, or a refusal that lists the layers there are. */
function layerOf(value) {
  if (typeof value !== 'string') throw new RefusedLesson(`\`layer\` is text, the layer that owns the failure, and this is ${typeOf(value)}. ${LAYERS_SAID}`)
  const layer = oneLine(value)
  if (!Object.hasOwn(LAYERS, layer)) throw new RefusedLesson(`${quoted(named(layer))} is not a layer of the harness. ${LAYERS_SAID}`)
  return layer
}

/** The artifact a lesson names, as its kind takes it, and one its layer owns. `null` for none. */
function artifactOf(value, layer) {
  if (value === undefined || value === null) return null
  const kinds = listed(KINDS.map(quoted))
  if (!isRecord(value)) throw new RefusedLesson(`\`artifact\` is an object that names the artifact that stops the failure, and this is ${typeOf(value)}. Leave it out for a lesson with none, which is guidance only.`)
  if (!KINDS.includes(value.kind)) throw new RefusedLesson(`\`artifact.kind\` is ${kinds}.`)
  const { kind } = value
  objectOf('artifact', value, ['kind', ...ARTIFACT_KEYS[kind]])
  if (LAYERS[layer].kind !== kind) {
    const owner = LAYER_NAMES.find((name) => LAYERS[name].kind === kind)
    throw new RefusedLesson(`The layer ${quoted(layer)} owns ${LAYERS[layer].owns} (\`kind: "${LAYERS[layer].kind}"\`), and this artifact is ${KIND_SAID[kind]} (\`kind: "${kind}"\`), which the layer ${quoted(owner)} owns.`)
  }
  if (kind === 'rule') return { kind, rule: lineOf('artifact.rule', value.rule, NAME_MAX, 'the name of a mechanical rule of the harness') }
  if (kind === 'check') return { kind, check: lineOf('artifact.check', value.check, NAME_MAX, 'the id of an acceptance check of this task, as its check declares it') }
  if (kind === 'memory') {
    return {
      kind,
      file: lineOf('artifact.file', value.file, FILE_MAX, 'the rules file that holds the entry, such as ~/.claude/CLAUDE.md'),
      entry: lineOf('artifact.entry', value.entry, ENTRY_MAX, 'the entry in that file, word for word, on one line'),
    }
  }
  if (Object.hasOwn(value, 'rule')) {
    if (Object.hasOwn(value, 'label') || Object.hasOwn(value, 'check')) throw new RefusedLesson('A rule of the task graph is a gate, named by `label` and `check`, or the rule that splits the work, named by `rule`, and not both.')
    return { kind, rule: lineOf('artifact.rule', value.rule, NAME_MAX, 'the rule of the task graph that splits the work, `never-shared`') }
  }
  return {
    kind,
    label: lineOf('artifact.label', value.label, NAME_MAX, 'the label of a change whose gate this is'),
    check: lineOf('artifact.check', value.check, NAME_MAX, 'the check the gate requires before a task with that label passes'),
  }
}

/** The reproduction a lesson carries: one command, one message, one label or one set of tasks. */
function reproductionOf(value) {
  const one = 'one of `command`, `message`, `label` or `nodes`'
  if (!isRecord(value)) throw new RefusedLesson(`\`reproduction\` is an object that holds what made the failure happen: ${one}. It is ${typeOf(value)}.`)
  objectOf('reproduction', value, REPRODUCTION_KEYS)
  const given = REPRODUCTION_KEYS.filter((key) => Object.hasOwn(value, key))
  if (given.length !== 1) throw new RefusedLesson(`\`reproduction\` holds ${one}, and this holds ${given.length ? listed(given.map(ticked)) : 'none'}.`)
  const [key] = given
  if (key === 'command') return { command: lineOf('reproduction.command', value.command, COMMAND_MAX, 'the shell command that made the failure happen, as it was typed') }
  if (key === 'message') return { message: lineOf('reproduction.message', value.message, MESSAGE_MAX, 'the last message of the turn that made the failure happen') }
  if (key === 'label') return { label: lineOf('reproduction.label', value.label, NAME_MAX, 'the label the task that made the failure happen was given') }
  if (!Array.isArray(value.nodes)) throw new RefusedLesson(`\`reproduction.nodes\` is the list of the tasks that made the failure happen, as the task graph's declare tool takes them, and this is ${typeOf(value.nodes)}.`)
  const size = JSON.stringify(value.nodes).length
  if (size > NODES_MAX_CHARS) throw new RefusedLesson(`\`reproduction.nodes\` is ${size} characters as JSON, and at most ${NODES_MAX_CHARS} are kept: a lesson is a constraint, not a transcript.`)
  return { nodes: value.nodes }
}

/** Which reproductions an artifact of each kind is run against; the rules of a mechanical rule are its own (`lib/lesson-probe.mjs`). */
function fits(artifact, reproduction) {
  const [key] = Object.keys(reproduction)
  if (!artifact || artifact.kind === 'memory') return ['command', 'message'].includes(key) ? null : 'a lesson whose artifact stops nothing carries the `command` or the `message` that made the failure happen'
  if (artifact.kind === 'check') return key === 'message' ? null : 'an acceptance check holds the turn that reports its task passed, so the reproduction is that turn\'s last `message`'
  if (artifact.kind === 'graph' && artifact.rule !== undefined) return key === 'nodes' ? null : 'the rule that splits the work is run against the tasks of a graph, so the reproduction is their `nodes`'
  if (artifact.kind === 'graph') return key === 'label' ? null : 'a gate of the task graph is run against the label a task was given, so the reproduction is its `label`'
  return ['command', 'message'].includes(key) ? null : 'a mechanical rule is run against a `command` or a `message`'
}

/**
 * The lesson in the arguments of a `record` call, checked for its shape:
 * every text one short line, a layer of the harness, an artifact its layer
 * owns, and a reproduction that artifact can be run against. Whether the
 * artifact exists is `lib/lesson-probe.mjs`'s to say. Throws `RefusedLesson`.
 */
export function shapeOf(args) {
  if (!isRecord(args)) throw new RefusedLesson(`A lesson is named arguments, and this is ${typeOf(args)}.`)
  const failure = lineOf('failure', args.failure, FAILURE_MAX, 'what went wrong, in one line')
  const lessonClass = lineOf('class', args.class, CLASS_MAX, 'the class of failure it is one of, in a few words')
  const layer = layerOf(args.layer)
  const artifact = artifactOf(args.artifact, layer)
  if (!Object.hasOwn(args, 'reproduction')) throw new RefusedLesson('`reproduction` is missing: a lesson is accepted only when its constraint stops its reproduction, so every lesson carries one.')
  const reproduction = reproductionOf(args.reproduction)
  const misfit = fits(artifact, reproduction)
  if (misfit) throw new RefusedLesson(`The reproduction does not fit the artifact: ${misfit}.`)
  return { failure, class: lessonClass, layer, artifact, reproduction }
}

/** What a lesson is, as one digest: two calls that record the same lesson record it once. */
export const digestOf = (lesson) => createHash('sha256').update(JSON.stringify([lesson.failure, lesson.class, lesson.layer, lesson.artifact, lesson.reproduction])).digest('hex')

/** The folder the lessons are kept in, and their one file. */
export const lessonsDir = (home) => join(home, 'lessons')
export const lessonsPath = (home) => join(lessonsDir(home), 'lessons.json')

const isStamp = (value) => isRecord(value) && typeof value.at === 'string'
const isLesson = (value) =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  /^lesson-[1-9][0-9]*$/.test(value.id) &&
  typeof value.digest === 'string' &&
  typeof value.failure === 'string' &&
  typeof value.class === 'string' &&
  Object.hasOwn(LAYERS, value.layer) &&
  (value.artifact === null || (isRecord(value.artifact) && KINDS.includes(value.artifact.kind))) &&
  isRecord(value.reproduction) &&
  Object.values(ACCEPTED).includes(value.accepted_as) &&
  isStamp(value.recorded)

/** The lessons in `file`, oldest first: none when there is no file. Throws `UnreadableLessons`. */
export function readLessons(file) {
  let value
  try {
    value = readJson(file)
  } catch (error) {
    throw new UnreadableLessons(error instanceof SyntaxError ? 'it is not JSON' : `it could not be opened (${error.code ?? 'no reason given'})`)
  }
  if (value === null) return []
  if (!isRecord(value) || value.schema !== LESSONS_SCHEMA || !Array.isArray(value.lessons) || !value.lessons.every(isLesson)) throw new UnreadableLessons(`it is not a lessons file this version of the harness wrote (${LESSONS_SCHEMA})`)
  return value.lessons
}

const write = (file, lessons) => writeJsonAtomic(file, { schema: LESSONS_SCHEMA, lessons })
const numberOf = (id) => Number(id.slice('lesson-'.length))

/**
 * Add `lesson` to `file`, accepted as `acceptedAs`, with the stamp of the
 * call that recorded it. A lesson recorded already is not added again.
 * Returns `{ outcome: 'added' | 'same', id }`.
 */
export function addLesson(file, lesson, acceptedAs, recorded) {
  return withLock(file, () => {
    const lessons = readLessons(file)
    const digest = digestOf(lesson)
    const same = lessons.find((each) => each.digest === digest)
    if (same) return { outcome: 'same', id: same.id }
    const id = `lesson-${Math.max(0, ...lessons.map((each) => numberOf(each.id))) + 1}`
    write(file, [...lessons, { id, digest, ...lesson, accepted_as: acceptedAs, recorded, baseline: null }])
    return { outcome: 'added', id }
  })
}

/**
 * Record the result of the baseline comparison of the lesson `id`, when
 * `open(lesson)` says it still awaits one. Returns `{ outcome: 'recorded' |
 * 'closed' | 'gone' }`.
 */
export function recordBaseline(file, id, baseline, open) {
  return withLock(file, () => {
    const lessons = readLessons(file)
    const at = lessons.findIndex((each) => each.id === id)
    if (at === -1) return { outcome: 'gone' }
    if (!open(lessons[at])) return { outcome: 'closed' }
    write(file, lessons.map((each, index) => (index === at ? { ...each, baseline } : each)))
    return { outcome: 'recorded' }
  })
}

/**
 * The lessons, for a refusal that names them: none when there are none or
 * the file cannot be read. A lessons file that cannot be read never stops a
 * refusal; the reason goes to the error log.
 */
export function lessonsForNaming(home = harnessHome()) {
  try {
    return readLessons(lessonsPath(home))
  } catch (error) {
    logError('lessons', error, { note: 'a refusal was made without naming its lessons' })
    return []
  }
}

/** The lines a refusal by the mechanical rule `rule` adds for the lessons that point at it. */
export function ruleLessonLines(lessons, rule) {
  return lessons.filter((lesson) => lesson.artifact?.kind === 'rule' && lesson.artifact.rule === rule).map((lesson) => `Lesson ${ticked(lesson.id)} (${lesson.class}): ${quoted(lesson.failure)}`)
}

/** What a refusal over the acceptance check `id` of the task `taskKey` in `repo` says of the lessons that point at it, or `''`. */
export function checkLessonsSaid(lessons, repo, taskKey, id) {
  return lessons
    .filter((lesson) => lesson.artifact?.kind === 'check' && lesson.artifact.repo === repo && lesson.artifact.task === taskKey && lesson.artifact.check === id)
    .map((lesson) => `lesson ${ticked(lesson.id)} requires it: ${quoted(lesson.failure)}`)
    .join('; ')
}

/**
 * What a refusal by the task graph says of the lessons that point at what
 * refused, or `''`: `{ label, check }` names the gate of a label, `{ rule }`
 * the rule that splits the work. Only the lesson's own gate or rule is named.
 */
export function graphLessonsSaid(lessons, { label, check, rule }) {
  const own = (artifact) => (rule !== undefined ? artifact.rule === rule : artifact.rule === undefined && artifact.label === label && artifact.check === check)
  return lessons
    .filter((lesson) => lesson.artifact?.kind === 'graph' && own(lesson.artifact))
    .map((lesson) => `lesson ${ticked(lesson.id)} requires it: ${quoted(lesson.failure)}`)
    .join('; ')
}

/** The artifact of a lesson, as a person reads it. */
export function artifactSaid(artifact) {
  if (!artifact) return 'none'
  if (artifact.kind === 'rule') return `the mechanical rule ${ticked(artifact.rule)}`
  if (artifact.kind === 'check') return `the acceptance check ${ticked(artifact.check)} of ${artifact.label} in ${artifact.repo}`
  if (artifact.kind === 'graph' && artifact.rule !== undefined) return 'the rule of the task graph that two tasks never own the same file'
  if (artifact.kind === 'graph') return `the task-graph gate rule that a change labelled ${ticked(artifact.label)} needs ${ticked(artifact.check)} before its task passes`
  return `the entry ${quoted(artifact.entry)} in ${artifact.file}`
}

/** The reproduction of a lesson, as a person reads it. */
export function reproductionSaid({ artifact, reproduction }) {
  if (reproduction.command !== undefined) return `the command ${ticked(reproduction.command)}`
  if (reproduction.message !== undefined) return `a turn that ends with ${quoted(reproduction.message)}`
  if (reproduction.label !== undefined) return artifact?.kind === 'graph' && artifact.check ? `a task labelled ${ticked(reproduction.label)} passing without ${ticked(artifact.check)}` : `a task labelled ${ticked(reproduction.label)}`
  const issues = reproduction.nodes.map((node) => (Number.isInteger(node?.issue) ? `#${node.issue}` : 'a task')).slice(0, 10)
  return `${reproduction.nodes.length} ${reproduction.nodes.length === 1 ? 'task' : 'tasks'} declared in one graph (${listed(issues)})`
}

/** The lesson as its lines, for a person to read at the approval prompt. */
export function lessonLines(lesson) {
  return [
    `Failure: ${quoted(lesson.failure)}`,
    `Class: ${quoted(lesson.class)}`,
    `Layer: ${lesson.layer}`,
    `Artifact: ${artifactSaid(lesson.artifact)}`,
    `Reproduction: ${reproductionSaid(lesson)}`,
  ]
}
