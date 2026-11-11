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
import { readConfig } from '../config.mjs'
import { harnessHome, logError, tildify } from '../home.mjs'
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
 * The gate settings for the repository `dir` is in.
 *
 * Returns `{ modes, repo, problems, files }`: `modes` the mode of every gate
 * by name, `repo` the `gates` object of the repository's own file, `problems`
 * one sentence per setting that was ignored, `files` the two paths.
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
    return { modes, repo: {}, problems: [`The harness settings could not be read (${error.message}), so every gate is as it ships.`], files: { person: personPath, repo: null } }
  }
  const { files } = read
  const problems = [...read.problems]

  for (const [name, mode] of modesIn(gatesIn(files.person, problems), files.person, problems)) modes[name] = mode

  const repo = files.repo ? gatesIn(files.repo, problems) : {}
  for (const [name, mode] of modesIn(repo, files.repo, problems)) {
    if (strictness(mode) > strictness(modes[name])) modes[name] = mode
    else if (strictness(mode) < strictness(modes[name])) problems.push(`\`gates.${name}\` is \`${mode}\` in ${tildify(files.repo)}, which is softer than \`${modes[name]}\`. A repository's file can make a gate stricter, never softer, so it was ignored. Only ${tildify(files.person)} can soften a gate.`)
  }
  return { modes, repo, problems, files }
}

/** The settings of every repository one line touches, read once each. */
export class Settings {
  #read = new Map()

  for(dir) {
    if (!this.#read.has(dir)) this.#read.set(dir, gateSettings(dir))
    return this.#read.get(dir)
  }

  modeOf(gate, dir) {
    return this.for(dir).modes[gate]
  }
}
