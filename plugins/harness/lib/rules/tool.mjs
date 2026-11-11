/**
 * The rules about a command an agent asks to run.
 *
 * Each check is handed the git and gh calls of one Bash command line, as
 * `command.mjs` reads them, and returns a finding for every call that breaks
 * its rule. A check knows nothing about modes or wording: whether a finding
 * refuses, warns or is dropped is decided afterwards.
 *
 * @typedef {object} Finding
 * @property {string} rule     the rule's name in the catalog
 * @property {string} found    what broke it, as the agent wrote it
 * @property {string} instead  what to do instead, as the end of the sentence "Instead: …"
 */

import { existsSync } from 'node:fs'
import { ask as git, GitSilent } from './ask.mjs'
import { commitOptions, meansUpdate } from './git-options.mjs'

/**
 * Whether git reads a long option of `git add` as `--all`. Git takes a long
 * option cut short as far as it still names one option only, and
 * `--no-ignore-removal` is its other name for `--all` (git 2.50: `--a` and
 * `--no-ignore-r` are taken, `--no-ignore-` is refused as ambiguous).
 */
function meansAll(option) {
  const name = option.slice(2)
  return option.startsWith('--') && ((name.length >= 1 && 'all'.startsWith(name)) || (name.length >= 'no-ignore-r'.length && 'no-ignore-removal'.startsWith(name)))
}

/**
 * A path that names every file below the directory it is given in: a dot (and
 * the same place written `./` or `./.`), or a bare `*` or `**`, which the
 * shell or git expands to everything there. Quoted or not, the files staged
 * are the same. `*.md` and `src/*` name some files, and are not this.
 */
const NAMES_EVERYTHING = /^\.(?:\/\.?)*$|^(?:\.\/)*\*\*?$/

/**
 * Whether the words after `git add` stage files nobody named: a path that
 * names everything, `-A` or `--all`, or `-u` or `--update` (every tracked
 * change), under any name git gives them. `git add` has no short option that
 * takes a value, so every letter of a cluster is an option of its own.
 */
function stagesEverything(args) {
  let onlyPaths = false // after `--` every word is a path, whatever it looks like
  for (const { text, exact } of args) {
    if (!exact) continue // made at run time: not known to be any of these
    if (!onlyPaths && text === '--') onlyPaths = true
    else if (!onlyPaths && (meansAll(text) || meansUpdate(text) || /^-[A-Za-z]*[Au][A-Za-z]*$/.test(text))) return true
    else if (NAMES_EVERYTHING.test(text)) return true
  }
  return false
}

/**
 * `git add .`, `git add -A`, `git add --all`, `git add -u`, `git add *`, the
 * same through `git stage`, which is the same command, and `git commit -a`,
 * which stages every tracked change before it commits. A `git commit` that
 * only shows what it would do (`--dry-run`, `-h`, `--help`) stages nothing.
 */
function addAll(calls) {
  const findings = []
  for (const call of calls) {
    if (call.program !== 'git') continue
    if ((call.subcommand === 'add' || call.subcommand === 'stage') && stagesEverything(call.args.slice(1))) {
      findings.push({ rule: 'git-add-all', found: call.shown, instead: 'add each file by its path, as in `git add path/to/file`.' })
    } else if (call.subcommand === 'commit') {
      const asked = commitOptions(call.args.slice(1))
      if (asked.all && !asked.dryRun && !asked.help) {
        findings.push({ rule: 'git-add-all', found: call.shown, instead: 'add each file by its path, then commit without `-a`: `git add path/to/file && git commit -m "…"`.' })
      }
    }
  }
  return findings
}

const PROTECTED_BRANCH = 'main'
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
 * known, in which case a later commit is judged by the branch the repository
 * is on now. `previous` answers what `-` means at this point of the line.
 */
function branchAfter(call, root, previous) {
  const args = call.args.slice(1)
  const dashes = args.findIndex((arg) => arg.exact && arg.text === '--')
  const before = dashes === -1 ? args : args.slice(0, dashes)
  const pathsFollow = dashes !== -1 && args.length > dashes + 1 // `git checkout <tree> -- <paths>` restores files and moves nowhere

  // A move git will refuse leaves the commit after it where it was. Git refuses to make a branch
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
 * `git commit` that would land on `main`.
 *
 * The whole line is judged before any of it runs, so the branch is the one an
 * earlier `checkout` or `switch` on the same line leaves the repository on,
 * and otherwise the one it is on now. A directory that is not in a repository,
 * or does not exist yet, has no branch to be on.
 */
function commitOnMain(calls) {
  if (!calls.some((call) => call.program === 'git' && call.subcommand === 'commit')) return []

  const roots = new Map()
  const rootOf = (dir) => {
    if (!roots.has(dir)) roots.set(dir, existsSync(dir) ? git(dir, 'rev-parse', '--show-toplevel') : null)
    return roots.get(dir)
  }
  const leftOn = new Map() // work tree → the branch an earlier command of this line leaves it on
  const moves = new Map() // work tree → every branch this line has left it on so far, in order, which is what `-` goes back through
  const findings = []

  for (const call of calls) {
    if (call.program !== 'git' || !call.subcommand) continue
    try {
      judgeCall(call)
    } catch (error) {
      if (!(error instanceof GitSilent)) throw error
      // Git gave no answer, so where the work would land cannot be known, and it is refused rather than let through.
      if (call.subcommand === 'commit') findings.push(gitNotAsked(call, error))
    }
  }
  return findings

  function judgeCall(call) {
    const root = rootOf(call.dir)
    if (!root) return
    if (call.subcommand === 'checkout' || call.subcommand === 'switch') {
      const moved = moves.get(root) ?? []
      const branch = branchAfter(call, root, () => previousBranch(call.dir, moved))
      if (branch !== null) {
        moves.set(root, [...moved, branch])
        leftOn.set(root, branch)
      }
    } else if (call.subcommand === 'commit') {
      const branch = leftOn.get(root) ?? git(call.dir, 'symbolic-ref', '--quiet', '--short', 'HEAD')
      if (branch !== PROTECTED_BRANCH) return
      // What is true of the repository: on `main` now, or moved there by this line while it is still on another branch.
      const state = leftOn.has(root) ? `which an earlier command on this line moves to \`${PROTECTED_BRANCH}\`` : `which is on \`${PROTECTED_BRANCH}\``
      const where = call.dirRead ? `in ${root}, ${state}` : `the line moves to a directory it does not spell out, so the branch was read in ${root}, ${state}`
      findings.push({
        rule: 'commit-on-main',
        found: `${call.shown} (${where})`,
        instead: 'move to the branch this work belongs on, then commit: `git switch <branch>`, or `git switch -c <new-branch>` to start one. Name the directory in the command if it was not read.',
      })
    }
  }
}

/** The finding for a command that needs git to be judged, when git gave no answer. */
function gitNotAsked(call, error) {
  return {
    rule: 'commit-on-main',
    found: `${call.shown} (git could not be asked which branch ${call.dir} is on: ${error.message})`,
    instead: 'ask again once git answers. If git keeps failing, tell the person: the harness cannot tell which branch this would land on.',
  }
}

/**
 * The flags of `gh pr merge` that take a value (gh 2.95 manual). The word
 * after one is its value, so `--subject "--squash"` asks for no squash.
 */
const GH_VALUE_FLAGS = new Set(['--author-email', '--body', '--body-file', '--match-head-commit', '--subject', '--repo'])
const GH_VALUE_LETTERS = 'AbFtR'
/** What gh reads as "off" after a flag's `=`. */
const OFF = new Set(['false', 'False', 'FALSE', 'f', 'F', '0'])

/** Whether the words after `gh` are `pr merge` with `--squash`, `--rebase`, `-s` or `-r` switched on. */
function squashesOrRebases(args) {
  const named = [] // the words that are neither flags nor the value of one
  const flags = new Set()
  for (let i = 0; i < args.length; i += 1) {
    const { text } = args[i]
    if (text.startsWith('--')) {
      const [name, value] = text.split(/=(.*)/s, 2)
      if (value === undefined && GH_VALUE_FLAGS.has(name)) i += 1
      else if (!OFF.has(value)) flags.add(name)
    } else if (/^-[A-Za-z]/.test(text)) {
      // Short flags may be run together; one that takes a value ends the run.
      for (let k = 1; k < text.length; k += 1) {
        if (GH_VALUE_LETTERS.includes(text[k])) {
          if (k === text.length - 1) i += 1
          break
        }
        flags.add(`-${text[k]}`)
      }
    } else {
      named.push(text)
    }
  }
  return named[0] === 'pr' && named[1] === 'merge' && ['--squash', '-s', '--rebase', '-r'].some((flag) => flags.has(flag))
}

/** `gh pr merge` with `--squash` or `--rebase`. A merge with `--merge`, or with no method named, is not this rule's business. */
function squashOrRebase(calls) {
  return calls
    .filter((call) => call.program === 'gh' && squashesOrRebases(call.args))
    .map((call) => ({ rule: 'pr-squash-or-rebase', found: call.shown, instead: 'if this pull request is to be merged, the only method allowed is a merge commit: `--merge`.' }))
}

/** Every check made on a Bash command line, in the order their findings are reported. */
export const TOOL_CHECKS = [addAll, commitOnMain, squashOrRebase]
