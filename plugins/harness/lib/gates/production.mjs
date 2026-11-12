/**
 * The production gate: a command a repository lists as a production build or
 * deploy runs only from the default branch, level with its upstream, with
 * everything committed.
 *
 * Which commands are production differs by project, so each repository lists
 * its own, in `.claude/harness.json`:
 *
 *   { "gates": { "production_commands": ["./scripts/deploy.sh prod", "terraform apply"] } }
 *
 * The list is read from the working copy and from the file as the default
 * branch has it committed, and an entry on either counts: see `settings.mjs`.
 * A repository that is pinned in the root-owned file has its production
 * commands listed there too, in its pin, and those count in every checkout
 * of the pinned remote whatever the repository's own file says: see
 * `pins.mjs`. With no list, nothing is a deploy. An entry is a command as it is typed. A
 * command on a line is that entry when it runs the same program and carries
 * the entry's other words, in the entry's order, anywhere among its own: so
 * `terraform -chdir=live apply -auto-approve` is the entry `terraform apply`.
 * A program written with a `/` is the file it names, from the repository's
 * root, however the line reaches it (`bash scripts/deploy.sh`, `cd scripts &&
 * ./deploy.sh`, an absolute path). A program written without one is matched
 * by name.
 *
 * A command is looked up in the list of every repository it reaches: the one
 * the line stands in when it starts, the one its program file is in, and the
 * one of any folder it is handed (`terraform -chdir=<dir>`, `make -C <dir>`,
 * `npm --prefix <dir>`). It is refused when any of them lists it and is not
 * fit to deploy from, since which folder a tool works in is the tool's to
 * decide. When the folder the line stands in is not there yet, the command
 * is looked up where the line stood before, and held if it is listed: the
 * branch it would deploy from is not known until the line has run.
 *
 * Which branch is the default, and which remote holds it, is asked of the
 * checkout itself, and a copy of a repository answers as it likes. Once the
 * root-owned file pins a production remote and branch, the answer is taken
 * from there instead: the command runs only in a checkout whose `origin` is
 * a pinned remote, on the branch pinned for it, at the commit the pinned
 * remote has as that branch. That commit is asked of the remote itself, each
 * time, by the address in the root-owned file (`git ls-remote`). What the
 * checkout remembers of the remote (`refs/remotes/origin/*`) is one
 * `git update-ref` away from saying anything, so it is not asked. A remote
 * that gives no answer (it cannot be reached, it does not answer in time,
 * this account may not read it) is a refusal that says so and names it, not
 * a reason to fall back on the checkout. A checkout of a remote that is not
 * pinned is refused, and so is one with no `origin`: see `pins.mjs` for why
 * no repository is left out. When the root-owned file is there and cannot be
 * relied on, what it pins is not known, and a command that would otherwise
 * run is held for a person.
 *
 * Without a pin, "level" is judged against the default branch as the remote
 * holds it and as it was last fetched (`refs/remotes/origin/<default>`): the
 * gate does not fetch. The upstream the local branch is set to track is not
 * what counts: it is a setting, and pointing it at another branch moves
 * nothing on the remote. "Everything committed" is judged on the tree as it is
 * before the line runs: a tracked file that is changed, staged or removed
 * counts, and so does a new file the repository does not ignore, because a
 * build takes its files from the disk and not from the branch. An ignored
 * file does not count. What a script, a Makefile target or a CI job goes on
 * to run is not seen; list the command a person types.
 */

import { existsSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { git } from '../git.mjs'
import { mayBe, oneWord } from './commands.mjs'
import { Unsure, found, judged, unjudged } from './finding.mjs'
import { UNKNOWN, copiesOnRemotes, defaultBranches } from './git.mjs'
import { remoteKey } from './pins.mjs'

const GATE = 'production-deploy'
/** How many uncommitted files a refusal names. The rest are counted. */
const FILES_NAMED_MAX = 8
const NAME_SHOWN_MAX = 80
const real = (path) => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}
const quoted = (names) => [...names].map((name) => `\`${name}\``).join(' or ')

/**
 * Whether `command` is the production command `entry`: `'yes'`, `'no'`, or
 * the word made when the line runs that may make it so.
 */
function isEntry(entry, command, root) {
  const [program, ...rest] = entry.words
  const typed = command.words[0].text
  const sameProgram = !program.includes('/')
    ? command.program === program
    : command.dirRead || isAbsolute(typed)
      ? real(resolve(command.dir, typed)) === real(resolve(root, program))
      : command.program === basename(program)
  if (!sameProgram) return 'no'

  const { args } = command
  // Typed in full: the entry's words, in order.
  let from = 0
  const typedOut = rest.every((word) => {
    const at = args.findIndex((arg, i) => i >= from && arg.exact && arg.text === word)
    from = at + 1
    return at !== -1
  })
  if (typedOut) return 'yes'

  // Or with words made when the line runs standing for some of them, tried in every place they could stand.
  // A word in double quotes stands for one word and no more; any other may be split into several, of which
  // only the first is held to what is typed of it.
  const tried = new Map()
  const stands = (w, start, inside) => {
    if (w === rest.length) return {}
    const key = `${w} ${start} ${inside}`
    if (tried.has(key)) return tried.get(key)
    let match = null
    for (let i = start; i < args.length && match === null; i += 1) {
      const arg = args[i]
      const goesOn = inside && i === start // the word that stood for the entry's last word, and may hold this one too
      if (!(arg.exact ? arg.text === rest[w] : goesOn || mayBe(arg, [rest[w]]))) continue
      const split = !arg.exact && !oneWord(arg)
      const after = stands(w + 1, split ? i : i + 1, split)
      if (after) match = arg.exact ? after : { arg, word: rest[w] }
    }
    tried.set(key, match)
    return match
  }
  return stands(0, 0, false) ?? 'no'
}

/**
 * The files in the work tree at `root` that are not as the last commit has
 * them: changed, staged, removed, or new and not ignored. A folder with
 * nothing tracked in it is one entry. Throws `Unsure` when git cannot say.
 */
function uncommitted(root) {
  // Every choice is spelled out, so a person's own git settings (`status.showUntrackedFiles`, `diff.ignoreSubmodules`) cannot hide a file.
  const listed = git(root, 'status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignore-submodules=none')
  if (listed === null) throw new Unsure('git could not say whether the tree holds work that is not committed.')
  const files = []
  const entries = listed.split('\0')
  for (let i = 0; i < entries.length; i += 1) {
    if (entries[i].length < 4) continue
    files.push(entries[i].slice(3))
    // A rename or a copy is followed by the name the file had before, which is not another file.
    if (/[RC]/.test(entries[i].slice(0, 2))) i += 1
  }
  return files
}

/** A file's name, fit to be quoted on one line: it is text from the repository, so it is cut short and nothing in it can end the quote. */
const named = (file) => {
  const plain = file.replace(/[\u0000-\u001f\u007f`]/g, '?')
  return `\`${plain.length > NAME_SHOWN_MAX ? `${plain.slice(0, NAME_SHOWN_MAX - 1)}…` : plain}\``
}

/** How far the branch `branch` of the repository at `root` is from `copy`, what a remote holds of it: `{ ahead, behind }`. Throws `Unsure` when git cannot say. */
function apart(root, branch, copy) {
  const counts = git(root, 'rev-list', '--left-right', '--count', `refs/heads/${branch}...${copy}`)
  const [ahead, behind] = (counts ?? '').split(/\s+/).map(Number)
  if (!Number.isInteger(ahead) || !Number.isInteger(behind)) throw new Unsure(`git could not say how far \`${branch}\` is from \`${copy.slice('refs/remotes/'.length)}\`.`)
  return { ahead, behind }
}

/** What keeps the repository at `root`, on `branch`, from being its default branch level with its remote, as the checkout itself has it. */
function offDefault(root, branch) {
  const defaults = defaultBranches(root)
  if (!defaults.has(branch)) return `the repository is on ${branch ? `\`${branch}\`` : 'no branch'}, not on its default branch ${quoted(defaults)}`

  // Level with the default branch as a remote holds it, not with whatever the branch is set to track.
  const copies = copiesOnRemotes(root, branch)
  if (!copies.length) return `\`${branch}\` has no upstream to be level with`
  for (const copy of copies) {
    const { ahead, behind } = apart(root, branch, copy)
    if (ahead || behind) return `\`${branch}\` is not level with \`${copy.slice('refs/remotes/'.length)}\`: ${behind} behind, ${ahead} ahead`
  }
  return null
}

/** How many pins a refusal names. The rest are counted. */
const PINS_NAMED_MAX = 5
/** How much of a commit's name a refusal shows. */
const COMMIT_SHOWN = 12
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const shown = (commit) => commit.slice(0, COMMIT_SHOWN)

/**
 * The pin the repository at `root`, on `branch`, has to meet: `{ pin }`, or
 * `{ refusal }` when its `origin` is no pinned remote or it is not on the
 * branch pinned for it. `pins` is what the root-owned file pins. Nothing the
 * checkout says of its own default branch is asked: the address of its
 * `origin` picks the pin, and the pin says the rest.
 */
function pinOf(root, branch, pins) {
  // The address git would fetch from, after any rewriting its settings ask for.
  const address = git(root, 'remote', 'get-url', 'origin')
  const key = remoteKey(address)
  const pin = key === null ? undefined : pins.pins.find((candidate) => candidate.key === key)
  if (!pin) {
    const named = pins.pins.slice(0, PINS_NAMED_MAX).map((candidate) => `\`${candidate.branch}\` of ${candidate.key}`)
    const more = pins.pins.length - named.length
    const pinned = named.length ? `${pins.file} pins production to ${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}` : `${pins.file} pins production, and none of its pins can be used`
    const origin = address === null ? 'this checkout has no `origin`' : key === null ? "this checkout's `origin` is not an address the harness can read" : `this checkout's \`origin\` is ${key}`
    return { refusal: `${origin}, and ${pinned}: a production command runs only in a checkout of a pinned remote, on its pinned branch` }
  }
  if (branch !== pin.branch) return { refusal: `the repository is on ${branch ? `\`${branch}\`` : 'no branch'}, not on \`${pin.branch}\`, the branch ${pins.file} pins for ${pin.key}` }
  return { pin }
}

/**
 * What keeps the repository at `root`, on the pinned branch `branch`, from
 * being at the commit the pinned remote has as that branch: a sentence, or
 * `null` when it is at that very commit.
 *
 * The remote is asked now, by the address the root-owned file gives for it.
 * The address is handed to git and to nothing else: the sentences name the
 * remote by its key, which holds no password and no token. No answer is a
 * refusal, whatever kept the answer away.
 */
function offRemote(root, branch, pin, file) {
  const remote = `the pinned remote ${pin.key}`
  const silent = (why) => `${remote} gave no answer (${why}), so where its \`${pin.branch}\` is cannot be known: a production command runs only from the commit the pinned remote itself holds`
  const ref = `refs/heads/${pin.branch}`
  let goesTo
  let said
  try {
    // Git's settings can answer for an address from another place: a `url.<base>.insteadOf` rule, or a remote set up
    // under the address as its name. `--get-url` says where git would really go for it, and talks to nobody.
    goesTo = git(root, 'ls-remote', '--get-url', '--', pin.address)
    if (goesTo !== null && remoteKey(goesTo) !== pin.key) {
      return `git on this machine is set to ask another place than ${remote} when it is given that remote's address (a \`url.<base>.insteadOf\` rule, or a remote set up under that address), so its answer would not be the pinned remote's. Take that setting out, then run the production command again`
    }
    said = goesTo === null ? null : git(root, 'ls-remote', '--', pin.address, ref)
  } catch (error) {
    return silent(error.message)
  }
  if (said === null) return silent('git could not read from it: it cannot be reached from here, or this account may not read it')
  // Asked for `refs/heads/main`, git also answers with any branch whose name ends that way. Only the branch of that exact name counts.
  const held = said.split('\n').map((line) => line.split('\t')).find(([, name]) => name === ref)?.[0]
  if (held === undefined) return `${remote} has no branch \`${pin.branch}\`, the branch ${file} pins for it`
  if (!COMMIT.test(held)) return silent('what git answered for it does not name a commit')

  const here = git(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`)
  if (here === null) return `\`${branch}\` holds no commit here, and ${remote} has \`${pin.branch}\` at ${shown(held)}`
  if (here !== held) return `\`${branch}\` is at ${shown(here)} here, and ${remote} has \`${pin.branch}\` at ${shown(held)}: a production command runs only from the very commit the pinned remote holds, whatever this checkout remembers of it`
  return null
}

/** What in the tree at `root` is not committed, as a sentence, or `null` when everything is. */
function notCommitted(root) {
  const files = uncommitted(root)
  if (!files.length) return null
  const more = files.length - FILES_NAMED_MAX
  return `the tree holds work that is not committed: ${files.slice(0, FILES_NAMED_MAX).map(named).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}

/**
 * What stands in the way of a production command run in the repository at
 * `root` now: a sentence, or `null` when nothing does. `pins` is what the
 * root-owned file pins (`Settings.pins`), and has to be handed in: there is
 * no pin, and no absence of pins, that this assumes.
 */
function obstacle(root, repos, pins) {
  if (!['none', 'pins', 'unknown'].includes(pins?.state)) throw new Error('the production gate was not told what the root-owned file pins')
  // The hook saw the change itself, so this is a refusal and not a question.
  if (repos.repointed || repos.left(root).repointed) return 'an earlier command on the line changes where a remote points or what is fetched from it, so what this clone holds of its remote cannot be taken for the default branch. Run the production command on its own, with the remote as a person set it'
  const branch = repos.branchAt(root)
  if (repos.lost || repos.left(root).disturbed || branch === UNKNOWN) {
    throw new Unsure('an earlier command on the line changes the repository, so the branch it will be on, and whether that branch will be level with its upstream, cannot be known before the line runs. Run the production command as a command of its own.')
  }
  if (pins.state === 'pins') {
    // What the checkout itself shows comes first, and the remote is asked last: it is the one question that leaves this machine.
    const { pin, refusal } = pinOf(root, branch, pins)
    return refusal ?? notCommitted(root) ?? offRemote(root, branch, pin, pins.file)
  }
  const off = offDefault(root, branch) ?? notCommitted(root)
  if (off) return off
  // Fit to deploy from as far as the checkout says, and the file that may pin it elsewhere cannot be relied on.
  if (pins.state === 'unknown') throw new Unsure(`whether this repository is pinned to a production remote and branch is not known: ${pins.why}`)
  return null
}

/** No path a system opens is longer than this, so a longer word is not one. */
const PATH_MAX = 4096
const isFolder = (path) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** The top of the repository `dir` is in, as the folders on disk show it: the nearest one that holds `.git`. `null` when none does. No git is started. */
function topOnDisk(dir, known) {
  const walked = []
  let top = null
  for (let at = dir; ; at = dirname(at)) {
    if (known.has(at)) {
      top = known.get(at)
      break
    }
    walked.push(at)
    if (existsSync(join(at, '.git'))) {
      top = at
      break
    }
    if (dirname(at) === at) break
  }
  for (const at of walked) known.set(at, top)
  return top
}

/**
 * The folders whose repository may list `command`: where the line stands
 * when it starts, then, when they are in another repository, the folder its
 * program file is in and every folder it is handed, alone or after `=`.
 * A word made when the line runs names nothing here.
 */
function reaches(command) {
  const known = new Map()
  const own = topOnDisk(command.dir, known)
  const folders = [command.dir]
  // A folder that is not there yet: unless an earlier command makes it, the command runs where the line stood before.
  if (!existsSync(command.dir)) for (const dir of command.stood) if (existsSync(dir) && !folders.includes(dir)) folders.push(dir)
  const consider = (text, isProgram) => {
    if (!text || text.length > PATH_MAX) return
    const typed = text === '~' || text.startsWith('~/') ? homedir() + text.slice(1) : text
    if (!isAbsolute(typed) && !command.dirRead) return
    const path = resolve(command.dir, typed)
    const folder = isProgram ? dirname(path) : path
    if (!isFolder(folder)) return
    const top = topOnDisk(folder, known)
    if (top !== null && top !== own && !folders.includes(folder)) folders.push(folder)
  }
  if (command.words[0].text.includes('/')) consider(command.words[0].text, true)
  for (const arg of command.args) {
    if (!arg.exact) continue
    consider(arg.text, false)
    if (arg.text.includes('=')) consider(arg.text.slice(arg.text.indexOf('=') + 1), false)
  }
  return folders
}

/**
 * The finding of the production gate for one command, of any program.
 * `settings` gives the list of each repository the command reaches.
 * Never throws.
 */
export function productionGate(command, repos, settings) {
  const findings = []
  for (const folder of reaches(command)) findings.push(...listedIn(folder, command, repos, settings))
  return findings
}

/**
 * The finding for a shell handed a script that is made when the line runs
 * (`sh -c "$(cat deploy.sh)"`, `eval "$CMD"`): the script may be a
 * production command, and nothing on the line says it is not. It is held as
 * not judged where the repository lists production commands and a production
 * command would not be let through now. Never throws.
 */
export function unreadScriptGate(command, repos, settings) {
  // Where the line stands, or where it stood before when that folder is not there yet.
  const folders = existsSync(command.dir) ? [command.dir] : command.stood.filter((dir) => existsSync(dir))
  for (const folder of folders) {
    const production = settings.productionFor(folder)
    if (!production.length) continue
    return judged(GATE, command, () => {
      const top = repos.rootOf(folder)
      if (top === null) return []
      const problem = command.dirRead && folder === command.dir ? obstacle(top, repos, settings.pins) : 'the directory it runs in is not spelled out on the line, so the branch it would deploy from cannot be read'
      if (problem === null) return []
      return unjudged(GATE, { ...command, dir: top }, `the script it hands a shell is made when the line runs, so it cannot be told apart from a production command this repository lists, such as \`${production[0].text}\`, and ${problem}.`)
    })
  }
  return []
}

/** The finding for `command` by the list of the repository `folder` is in. `folder` is where the command runs, or a folder of another repository it reaches. */
function listedIn(folder, command, repos, settings) {
  const production = settings.productionFor(folder)
  if (!production.length) return []
  const runsHere = folder === command.dir
  // Where the line stood before it moved to a folder that is not there yet. Which of the two the command runs in is not known.
  const stoodHere = !runsHere && command.stood.includes(folder) && !existsSync(command.dir)

  let root
  try {
    root = existsSync(folder) ? repos.rootOf(folder) : null
  } catch {
    root = null // git gives no answer: a program written with a `/` is then matched from where the line stands
  }
  let match = 'no'
  let entry
  for (entry of production) {
    // In a folder that is not there yet, a program written with a `/` cannot be followed to its file, and is matched by name.
    match = isEntry(entry, stoodHere ? { ...command, dirRead: false } : command, root ?? folder)
    if (match !== 'no') break
  }
  if (match === 'no') return []

  // An entry of the repository's pin is named with the pinned remote and the file that pins it. An entry the working copy no
  // longer has is one the default branch still lists.
  const by = entry.pin ? ` of ${entry.pin} in ${settings.pins.file}` : entry.on ? ` on \`${entry.on()}\`` : ''
  const listed = `listed as a production command${by}${runsHere ? '' : entry.pin ? `, which ${root ?? folder} is a checkout of` : ` of ${root ?? folder}`}: \`${entry.text}\``
  return judged(GATE, command, () => {
    if (stoodHere) throw new Unsure(`the directory it runs in, ${command.dir}, is not there yet, so the branch it would deploy from cannot be read: an earlier command on the line may make it, and if none does it runs in ${folder}. It is ${listed}.`)
    if (runsHere && !command.dirRead) throw new Unsure('the directory it runs in is not spelled out on the line, so the branch it would deploy from cannot be read.')
    const top = repos.rootOf(folder)
    if (top === null) return found(GATE, command, `${listed}; it would run outside the repository, where there is no default branch to be on`)
    const problem = obstacle(top, repos, settings.pins)
    if (problem === null) return []
    // The finding is filed under the repository that lists the command, whose settings are the ones that speak.
    const filed = runsHere ? command : { ...command, dir: top }
    if (match === 'yes') return found(GATE, filed, `${listed}; ${problem}`)
    return unjudged(GATE, filed, `\`${match.arg.raw}\` is made when the line runs and may be \`${match.word}\`, which would make this the production command \`${entry.text}\`, and ${problem}.`)
  })
}
