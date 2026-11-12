/**
 * The mode each gate is in, for the repository a command runs in.
 *
 * Three files are read, and they do not have the same say.
 *
 * - The root-owned file (`root-settings.mjs`) may set a gate to any mode,
 *   softer or stricter. It is the only one the account an agent runs as
 *   cannot write, so it is the only one that can soften a gate or switch it
 *   off.
 * - `<harness home>/config.json` is the person's own, and
 *   `<repo root>/.claude/harness.json` travels with the repository. An agent
 *   can write both, the one as the account it runs as and the other by
 *   working in the repository, so each may only make a gate stricter than it
 *   otherwise is. A softer mode in either is ignored and said, with where a
 *   gate is softened, never applied.
 *
 *   { "gates": { "pr-create": "off", "push-default-branch": "ask" } }
 *
 * The root-owned file is also the only one that pins a repository's
 * production remote and branch (`pins.mjs`). A pin in either other file is
 * not used, and said. A pin lists the production commands of its repository
 * as well, and those are production commands in every folder on the machine,
 * whatever a repository's own file lists and wherever a copy says it came
 * from: they run only in a checkout of the remote whose pin lists them.
 *
 * The same goes for taking something out of the repository's file: a gate it
 * made stricter, or a command on its production list. The working copy is
 * the agent's to edit, so the file is read twice, as it is on disk and as the
 * default branch has it committed, and what either says counts. A list or a
 * stricter gate is taken back the way anything on the default branch is
 * changed: through a pull request. The default branch is the one `origin`
 * records (`refs/remotes/origin/HEAD`), read as it was last fetched; with no
 * such record it is `main`, `master` or `init.defaultBranch`, on `origin`
 * when it is there and in the repository itself when it is not.
 *
 * A setting that cannot be used changes nothing: the gate stays where it was,
 * and the reason is a sentence for the hook to pass on. The files are found
 * and checked as files by `lib/config.mjs`. That module merges the two with
 * the repository winning, which is the wrong way round for a gate, so each
 * file's own `gates` is read again here.
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readConfig } from '../config.mjs'
import { git } from '../git.mjs'
import { harnessHome, logError, tildify } from '../home.mjs'
import { gitSilence } from '../rules/ask.mjs'
import { GATES, MODES, strictness } from './catalog.mjs'
import { pinnedIn, pinsOf, remoteKey, sameWords, typedInFull } from './pins.mjs'
import { readRootSettings, softenedIn } from './root-settings.mjs'

/** Keys under `gates` that are not the name of a gate. */
const OTHER_KEYS = new Set(['production_commands', 'production_pins'])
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

/** Where the repository's file sits under its root, as git names it. */
const REPO_FILE = '.claude/harness.json'
/** Where git keeps the default branch `origin` records. */
const RECORDED = 'refs/remotes/origin/HEAD'
const rootOf = (repoFile) => dirname(dirname(repoFile))
/** `ask` once, and its answer every time after. */
const once = (ask) => {
  let answer
  return () => (answer ??= ask())
}

/**
 * What one call of git says about the repository `dir` is in: `{ root,
 * recorded }`, with `recorded` the id of the repository's file on the default
 * branch `origin` records, `null` when that branch has no such file, and
 * `undefined` when `origin` records no default branch. `null` outside a
 * repository. Throws when git gives no answer.
 *
 * This runs for every Bash call, and starting git is most of what a call
 * costs, so the root and the file are asked for together: `--revs-only`
 * prints a name it can resolve and says nothing of one it cannot.
 */
function looked(dir) {
  const said = dir && existsSync(dir) ? git(dir, 'rev-parse', '--show-toplevel', '--revs-only', `${RECORDED}^{commit}`, `${RECORDED}:${REPO_FILE}`) : null
  if (!said) return null
  const [root, commit, blob] = said.split('\n')
  return { root, recorded: commit ? blob ?? null : undefined }
}

/** Whether the file at `path` is, byte for byte, what git holds as `blob`: git names a file by a hash of its length and its bytes. */
function isBlob(path, blob) {
  try {
    const bytes = readFileSync(path)
    return createHash(blob.length === 64 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') === blob
  } catch {
    return false
  }
}

/** The `gates` in the text of a settings file git holds as `blob`. `{}` when it holds nothing that can be used. */
function gatesOf(root, blob) {
  try {
    const value = JSON.parse(git(root, 'cat-file', 'blob', blob) ?? '')
    return isPlainObject(value) && isPlainObject(value.gates) ? value.gates : {}
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error // git gave no answer
    return {}
  }
}

/** The `gates` of the repository's file as the commit at `ref` has it, or `null` when there is no such ref or it has no such file. */
function gatesAt(root, ref) {
  const blob = /^\d+ blob ([0-9a-f]+)\t/.exec(git(root, 'ls-tree', ref, '--', REPO_FILE) ?? '')?.[1]
  return blob ? gatesOf(root, blob) : null
}

/**
 * The `gates` of the repository's file as the default branch of the
 * repository at `root` has it committed: `{ gates, on }`, with `on()` the
 * branch as a person names it (`origin/main`), or `null` when no default
 * branch has the file, or has it just as the working copy does. `seen` is what `looked` said of the repository, when
 * it has been asked already. Throws when git gives no answer.
 */
function committedGates(root, seen = looked(root)) {
  const recorded = seen?.recorded
  if (recorded === null) return null
  // The working copy is most often the very file the default branch has, and then there is nothing more to read.
  if (recorded && isBlob(join(root, REPO_FILE), recorded)) return null
  if (recorded) return { gates: gatesOf(root, recorded), on: once(() => git(root, 'symbolic-ref', '--quiet', '--short', RECORDED) ?? 'origin') }

  // `origin` records no default branch: the usual names, on `origin` when it has them and here when it does not.
  const configured = git(root, 'config', '--get', 'init.defaultBranch')
  const names = [...new Set(['main', 'master', ...(configured ? [configured] : [])])]
  const refs = names.flatMap((name) => [`refs/remotes/origin/${name}`, `refs/heads/${name}`])
  const there = new Set((git(root, 'for-each-ref', '--format=%(refname)', ...refs) ?? '').split('\n'))
  const merged = {}
  const on = []
  for (const name of names) {
    const ref = [`refs/remotes/origin/${name}`, `refs/heads/${name}`].find((candidate) => there.has(candidate))
    const gates = ref ? gatesAt(root, ref) : null
    if (!gates) continue
    on.push(ref.replace(/^refs\/(?:remotes|heads)\//, ''))
    // Two branches that both pass for the default: a command either lists is listed, and the stricter mode of a gate holds.
    for (const [key, value] of Object.entries(gates)) {
      if (key === 'production_commands') merged[key] = [...(Array.isArray(merged[key]) ? merged[key] : []), ...(Array.isArray(value) ? value : [])]
      else if (!MODES.includes(merged[key]) || (MODES.includes(value) && strictness(value) > strictness(merged[key]))) merged[key] = value
    }
  }
  return on.length ? { gates: merged, on: () => on.join('` and `') } : null
}

/** The same, for a caller that must go on when git cannot say: the fault is logged and nothing is committed as far as it knows. */
function committedOrNothing(root, seen) {
  try {
    return committedGates(root, seen)
  } catch (error) {
    logError('gates', error, { reading: 'the settings the default branch has committed', root })
    return null
  }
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
  const { entries, unusable } = typedInFull(list)
  if (unusable) problems.push(`${unusable} ${unusable === 1 ? 'entry' : 'entries'} of \`gates.production_commands\` in ${tildify(path)} ${unusable === 1 ? 'is' : 'are'} not a command typed in full, so ${unusable === 1 ? 'it was' : 'they were'} ignored.`)
  return entries
}

/**
 * The gate settings for the repository `dir` is in.
 *
 * Returns `{ modes, production, problems, files }`: `modes` the mode of every
 * gate by name, `production` the commands the repository's own file lists as
 * production (`{ text, words }` each; what a pin lists for it is added by
 * `Settings.productionFor`), `problems` one sentence per setting that was
 * ignored, `files` the three paths.
 *
 * Never throws. When the files cannot be found or read at all, every gate is
 * at the mode it ships with, which no failure can make softer.
 * `committedOf` gives what the default branch has committed for a root.
 * `root` is the root-owned file as `readRootSettings` read it. Left out,
 * there is no such file, and so nothing that softens a gate.
 */
export function gateSettings(dir, committedOf = committedOrNothing, root = readRootSettings(null)) {
  const modes = Object.fromEntries(Object.entries(GATES).map(([name, gate]) => [name, gate.mode]))
  const personPath = join(harnessHome(), 'config.json')
  let read
  try {
    read = readConfig(dir)
  } catch (error) {
    logError('gates', error, { reading: 'settings', dir })
    return { modes, production: [], problems: [`The harness settings could not be read (${error.message}), so every gate is as it ships.`], files: { root: root.file, person: personPath, repo: null } }
  }
  // The settings reader finds a repository's file by its `.git` while git is
  // stalled, but which branch is the default, and what it has committed, cannot
  // be known then. No gate is softened on settings that could not be checked.
  const silent = gitSilence()
  if (silent) {
    logError('gates', new Error(silent), { reading: 'settings', dir })
    return { modes, production: [], problems: [`The harness settings could not be read (${silent}), so every gate is as it ships.`], files: { root: root.file, person: personPath, repo: null } }
  }
  const files = { root: root.file, ...read.files }
  const problems = [...root.problems, ...read.problems]

  // The root-owned file, when it counts, sets a gate to any mode. Nothing read after it makes a gate softer.
  for (const [name, mode] of modesIn(root.gates, root.file, problems)) modes[name] = mode
  if (root.gates.production_commands !== undefined) problems.push(`\`gates.production_commands\` in ${root.file} is not used: in that file a repository's production commands are listed in its pin, as \`commands\` of its entry in \`gates.production_pins\`.`)
  const softened = softenedIn(root.file)
  problems.push(...pinsOf(root).problems)
  const notAPin = (path) => `\`gates.production_pins\` in ${tildify(path)} is not used: ${pinnedIn(root.file)}.`

  const person = gatesIn(files.person, problems)
  for (const [name, mode] of modesIn(person, files.person, problems)) {
    if (strictness(mode) > strictness(modes[name])) modes[name] = mode
    else if (strictness(mode) < strictness(modes[name])) problems.push(`\`gates.${name}\` is \`${mode}\` in ${tildify(files.person)}, which is softer than \`${modes[name]}\`. The person-wide file can make a gate stricter, never softer, so it was ignored. ${softened}`)
  }
  if (person.production_commands !== undefined) problems.push(`\`gates.production_commands\` in ${tildify(files.person)} is not used: production commands are listed per repository, in \`.claude/harness.json\`.`)
  if (person.production_pins !== undefined) problems.push(notAPin(files.person))

  const repo = files.repo ? gatesIn(files.repo, problems) : {}
  for (const [name, mode] of modesIn(repo, files.repo, problems)) {
    if (strictness(mode) > strictness(modes[name])) modes[name] = mode
    else if (strictness(mode) < strictness(modes[name])) problems.push(`\`gates.${name}\` is \`${mode}\` in ${tildify(files.repo)}, which is softer than \`${modes[name]}\`. A repository's file can make a gate stricter, never softer, so it was ignored. ${softened}`)
  }
  const production = files.repo ? productionIn(repo, files.repo, problems) : []
  if (repo.production_pins !== undefined) problems.push(notAPin(files.repo))

  // What the default branch has committed counts as well, so a working copy cannot take a gate back or a command off the list.
  const committed = files.repo ? committedOf(rootOf(files.repo)) : null
  if (committed) {
    const source = `\`${REPO_FILE}\` as \`${committed.on()}\` has it`
    for (const [name, mode] of modesIn(committed.gates, source, [])) {
      if (strictness(mode) <= strictness(modes[name])) continue
      problems.push(`\`gates.${name}\` is \`${mode}\` in ${source}, and the working copy does not say so. What the default branch has committed counts until the default branch changes, so the gate is \`${mode}\`.`)
      modes[name] = mode
    }
    for (const entry of productionIn(committed.gates, source, [])) if (!production.some((listed) => sameWords(listed, entry))) production.push({ ...entry, on: committed.on })
  }
  return { modes, production, problems, files }
}

/**
 * The production commands the pins list, as they count in the repository at
 * `root`, or outside any repository when `root` is `null`. Every one of
 * them is a production command there, whichever pin lists it. Those of the
 * pin whose remote the repository's `origin` names carry `pin`, that remote:
 * they run where that pin is met. Every other carries `elsewhere`, the
 * remotes whose pins list it: it is refused here. A command two pins list is
 * taken once, as the repository's own pin's when that is one of the two.
 * None when no pin lists a command, which is every machine without pins, and
 * git is then not asked. `pins` is what the root-owned file pins. Throws when
 * git gives no answer.
 */
function pinnedCommands(root, pins) {
  if (pins.state !== 'pins' || !pins.pins.some((pin) => pin.commands.length)) return []
  const key = root === null ? null : remoteKey(git(root, 'remote', 'get-url', 'origin'))
  const own = key === null ? undefined : pins.pins.find((candidate) => candidate.key === key)
  const commands = own ? own.commands.map((entry) => ({ ...entry, pin: own.key })) : []
  for (const pin of pins.pins) {
    if (pin === own) continue
    for (const entry of pin.commands) {
      const listed = commands.find((other) => sameWords(other, entry))
      if (!listed) commands.push({ ...entry, elsewhere: [pin.key] })
      else if (listed.elsewhere) listed.elsewhere.push(pin.key)
    }
  }
  return commands
}

/**
 * The production commands in `dir`: the ones the pins of the root-owned file
 * list, which count in every folder, in a repository or out of one, then the
 * ones the repository `dir` is in lists itself, in its working copy or on its
 * default branch. The repository's own list adds to the pins' and takes
 * nothing from them: nothing here reads the repository before the pins, or
 * instead of them. An entry of a pin carries `pin` or `elsewhere` (see
 * `pinnedCommands`), and an entry only the default branch has carries `on`,
 * the branch's name. This is read for every command of every line, so it
 * says nothing and logs nothing about a file it cannot use: that is told by
 * `gateSettings`, when a gate speaks. Never throws. When git cannot say
 * which repository this is, the fault is logged, and what the pins list is
 * still production: each entry then carries `unsure`, why git gave no answer,
 * so that the command is held and neither run nor refused on a guess.
 */
function productionCommands(dir, committedOf, pins) {
  try {
    const seen = looked(dir)
    const production = pinnedCommands(seen?.root ?? null, pins)
    if (!seen) return production
    const add = (entry) => {
      if (!production.some((listed) => sameWords(listed, entry))) production.push(entry)
    }
    const repo = join(seen.root, REPO_FILE)
    for (const entry of productionIn(gatesIn(repo, []), repo, [])) add(entry)
    const committed = committedOf(seen.root, seen)
    if (committed) for (const entry of productionIn(committed.gates, REPO_FILE, [])) add({ ...entry, on: committed.on })
    return production
  } catch (error) {
    logError('gates', error, { reading: 'production commands', dir })
    return pinnedCommands(null, pins).map((entry) => ({ ...entry, unsure: error.message }))
  }
}

/**
 * The settings of every repository one line touches, read once each.
 *
 * `rootFile` is the path of the root-owned file and `ownerOf` says who owns a
 * path: see `readRootSettings`. The hook hands in the one fixed path and
 * leaves the owner to the system. Left out, there is no root-owned file, and
 * so nothing that softens a gate. The file is read once a line: its pins say
 * which commands are production, in every folder.
 */
export class Settings {
  #read = new Map()
  #production = new Map()
  #committed = new Map()
  #rootFile
  #ownerOf
  #root
  #pins

  constructor(rootFile = null, ownerOf = undefined) {
    this.#rootFile = rootFile
    this.#ownerOf = ownerOf
  }

  /** The root-owned file, checked and read once. */
  get root() {
    return (this.#root ??= readRootSettings(this.#rootFile, this.#ownerOf))
  }

  /** What the root-owned file pins, as `pinsOf` gives it, with `file` the path of that file. */
  get pins() {
    return (this.#pins ??= { ...pinsOf(this.root), file: this.root.file })
  }

  /** What the default branch of the repository at `root` has committed, asked of git once. */
  #committedOf = (root, seen) => {
    if (!this.#committed.has(root)) this.#committed.set(root, committedOrNothing(root, seen))
    return this.#committed.get(root)
  }

  /** Every production command in `dir`: see `productionCommands`. */
  productionFor(dir) {
    if (!this.#production.has(dir)) this.#production.set(dir, productionCommands(dir, this.#committedOf, this.pins))
    return this.#production.get(dir)
  }

  /**
   * Whether the repository `dir` is in has production commands of its own:
   * on its own list, or in the pin of the remote its `origin` names. A
   * command only another remote's pin lists is refused here whatever this
   * repository's remotes say, so it does not make this one.
   */
  listsProduction(dir) {
    return this.productionFor(dir).some((entry) => !entry.elsewhere)
  }

  for(dir) {
    if (!this.#read.has(dir)) this.#read.set(dir, gateSettings(dir, this.#committedOf, this.root))
    return this.#read.get(dir)
  }

  modeOf(gate, dir) {
    return this.for(dir).modes[gate]
  }
}
