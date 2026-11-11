/**
 * The mode each gate is in, for the repository a command runs in.
 *
 * Two files are read, and they do not have the same say.
 * `<harness home>/config.json` is the person's own: it may set a gate to any
 * mode, softer or stricter. `<repo root>/.claude/harness.json` travels with
 * the repository, and an agent working there can write it, so it may only
 * make a gate stricter than it otherwise is. A softer mode in it is ignored
 * and said, never applied.
 *
 *   { "gates": { "pr-create": "off", "push-default-branch": "ask" } }
 *
 * A setting that cannot be used changes nothing: the gate stays where it was,
 * and the reason is a sentence for the hook to pass on. The files are found
 * and checked as files by `lib/config.mjs`. That module merges the two with
 * the repository winning, which is the wrong way round for a gate, so each
 * file's own `gates` is read again here.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { configFiles, readConfig } from '../config.mjs'
import { harnessHome, logError, tildify } from '../home.mjs'
import { readLine } from '../rules/shell.mjs'
import { GATES, MODES, strictness } from './catalog.mjs'

/** Keys under `gates` that are not the name of a gate. */
const OTHER_KEYS = new Set(['production_commands'])
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const modes = MODES.map((mode) => `\`${mode}\``).join(', ')

/** The `gates` object of one settings file, or `{}` when the file has none. A file that cannot be used is reported by `readConfig`. */
function gatesIn(path, problems) {
  let value
  try {
    value = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return {}
  }
  if (!isPlainObject(value) || value.gates === undefined) return {}
  if (!isPlainObject(value.gates)) {
    problems.push(`\`gates\` in ${tildify(path)} is not an object, so it was ignored.`)
    return {}
  }
  return value.gates
}

/** The modes `file` sets, each checked: `[name, mode]` for those that can be used, a sentence in `problems` for the rest. */
function modesIn(gates, path, problems) {
  const usable = []
  for (const [name, value] of Object.entries(gates)) {
    if (OTHER_KEYS.has(name)) continue
    if (!Object.hasOwn(GATES, name)) problems.push(`${tildify(path)} sets \`gates.${name}\`, and there is no gate of that name, so it was ignored.`)
    else if (!MODES.includes(value)) problems.push(`\`gates.${name}\` is ${JSON.stringify(value)} in ${tildify(path)}, which is not one of ${modes}, so it was ignored.`)
    else usable.push([name, value])
  }
  return usable
}

/**
 * The production commands a repository's file lists, each as its words. An
 * entry is used when it is one command typed in full: no variable, no chain.
 */
function productionIn(gates, path, problems) {
  const list = gates.production_commands
  if (list === undefined) return []
  if (!Array.isArray(list)) {
    problems.push(`\`gates.production_commands\` in ${tildify(path)} is not a list of commands, so it was ignored.`)
    return []
  }
  const entries = []
  for (const text of list) {
    const steps = typeof text === 'string' ? readLine(text).filter((step) => step.type === 'command') : []
    const words = steps.length === 1 ? steps[0].words : []
    if (words.length && words.every((word) => word.exact && word.text)) entries.push({ text: text.trim(), words: words.map((word) => word.text) })
  }
  const unusable = list.length - entries.length
  if (unusable) problems.push(`${unusable} ${unusable === 1 ? 'entry' : 'entries'} of \`gates.production_commands\` in ${tildify(path)} ${unusable === 1 ? 'is' : 'are'} not a command typed in full, so ${unusable === 1 ? 'it was' : 'they were'} ignored.`)
  return entries
}

/**
 * The gate settings for the repository `dir` is in.
 *
 * Returns `{ modes, production, problems, files }`: `modes` the mode of every
 * gate by name, `production` the commands the repository lists as production
 * (`{ text, words }` each), `problems` one sentence per setting that was
 * ignored, `files` the two paths.
 *
 * Never throws. When the files cannot be found or read at all, every gate is
 * at the mode it ships with, which no failure can make softer.
 */
export function gateSettings(dir) {
  const modes = Object.fromEntries(Object.entries(GATES).map(([name, gate]) => [name, gate.mode]))
  const personPath = join(harnessHome(), 'config.json')
  let read
  try {
    read = readConfig(dir)
  } catch (error) {
    logError('gates', error, { reading: 'settings', dir })
    return { modes, production: [], problems: [`The harness settings could not be read (${error.message}), so every gate is as it ships.`], files: { person: personPath, repo: null } }
  }
  const { files } = read
  const problems = [...read.problems]

  const person = gatesIn(files.person, problems)
  for (const [name, mode] of modesIn(person, files.person, problems)) modes[name] = mode
  if (person.production_commands !== undefined) problems.push(`\`gates.production_commands\` in ${tildify(files.person)} is not used: production commands are listed per repository, in \`.claude/harness.json\`.`)

  const repo = files.repo ? gatesIn(files.repo, problems) : {}
  for (const [name, mode] of modesIn(repo, files.repo, problems)) {
    if (strictness(mode) > strictness(modes[name])) modes[name] = mode
    else if (strictness(mode) < strictness(modes[name])) problems.push(`\`gates.${name}\` is \`${mode}\` in ${tildify(files.repo)}, which is softer than \`${modes[name]}\`. A repository's file can make a gate stricter, never softer, so it was ignored. Only ${tildify(files.person)} can soften a gate.`)
  }
  return { modes, production: files.repo ? productionIn(repo, files.repo, problems) : [], problems, files }
}

/**
 * The production commands the repository `dir` is in lists, and nothing
 * else. This is read for every command of every line, so it says nothing and
 * logs nothing about a file it cannot use: that is told by `gateSettings`,
 * when a gate speaks. Never throws; when git cannot say where the repository
 * is, the fault is logged and the list is empty.
 */
function productionCommands(dir) {
  try {
    const { repo } = configFiles(dir)
    return repo ? productionIn(gatesIn(repo, []), repo, []) : []
  } catch (error) {
    logError('gates', error, { reading: 'production commands', dir })
    return []
  }
}

/** The settings of every repository one line touches, read once each. */
export class Settings {
  #read = new Map()
  #production = new Map()

  productionFor(dir) {
    if (!this.#production.has(dir)) this.#production.set(dir, productionCommands(dir))
    return this.#production.get(dir)
  }

  for(dir) {
    if (!this.#read.has(dir)) this.#read.set(dir, gateSettings(dir))
    return this.#read.get(dir)
  }

  modeOf(gate, dir) {
    return this.for(dir).modes[gate]
  }
}
