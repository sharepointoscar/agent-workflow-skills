/**
 * The rule that no work lands on a repository's default branch.
 *
 * The default branch is the one the repository names: the branch
 * `origin/HEAD` points to, else the first the repository has of the branch
 * `init.defaultBranch` names, `main` and `master` (see `readDefaultBranch`).
 * Work lands on it in two ways, and both are refused:
 *
 * - while the repository is on it, by a command that adds to the branch it is
 *   on: `commit`, `merge`, `cherry-pick`, `revert`, `rebase`, `am`, and
 *   `update-ref HEAD`, which is how a commit made with `commit-tree` is put on
 *   a branch;
 * - from any branch, by a command that moves the default branch itself:
 *   `update-ref refs/heads/<default>`, `branch -f <default>` (and `-M` and
 *   `-C` onto it, which force it too), and `fetch . <src>:<default>`.
 *
 * `git pull` brings the default branch level with its remote, and runs. So
 * does the first commit of a repository that has no commits yet: every branch
 * starts from it, so there is no other branch to make it on.
 *
 * The whole line is judged before any of it runs, so the branch is the one an
 * earlier `checkout` or `switch` on the same line leaves the repository on,
 * and otherwise the one it is on now. A move is sure to have happened only
 * when the command after it is joined to it by `&&`. After `;`, a new line,
 * `||`, `&` or a pipe, the command runs even if the move failed, so it is
 * refused when the branch the failed move leaves the repository on is the
 * default branch, and told to join the two with `&&`. A directory that is not
 * in a repository, or does not exist yet, has no branch to be on.
 */

import { existsSync } from 'node:fs'
import { ask as git, GitSilent } from './ask.mjs'
import { aliasNotRead } from './command.mjs'
import { commitOptions } from './git-options.mjs'

const RULE = 'commit-on-default-branch'

/** The commands that add to the branch the repository is on. */
const LANDS_ON_CURRENT = new Set(['commit', 'merge', 'cherry-pick', 'revert', 'rebase', 'am'])
/** The options with which one of those lands nothing: it stops what is under way, or only shows something. */
const LANDS_NOTHING = new Set(['--abort', '--quit', '--show-current-patch', '--edit-todo', '-h', '--help'])

/** The options of `git branch` that force a branch onto a commit: `-f`, and `-M` and `-C`, which are `-m` and `-c` forced. `--forc` is as far as git 2.50 lets `--force` be cut short. */
const BRANCH_FORCES = new Set(['-f', '--force', '--forc', '-M', '-C'])
const BRANCH_MOVES = new Set(['-m', '--move', '-M', '-c', '--copy', '-C'])
const BRANCH_DELETES = new Set(['-d', '-D', '--delete'])
/** The options of `git branch` that take the next word as their value. */
const BRANCH_VALUE_OPTIONS = new Set(['-u', '--set-upstream-to', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--sort', '--format'])

const exactWords = (args) => args.every((arg) => arg.exact)
/** A word that is still to be filled in when it runs: what it stands for cannot be read off the line. */
const MADE_AT_RUN_TIME = /[$`]/

/**
 * What a git call does to branches, read off its words alone:
 * `{ onCurrent: true }` when it adds to the branch the repository is on,
 * `{ moves: [names] }` when it moves the branches named, `{ unknown: why }`
 * when it moves a ref the line does not spell out, and `null` otherwise.
 */
function landing(call) {
  const args = call.args.slice(1)
  if (call.subcommand === 'commit') {
    // `--dry-run`, `-h` and `--help` show what a commit would do, and make none.
    const asked = commitOptions(args)
    return asked.dryRun || asked.help ? null : { onCurrent: true }
  }
  if (LANDS_ON_CURRENT.has(call.subcommand)) {
    const dashes = args.findIndex((arg) => arg.exact && arg.text === '--')
    const options = dashes === -1 ? args : args.slice(0, dashes)
    return options.some((arg) => arg.exact && LANDS_NOTHING.has(arg.text)) ? null : { onCurrent: true }
  }
  if (call.subcommand === 'update-ref') return updateRef(args, call.input)
  if (call.subcommand === 'branch') return forcedBranch(args)
  if (call.subcommand === 'fetch') return fetchIntoItself(args)
  return null
}

/** What `git update-ref` moves: the ref named, or the refs its standard input names with `--stdin`. Deleting a ref lands nothing. */
function updateRef(args, input) {
  const options = new Set()
  const named = []
  for (let i = 0; i < args.length; i += 1) {
    const { text, exact } = args[i]
    if (exact && text === '-m') i += 1 // the reason written to the reflog
    else if (exact && text.startsWith('-') && text !== '-') options.add(text)
    else named.push(args[i])
  }
  if (options.has('-d')) return null
  const noDeref = options.has('--no-deref')
  if (options.has('--stdin')) {
    if (options.has('-z')) return { unknown: 'it reads the refs it moves from its standard input, written in a form the harness does not read (`-z`)' }
    if (!input.length) return { unknown: 'it reads the refs it moves from its standard input, which the line does not show' }
    const refs = input.flatMap((text) => text.split('\n')).map((line) => line.trim().split(/\s+/)).filter(([verb]) => verb === 'update' || verb === 'create').map(([, ref]) => ref ?? '')
    return movedRefs(refs, noDeref)
  }
  if (!named.length) return null
  return named[0].exact ? movedRefs([named[0].text], noDeref) : { unknown: 'the ref it moves is made at run time' }
}

function movedRefs(refs, noDeref) {
  if (refs.some((ref) => MADE_AT_RUN_TIME.test(ref))) return { unknown: 'the ref it moves is made at run time' }
  const moves = refs.filter((ref) => ref.startsWith('refs/heads/')).map((ref) => ref.slice('refs/heads/'.length))
  if (!noDeref && refs.includes('HEAD')) return { onCurrent: true, moves }
  return moves.length ? { moves } : null
}

/** The branch `git branch` forces onto a commit: `-f <name>`, or the new name of `-M`, `-C` or a forced `-m` or `-c`. */
function forcedBranch(args) {
  const options = new Set()
  const named = []
  for (let i = 0; i < args.length; i += 1) {
    const { text, exact } = args[i]
    if (exact && text === '--') {
      named.push(...args.slice(i + 1))
      break
    }
    if (exact && BRANCH_VALUE_OPTIONS.has(text)) i += 1
    else if (exact && text.startsWith('--')) options.add(text)
    else if (exact && /^-[A-Za-z]+$/.test(text)) for (const letter of text.slice(1)) options.add(`-${letter}`)
    else named.push(args[i])
  }
  if (![...options].some((option) => BRANCH_FORCES.has(option)) || [...options].some((option) => BRANCH_DELETES.has(option))) return null
  const moving = [...options].some((option) => BRANCH_MOVES.has(option))
  const target = moving && named.length >= 2 ? named[1] : named[0]
  if (!target) return null
  return target.exact ? { moves: [target.text] } : { unknown: 'the branch it moves is made at run time' }
}

/** The branches `git fetch .` (this repository itself) writes into: the destination of each refspec after it. */
function fetchIntoItself(args) {
  const from = args.findIndex((arg) => arg.exact && (arg.text === '.' || arg.text === './'))
  if (from === -1) return null
  const refspecs = args.slice(from + 1).filter((arg) => !arg.exact || !arg.text.startsWith('-'))
  if (!exactWords(refspecs)) return { unknown: 'a branch it writes into is made at run time' }
  const moves = refspecs
    .map(({ text }) => (text.includes(':') ? text.slice(text.lastIndexOf(':') + 1) : ''))
    .filter(Boolean)
    .map((to) => to.replace(/^refs\/heads\//, '').replace(/^heads\//, ''))
  return moves.length ? { moves } : null
}

/** The options that make a branch and move to it, and those that do so even when it exists. */
const MAKES_BRANCH = { checkout: ['-b', '--orphan'], switch: ['-c', '--create', '--orphan'] }
const REMAKES_BRANCH = { checkout: ['-B'], switch: ['-C', '--force-create'] }
/** What stands for "on no branch" where a branch name is expected. */
const DETACHED = ''

const isBranch = (root, name) => git(root, 'show-ref', '--verify', '--quiet', `refs/heads/${name}`) !== null

/**
 * Whether another work tree has the branch checked out. Git refuses to move a
 * second work tree onto it, so the move fails and the repository stays where
 * it is. A git too old to say where a branch is checked out answers nothing,
 * and the branch is taken to be free, as it was before this was asked.
 */
function heldByAnotherWorkTree(root, name) {
  const at = git(root, 'for-each-ref', '--format=%(worktreepath)', `refs/heads/${name}`)
  return Boolean(at) && at !== root
}

/** The words that stand for "the branch this repository was on before": `git checkout -`, `git switch @{-1}`. */
const BACK = new Set(['-', '@{-1}'])

/**
 * The branch `-` goes back to in the work tree at `dir`. `moved` is the
 * branches earlier commands of the same line have left it on, in order: after
 * two moves it is the first of the two, after one it is where the work tree is
 * now, and with none it is the branch git remembers. `DETACHED` when that was
 * no branch, `null` when git remembers none. Git is asked only here, so a line
 * with no `-` costs nothing more.
 */
function previousBranch(dir, moved) {
  if (moved.length >= 2) return moved[moved.length - 2]
  if (moved.length === 1) return git(dir, 'symbolic-ref', '--quiet', '--short', 'HEAD') ?? DETACHED
  const ref = git(dir, 'rev-parse', '--symbolic-full-name', '@{-1}')
  if (ref === null) return null
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : DETACHED
}

/**
 * The branch a `git checkout` or `git switch` leaves its repository on, when
 * the line says so plainly; `null` when the branch stays as it is or cannot be
 * known, in which case a later command is judged by the branch the repository
 * is on now. `previous` answers what `-` means at this point of the line.
 */
function branchAfter(call, root, previous) {
  const args = call.args.slice(1)
  const dashes = args.findIndex((arg) => arg.exact && arg.text === '--')
  const before = dashes === -1 ? args : args.slice(0, dashes)
  const pathsFollow = dashes !== -1 && args.length > dashes + 1 // `git checkout <tree> -- <paths>` restores files and moves nowhere

  // A move git will refuse leaves the command after it where it was. Git refuses to make a branch
  // that exists, and to move onto one another work tree holds unless it is told to share it.
  const held = (name) => !before.some((arg) => arg.text === '--ignore-other-worktrees') && heldByAnotherWorkTree(root, name)

  for (const [i, { text }] of before.entries()) {
    const name = before[i + 1]
    if (MAKES_BRANCH[call.subcommand].includes(text)) return name?.exact && !isBranch(root, name.text) ? name.text : null
    if (REMAKES_BRANCH[call.subcommand].includes(text)) return name?.exact && !held(name.text) ? name.text : null
  }
  if (before.some((arg) => arg.text === '--detach' || (call.subcommand === 'switch' && arg.text === '-d'))) return DETACHED

  // Moving to a branch that exists: the line names one thing, and it is a branch
  // or the way back to the one before. Anything else (a file to restore, a name
  // made at run time) changes nothing that can be known.
  const named = before.filter((arg) => BACK.has(arg.text) || !arg.text.startsWith('-'))
  if (named.length !== 1 || !named[0].exact || pathsFollow) return null
  if (BACK.has(named[0].text)) return previous()
  return isBranch(root, named[0].text) && !held(named[0].text) ? named[0].text : null
}

/**
 * The default branch of the repository at `root`, and the words that say where it was read.
 *
 * `origin/HEAD` names it where there is one: a clone has it, and so has a
 * repository that fetched from its origin. Without it, the default branch is
 * the first of these the repository has as a branch: the one
 * `init.defaultBranch` names, `main`, `master`. So a repository started with
 * a plain `git init`, which git 2 puts on `master`, is held on `master`, and
 * an `init.defaultBranch` that names a branch the repository does not have
 * frees nothing. A repository with no commits at all has none of them yet:
 * its default branch is the one it starts on, the branch its first commit
 * will make. Anything else (commits on other branches only) falls back to the
 * branch `init.defaultBranch` names, else `main`.
 */
function readDefaultBranch(root) {
  const fromOrigin = git(root, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD')
  if (fromOrigin?.startsWith('origin/') && fromOrigin.length > 'origin/'.length) return { name: fromOrigin.slice('origin/'.length), source: '`origin/HEAD` points to it' }
  const fromConfig = git(root, 'config', '--get', 'init.defaultBranch')
  if (fromConfig && isBranch(root, fromConfig)) return { name: fromConfig, source: '`init.defaultBranch` names it' }
  for (const name of ['main', 'master']) {
    if (isBranch(root, name)) return { name, source: `neither \`origin/HEAD\` nor \`init.defaultBranch\` names one the repository has, and of \`main\` and \`master\` it has \`${name}\`` }
  }
  const startsOn = git(root, 'rev-list', '--all', '--max-count=1') === '' ? git(root, 'symbolic-ref', '--quiet', '--short', 'HEAD') : null
  if (startsOn) return { name: startsOn, source: `the repository has no commits yet, and \`${startsOn}\` is the branch it starts on` }
  if (fromConfig) return { name: fromConfig, source: '`init.defaultBranch` names it' }
  return { name: 'main', source: 'neither `origin/HEAD` nor `init.defaultBranch` names one, and the repository has no `main` or `master`' }
}

const MOVE_ELSEWHERE = 'move to the branch this work belongs on, then run it there: `git switch <branch>`, or `git switch -c <new-branch>` to start one. Name the directory in the command if it was not read.'
const LEAVE_IT = 'leave the default branch where it is and move a branch of its own instead. Work reaches the default branch through a pull request.'

/** Every git call on the line that would land work on the default branch of its repository. */
export function landsOnDefaultBranch(calls) {
  // A git alias that could not be read may land anything.
  const unread = calls.filter((call) => call.program === 'git' && call.unresolved).map((call) => aliasNotRead(call, RULE))
  const judged = calls.map((call) => ({ call, lands: call.program === 'git' && call.subcommand ? landing(call) : null }))
  // Git is asked nothing about a line that lands nothing.
  if (!judged.some(({ lands }) => lands)) return unread

  const remember = (cache, key, read) => {
    if (!cache.has(key)) cache.set(key, read())
    return cache.get(key)
  }
  const roots = new Map()
  const defaults = new Map()
  const rootOf = (dir) => remember(roots, dir, () => (existsSync(dir) ? git(dir, 'rev-parse', '--show-toplevel') : null))
  const defaultOf = (root) => remember(defaults, root, () => readDefaultBranch(root))
  const leftOn = new Map() // work tree → the branch an earlier command of this line leaves it on
  const moves = new Map() // work tree → every branch this line has left it on so far, in order, which is what `-` goes back through
  const moveCalls = new Map() // work tree → each of those moves, as `{ call, branch }`
  const current = new Map()
  const currentOf = (root) => remember(current, root, () => git(root, 'symbolic-ref', '--quiet', '--short', 'HEAD'))
  const landedIn = new Set() // work trees an earlier command of this line has already added to
  const findings = []

  for (const { call, lands } of judged) {
    if (call.program !== 'git' || !call.subcommand) continue
    try {
      judge(call, lands)
    } catch (error) {
      if (!(error instanceof GitSilent)) throw error
      // Git gave no answer, so where the work would land cannot be known, and it is refused rather than let through.
      if (lands) findings.push(gitNotAsked(call, error))
    }
  }
  return [...unread, ...findings]

  function judge(call, lands) {
    const root = rootOf(call.dir)
    if (!root) return
    if (call.subcommand === 'checkout' || call.subcommand === 'switch') {
      const moved = moves.get(root) ?? []
      const branch = branchAfter(call, root, () => previousBranch(call.dir, moved))
      if (branch !== null) {
        moves.set(root, [...moved, branch])
        moveCalls.set(root, [...(moveCalls.get(root) ?? []), { call, branch }])
        leftOn.set(root, branch)
      }
      return
    }
    if (!lands) return
    const { name, source } = defaultOf(root)

    if (lands.unknown) {
      findings.push({ rule: RULE, found: `${call.shown} (${lands.unknown}, so the harness cannot tell which ref it moves, and it may be \`${name}\`, the default branch of ${root})`, instead: 'name the ref in the command itself, as in `git update-ref refs/heads/<branch> <commit>`, and keep it to a branch of its own.' })
    } else if (lands.moves?.includes(name)) {
      findings.push({ rule: RULE, found: `${call.shown} (which moves \`${name}\`, the default branch of ${root}: ${source})`, instead: LEAVE_IT })
    } else if (lands.onCurrent) {
      const branch = leftOn.get(root) ?? currentOf(root) // where it lands when every move before it happened
      const failed = branch === name ? null : failedMoveLeavesOn(root, call, name) // a move before it that may not have happened, and would leave it on the default branch
      const first = !landedIn.has(root)
      landedIn.add(root)
      if (branch !== name && !failed) return
      if (call.subcommand === 'commit' && first && git(root, 'rev-list', '--all', '--max-count=1') === '') return // the repository's first commit
      const where = call.dirRead ? `in ${root}` : `the line moves to a directory it does not spell out, so the branch was read in ${root}`
      if (failed) {
        findings.push({ rule: RULE, found: `${call.shown} (${where}: it runs even if \`${failed.shown}\` before it fails, because the two are not joined by \`&&\`, and then it lands on \`${name}\`, the default branch there: ${source})`, instead: `join the move and this command with \`&&\`, as in \`${failed.shown} && …\`, so this runs only once the move has happened.` })
        return
      }
      // What is true of the repository: on the default branch now, or moved there by this line while it is still on another branch.
      const state = leftOn.has(root) ? `which an earlier command on this line moves to \`${name}\`` : `which is on \`${name}\``
      findings.push({ rule: RULE, found: `${call.shown} (${where}, ${state}), and \`${name}\` is the default branch there: ${source}`, instead: MOVE_ELSEWHERE })
    }
  }

  /**
   * The move whose failing would leave `call` on the branch `name`, or null.
   * Each move before it either happened for sure (`call.after` holds it: the
   * two are joined by `&&`), and then the repository is on its branch, or
   * may not have happened, and then the repository may be on its branch or
   * still where it was. Returns the call of the last move that may not have
   * happened, when `name` is among the branches the repository may be on.
   */
  function failedMoveLeavesOn(root, call, name) {
    let mayBeOn = new Set([currentOf(root)])
    let unsure = null
    for (const move of moveCalls.get(root) ?? []) {
      if (call.after.has(move.call.id)) {
        mayBeOn = new Set([move.branch])
        unsure = null
      } else {
        mayBeOn.add(move.branch)
        unsure = move.call
      }
    }
    return unsure && mayBeOn.has(name) ? unsure : null
  }
}

/** The finding for a command that needs git to be judged, when git gave no answer. */
function gitNotAsked(call, error) {
  return {
    rule: RULE,
    found: `${call.shown} (git could not be asked which branch ${call.dir} is on and which is its default branch: ${error.message})`,
    instead: 'ask again once git answers. If git keeps failing, tell the person: the harness cannot tell which branch this would land on.',
  }
}
