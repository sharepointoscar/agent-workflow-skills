/**
 * The gates about git: a push that would land on the default branch, a push
 * that overwrites what a remote has, and a hard reset of the default branch.
 * A push is `git push`, and the two other commands of git that end in one:
 * `git send-pack`, which `git push` is built on, and `git subtree push`.
 *
 * What a clone holds of its remote is only as good as where the remote
 * points. In a repository that lists production commands, the commands that
 * change that are held under a gate of their own, `remote-repoint`: see
 * `repoints`. What a branch is set to track is not among them, because
 * nothing here is judged by it.
 *
 * `git push --dry-run`, or `-n`, sends nothing and is not a push here, unless
 * `--no-dry-run` takes it back or a word of the push is made when the line
 * runs. A command asked for its help (`git push --help`) runs nothing.
 *
 * A push is judged where it would land, before any of the line runs. That
 * takes three things the words alone do not give: the repository's default
 * branch, the branch the repository will be on when the push runs, which an
 * earlier `checkout` or `switch` on the same line may change, and git's own
 * settings for a push that names no branch. All three are asked of git, and
 * a push whose landing place cannot be worked out is held for a person rather
 * than let through.
 *
 * The default branch is the one `origin` names (`refs/remotes/origin/HEAD`,
 * which `git clone` records). A repository with no such record has `main` and
 * `master` both treated as the default, with `init.defaultBranch` when set.
 * That record is what every gate here protects by, so the commands of git
 * that rewrite or remove it are refused under the push gate: see
 * `rewritesDefault` and `forgetsDefault`. The file behind the record is not
 * watched.
 *
 * Whether a push would move the default branch, and whether a branch is level
 * with its upstream, are read from `refs/remotes/<remote>/<branch>`: what the
 * clone remembers of its remote. A fetch from the remote writes that, and so
 * does a push to it. The commands that write it by hand are refused under the
 * push gate too: see `forgesRemote`.
 */

import { existsSync } from 'node:fs'
import { git } from '../git.mjs'
import { mayBe, step, typedStart } from './commands.mjs'
import { Unsure, found, judged, unjudged } from './finding.mjs'

/** The options git takes before its command whose next word is their value. */
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix'])
/** Variables that point git at a repository or at settings the line does not show. */
const HIDES_THE_REPOSITORY = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_NAMESPACE', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM']
/** Variables that hand git settings the line does not show. */
const SETTINGS_FROM = ['GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM']
/** Stands for a branch the line moves to without spelling it out. */
export const UNKNOWN = Symbol('a branch the line does not spell out')
/** Stands for "on no branch" where a branch name is expected. */
const DETACHED = ''
const FALLBACK_DEFAULTS = ['main', 'master']
const REMOTE_NAME = /^[A-Za-z0-9_][\w.-]*$/

/**
 * @typedef {object} GitCall
 * @property {import('./commands.mjs').Command} command
 * @property {string | null} subcommand  git's command word (`push`, `reset`) when it is literal; otherwise `null`
 * @property {boolean} made      true when the command word is there and is made when the line runs, as in `git "$COMMAND"`
 * @property {import('../rules/shell.mjs').Word[]} args  every word after the command word
 * @property {string} dir       the directory it works in, after any `-C`
 * @property {boolean} dirRead  false when that directory, or the repository git is pointed at, is not spelled out on the line
 * @property {string[]} stood  the directories the line stood in before: where git runs instead when a `cd` on the way to `dir` fails
 * @property {string[]} config  the `-c name=value` settings typed on the line, as arguments to hand back to git
 * @property {boolean} settingsHidden  true when git is handed settings the line does not show: `-c` with a value made when the line runs, `--config-env`, or a `GIT_CONFIG_…` variable
 * @property {string} shown
 */

/**
 * A `git` command as the gates need it: the options git takes before its
 * command are read, not set aside. `-C` moves it, `-c` changes the settings a
 * push is judged by, and `--git-dir` or `GIT_DIR` point it somewhere the line
 * does not show.
 * @returns {GitCall}
 */
export function gitCall(command) {
  const { words } = command
  let at = { dir: command.dir, dirRead: command.dirRead }
  const config = []
  let hidden = HIDES_THE_REPOSITORY.some((name) => command.env.has(name))
  let settingsHidden = SETTINGS_FROM.some((name) => command.env.has(name) || command.set.has(name))
  let i = 1
  while (words[i]?.text.startsWith('-')) {
    const option = words[i].text
    const value = words[i + 1]
    if ((option === '-c' && !value?.exact) || /^--config-env(?:=|$)/.test(option)) settingsHidden = true
    if (option === '-C' && value) at = step(at, value)
    else if (option === '-c' && value?.exact) config.push('-c', value.text)
    else if (option === '-c' || /^--(?:git-dir|work-tree|namespace|config-env)(?:=|$)/.test(option)) hidden = true
    i += GIT_OPTIONS_WITH_VALUE.has(option) ? 2 : 1
  }
  const word = words[i]
  const stood = at.dir === command.dir ? command.stood : [...command.stood, command.dir]
  return { command, subcommand: word?.exact ? word.text : null, made: Boolean(word && !word.exact), args: words.slice(i + 1), dir: at.dir, dirRead: at.dirRead && !hidden, stood, config, settingsHidden, shown: command.shown }
}

/**
 * What is known about the repositories one line touches: asked of git once
 * each, and changed as the commands of the line would change it, so that a
 * later command is judged by the state it would find.
 */
export class Repos {
  #roots = new Map()
  #left = new Map()
  /** True once a command changed a repository the line does not name: nothing can be assumed of any after that. */
  lost = false
  /** True once a command repointed a remote of a repository the line does not name, or of every repository at once (`git config --global`). */
  repointed = false

  /** The top of the work tree `dir` is in, or `null` when it is in none or does not exist yet. Throws when git gives no answer. */
  rootOf(dir) {
    if (!this.#roots.has(dir)) this.#roots.set(dir, existsSync(dir) ? git(dir, 'rev-parse', '--show-toplevel') : null)
    return this.#roots.get(dir)
  }

  /**
   * What the line has done so far to the repository at `root`: the `branch`
   * it moved to, whether a command `disturbed` it in a way that is not
   * followed, whether a command `cleaned` its tree of changes, the branches
   * it `stays` on instead if a move on the line fails, and whether a command
   * `repointed` one of its remotes.
   */
  left(root) {
    if (!this.#left.has(root)) this.#left.set(root, { branch: null, disturbed: false, cleaned: false, stays: new Set(), repointed: false })
    return this.#left.get(root)
  }

  /**
   * A branch among `names` that the repository at `root` is left on if a
   * `checkout` or `switch` earlier on the line fails, or `null`. The line is
   * judged before it runs, and how its commands are joined is not read, so a
   * command after a move that may fail may run where the line started.
   */
  staysOn(root, names) {
    return [...this.left(root).stays].find((name) => names.has(name)) ?? null
  }

  /**
   * The branch a command would find the repository at `root` on: the one an
   * earlier command of the line leaves it on, otherwise the one it is on now.
   * `''` on a detached HEAD, `UNKNOWN` when the line moved it and did not say where.
   */
  branchAt(root) {
    if (this.lost) return UNKNOWN
    return this.left(root).branch ?? checkedOut(root)
  }
}

/** Where git keeps branches. A ref anywhere else is not a branch, whatever its name. */
const BRANCHES = 'refs/heads/'

/**
 * The branch the repository at `root` is on now, or `DETACHED`.
 *
 * It is read from the full name of the ref HEAD is on, never from the short
 * one. Git shortens `refs/main` to `main` as well, so a checkout whose HEAD
 * is on that ref would pass for one on the branch `main` while its files are
 * another commit's. And it shortens `refs/heads/main` to `heads/main` once a
 * tag is called `main`, which would take a checkout on the default branch
 * off it. HEAD on a ref that is not a branch is on no branch.
 */
function checkedOut(root) {
  const ref = git(root, 'symbolic-ref', '--quiet', 'HEAD')
  return ref?.startsWith(BRANCHES) ? ref.slice(BRANCHES.length) : DETACHED
}

/**
 * The names the default branch of the repository at `root` may go by, for a
 * push to `remote`: the one that remote names, then the one `origin` names,
 * and with no record of either, `main`, `master` and `init.defaultBranch`.
 */
export function defaultBranches(root, remote = 'origin') {
  for (const name of new Set([remote, 'origin'])) {
    if (!root || !name || !REMOTE_NAME.test(name)) continue
    const head = git(root, 'symbolic-ref', '--quiet', '--short', `refs/remotes/${name}/HEAD`)
    if (head?.startsWith(`${name}/`)) return new Set([head.slice(name.length + 1)])
  }
  // Neither has a record: one kept under another remote's name still says which branch is the default, as after `git remote rename`.
  const recorded = recordedDefaults(root)
  return recorded.size ? new Set(recorded.values()) : unrecordedDefaults(root)
}

/** The branches taken to be the default where no remote records one. */
function unrecordedDefaults(root) {
  const configured = root ? git(root, 'config', '--get', 'init.defaultBranch') : null
  return new Set([...FALLBACK_DEFAULTS, ...(configured ? [configured] : [])])
}

/** The default branch each remote of the repository at `root` records, by the remote's name. */
function recordedDefaults(root) {
  const recorded = new Map()
  const listed = root ? git(root, 'for-each-ref', '--format=%(refname) %(symref)', 'refs/remotes/*/HEAD') : null
  for (const row of (listed ?? '').split('\n')) {
    const [ref, target] = row.split(' ')
    const name = /^refs\/remotes\/([^/]+)\/HEAD$/.exec(ref ?? '')?.[1]
    if (name && target?.startsWith(`refs/remotes/${name}/`)) recorded.set(name, target.slice(`refs/remotes/${name}/`.length))
  }
  return recorded
}

/**
 * The refs that hold what the remotes of the repository at `root` have as
 * its default branch `branch`: the ones a branch has to be level with to be
 * level with the default. That is `origin`'s copy when `origin` records the
 * branch as its default, otherwise the copy of every remote that does, and
 * with no record at all, the copy of every remote that has the branch. The
 * upstream a branch is set to track is not asked: it is a setting anyone can
 * change, and says nothing of what the default branch holds.
 */
export function copiesOnRemotes(root, branch) {
  const recorded = recordedDefaults(root)
  const holders = recorded.get('origin') === branch ? ['origin'] : [...recorded].filter(([, name]) => name === branch).map(([remote]) => remote)
  if (holders.length) return holders.map((remote) => `refs/remotes/${remote}/${branch}`)
  return (git(root, 'for-each-ref', '--format=%(refname)', `refs/remotes/*/${branch}`) ?? '').split('\n').filter(Boolean)
}

const quoted = (names) => [...names].map((name) => `\`${name}\``).join(' or ')

/* What a line leaves behind. */

/** The commands of git that change neither the branch a repository is on nor what is checked out. */
const READS = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'rev-list', 'describe', 'ls-files', 'ls-remote', 'ls-tree', 'cat-file', 'merge-base', 'blame', 'grep', 'shortlog', 'name-rev', 'for-each-ref', 'show-ref', 'show-branch', 'var', 'version', 'help', 'tag', 'remote'])
/** The options that make a branch and move to it, and those that do so even when it exists. */
const MAKES_BRANCH = { checkout: ['-b', '--orphan'], switch: ['-c', '--create', '--orphan'] }
const REMAKES_BRANCH = { checkout: ['-B'], switch: ['-C', '--force-create'] }

const refExists = (root, ref) => git(root, 'show-ref', '--verify', '--quiet', ref) !== null
/** The commands of git after which the tree holds no changes to tracked files, or none that a move would trip on. */
const CLEANS = new Set(['stash', 'commit', 'restore', 'reset'])
const FORCES_THE_MOVE = /^(?:-f|--force|--discard-changes|-m|--merge)$/

/** Whether the branch `name` is checked out in another worktree of the repository at `root`, where git refuses to check it out a second time. */
function checkedOutElsewhere(root, name) {
  let path = null
  for (const line of (git(root, 'worktree', 'list', '--porcelain') ?? '').split('\n')) {
    if (line.startsWith('worktree ')) path = line.slice('worktree '.length)
    else if (line === `branch refs/heads/${name}` && path !== root) return true
  }
  return false
}

/**
 * Whether a move to a branch that exists may fail and leave the repository
 * where it was: the tree holds changes to tracked files, which git will not
 * carry over a file that differs between the two branches, and nothing on
 * the line forces the move or puts the changes away first.
 */
function mayNotMove(call, root, state) {
  if (state.cleaned || call.args.some((arg) => FORCES_THE_MOVE.test(arg.text))) return false
  if (call.args.some((arg) => [...MAKES_BRANCH[call.subcommand], ...REMAKES_BRANCH[call.subcommand]].includes(arg.text))) return false
  return git(root, 'status', '--porcelain=v1', '--untracked-files=no') !== ''
}
const hasRemoteBranch = (root, name) => (git(root, 'for-each-ref', '--format=%(refname)', `refs/remotes/*/${name}`) ?? '') !== ''

/**
 * The branch a `git checkout` or `git switch` leaves its repository on:
 * a name, `''` for a detached HEAD, `UNKNOWN` when the line names the branch
 * only at run time, and `null` when the branch stays as it is.
 */
function branchAfter(call, root) {
  const dashes = call.args.findIndex((arg) => arg.exact && arg.text === '--')
  const before = dashes === -1 ? call.args : call.args.slice(0, dashes)

  for (const [i, { text }] of before.entries()) {
    const name = before[i + 1]
    const makes = MAKES_BRANCH[call.subcommand].includes(text)
    if (!makes && !REMAKES_BRANCH[call.subcommand].includes(text)) continue
    if (!name?.exact) return UNKNOWN
    // Making a branch that already exists fails, and so does remaking one another worktree has checked out. The commands after it find the repository where it was.
    if (makes ? refExists(root, `refs/heads/${name.text}`) : checkedOutElsewhere(root, name.text)) return null
    return name.text
  }
  if (before.some((arg) => arg.text === '--detach' || (call.subcommand === 'switch' && arg.text === '-d'))) return DETACHED

  // Moving to a branch: the line names one thing, and it is a branch here or on a remote.
  // A file to restore or a commit to look at leaves the branch name as it was or detaches, neither of which is the default branch.
  const named = before.filter((arg) => !arg.text.startsWith('-') || arg.text === '-')
  if (named.length !== 1 || (dashes !== -1 && call.args.length > dashes + 1)) return named.some((arg) => !arg.exact) ? UNKNOWN : null
  const [to] = named
  if (!to.exact || to.text === '-') return UNKNOWN // `git switch -` goes back to wherever it was before
  // A branch another worktree has checked out is not checked out a second time, unless the line says to.
  if (refExists(root, `refs/heads/${to.text}`)) return before.some((arg) => arg.text === '--ignore-other-worktrees') || !checkedOutElsewhere(root, to.text) ? to.text : null
  if (hasRemoteBranch(root, to.text)) return to.text
  // `git checkout --track origin/main` makes a local `main`.
  const tracked = /^[^/]+\/(.+)$/.exec(to.text)?.[1]
  if (tracked && before.some((arg) => /^(?:-t|--track)(?:=|$)/.test(arg.text)) && refExists(root, `refs/remotes/${to.text}`)) return tracked
  return null
}

/**
 * Record what a git command leaves behind for the commands after it on the
 * same line. Never throws: when git cannot say which repository a command
 * changed, everything after it is treated as unknown.
 */
export function settle(call, repos) {
  const { subcommand } = call
  if (subcommand === null ? !call.made : READS.has(subcommand)) return // `git --version` has no command, and a read changes nothing
  let root
  try {
    root = call.dirRead ? repos.rootOf(call.dir) : undefined
  } catch {
    root = undefined
  }
  if (root === undefined) {
    repos.lost = true
    return
  }
  if (root === null) return

  const state = repos.left(root)
  try {
    if (subcommand === 'checkout' || subcommand === 'switch') {
      const from = repos.branchAt(root)
      const branch = branchAfter(call, root)
      if (branch === null) return
      if (typeof from === 'string' && from !== branch && mayNotMove(call, root, state)) state.stays.add(from)
      state.branch = branch
      return
    }
  } catch {
    state.branch = UNKNOWN
    return
  }
  if (CLEANS.has(subcommand)) state.cleaned = true
  state.disturbed = true
  const named = call.args.filter((arg) => !arg.text.startsWith('-'))
  const renames = subcommand === 'branch' && call.args.some((arg) => /^(?:-[mMcC]|--move|--copy)$/.test(arg.text))
  // Each of these can leave the repository on a branch of another name without a checkout.
  if (subcommand === null || renames || subcommand === 'bisect' || (subcommand === 'symbolic-ref' && named.length > 1) || (subcommand === 'rebase' && named.length > 1)) state.branch = UNKNOWN
}

/* git push */

/** The long options of `git push`. git takes any beginning of a name that fits one of them only. */
const PUSH_OPTIONS = ['--all', '--branches', '--mirror', '--delete', '--tags', '--follow-tags', '--dry-run', '--porcelain', '--force', '--force-with-lease', '--force-if-includes', '--repo', '--set-upstream', '--thin', '--receive-pack', '--exec', '--atomic', '--push-option', '--signed', '--prune', '--no-verify', '--verify', '--progress', '--quiet', '--verbose', '--recurse-submodules', '--ipv4', '--ipv6']
const PUSH_OPTIONS_WITH_VALUE = new Set(['--repo', '--receive-pack', '--exec', '--push-option', '--recurse-submodules'])

/** The long option of `git push` that `typed` names, with every way of forcing read as `--force`; `null` when it names none. */
function pushOption(typed) {
  const fits = PUSH_OPTIONS.includes(typed) ? [typed] : PUSH_OPTIONS.filter((option) => option.startsWith(typed))
  if (fits.length && fits.every((option) => option.startsWith('--force'))) return '--force'
  return fits.length === 1 ? fits[0] : null
}

/**
 * The words after `git push`, sorted: what it forces, whether it pushes every
 * branch, whether it is a dry run (`--dry-run`, `-n`), and the repository and
 * refspecs it names. `unread` is true when a
 * word is made at run time, so that the rest cannot be trusted to be all.
 * `matching` is for the commands that push every branch both sides have when
 * none is named: see `sendPack`.
 */
export function readPush(args) {
  const push = { force: false, everything: false, matching: false, tags: false, deletes: false, dry: false, repository: null, refspecs: [], unread: false }
  const named = []
  let onlyNamed = false
  let takenBack = false
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i]
    const { text } = word
    if (!word.exact) push.unread = true
    if (onlyNamed || !text.startsWith('-')) {
      named.push(word)
    } else if (text === '--') {
      onlyNamed = true
    } else if (text.startsWith('--')) {
      const equals = text.indexOf('=')
      const option = pushOption(equals === -1 ? text : text.slice(0, equals))
      if (option === '--dry-run' && equals === -1) push.dry = true
      if (text.startsWith('--no-d')) takenBack = true // `--no-dry-run`, under any beginning of the name
      if (option === '--force' || option === '--mirror') push.force = true
      if (option === '--all' || option === '--branches' || option === '--mirror') push.everything = true
      if (option === '--tags') push.tags = true
      if (option === '--delete') push.deletes = true
      if (PUSH_OPTIONS_WITH_VALUE.has(option)) {
        const value = equals === -1 ? args[(i += 1)] : { text: text.slice(equals + 1), exact: word.exact }
        if (value && !value.exact) push.unread = true
        if (option === '--repo' && value) push.repository = value
      }
    } else {
      // Short options may be run together; `-o` takes the rest of the word, or the next word, as its value.
      for (let k = 1; k < text.length; k += 1) {
        if (text[k] === 'f') push.force = true
        if (text[k] === 'd') push.deletes = true
        if (text[k] === 'n') push.dry = true
        if (text[k] === 'o') {
          if (k === text.length - 1) i += 1
          break
        }
      }
    }
  }
  // A dry run is one for certain only when nothing takes it back and no word is left to be made when the line runs.
  push.dry = push.dry && !takenBack && !push.unread
  if (named.length) push.repository = named[0]
  push.refspecs = named.slice(1)
  if (push.refspecs.some((refspec) => refspec.text.startsWith('+'))) push.force = true
  return push
}

/** The branch a refspec's destination names, or `null` when it names something that is not a branch (a tag, a Gerrit ref). */
function branchOf(destination) {
  const name = destination.replace(/^refs\/heads\//, '').replace(/^heads\//, '')
  return name.startsWith('refs/') ? null : name
}

/** Whether a destination written with a `*` takes in the branch `name`. */
function patternCovers(pattern, name) {
  const [head, tail = ''] = pattern.split('*')
  const full = `refs/heads/${name}`
  return [name, full].some((candidate) => candidate.startsWith(head) && candidate.endsWith(tail) && candidate.length >= head.length + tail.length)
}

/**
 * Which default branch `call`, a `git push`, would land on: its name, or
 * `null` when it lands on none. Throws `Unsure` when that cannot be worked
 * out from the line and the repository.
 */
function landsOnDefault(call, push, repos) {
  const unread = () => new Unsure('part of the push is made when the line runs, so the branch it lands on cannot be read.')
  const root = existsSync(call.dir) ? repos.rootOf(call.dir) : null
  const settled = call.dirRead && root !== null
  const setting = (...names) => (root ? git(root, ...call.config, 'config', '--get', ...names) : null) || null

  const current = () => {
    if (!settled) throw new Unsure('it names no branch, and the repository it runs in is not spelled out on the line, so the branch it pushes cannot be read.')
    const branch = repos.branchAt(root)
    if (branch === UNKNOWN) throw new Unsure('it names no branch, and an earlier command on the line moves the repository to a branch the line does not spell out.')
    return branch
  }
  const remoteOf = (branch) => push.repository?.text || (branch ? setting(`branch.${branch}.pushRemote`) : null) || setting('remote.pushDefault') || (branch ? setting(`branch.${branch}.remote`) : null) || 'origin'
  const protectedFor = (remote) => {
    const names = defaultBranches(root, remote)
    // Somewhere the line does not spell out may be another repository: its default branch is not known, so the usual names count too.
    if (!settled) for (const name of FALLBACK_DEFAULTS) names.add(name)
    // A directory that is not there yet: unless an earlier command makes it, the push runs where the line stood before.
    if (!existsSync(call.dir)) {
      for (const dir of call.stood) {
        const before = existsSync(dir) ? repos.rootOf(dir) : null
        if (before) for (const name of defaultBranches(before, remote)) names.add(name)
      }
    }
    return names
  }
  /** Whether pushing every branch would change the default one: it exists here and is not where the remote's is. */
  const wouldMove = (remote, name) => {
    if (!settled) throw new Unsure('it pushes every branch, and the repository it runs in is not spelled out on the line, so whether the default branch is among them cannot be read.')
    const here = git(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${name}`)
    if (here === null) return false
    return !REMOTE_NAME.test(remote) || here !== git(root, 'rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${name}`)
  }
  const everyBranch = (remote, names) => [...names].find((name) => wouldMove(remote, name)) ?? null
  /** `branch`, unless an earlier move on the line may fail and leave the repository on one of `names` instead: then nothing is known. */
  const orStays = (branch, names) => {
    const stays = names.has(branch) ? null : repos.staysOn(root, names)
    if (stays !== null) throw new Unsure(`it pushes the branch the repository is on, and an earlier \`git checkout\` or \`git switch\` on the line may not succeed while the tree holds changes, which would leave the repository on \`${stays}\`, its default branch.`)
    return branch
  }
  const ownRefspec = (remote) => Boolean(root && REMOTE_NAME.test(remote) && git(root, ...call.config, 'config', '--get-all', `remote.${remote}.push`))

  if (push.refspecs.length) {
    const remote = remoteOf(null)
    const names = protectedFor(remote)
    for (let i = 0; i < push.refspecs.length; i += 1) {
      // What is typed in full is read whatever the rest turns out to be: a refspec that names the default branch lands there.
      if (!push.refspecs[i].exact) continue
      const spec = push.refspecs[i].text.replace(/^\+/, '')
      if (spec === 'tag' && !push.deletes) {
        i += 1 // `tag <name>` pushes a tag
        continue
      }
      const colon = spec.indexOf(':')
      let destination = colon === -1 ? spec : spec.slice(colon + 1)
      if (colon === -1 && !push.deletes) {
        if (spec === 'HEAD' || spec === '@') destination = orStays(current(), names)
        // With a push refspec set for the remote, a branch named alone goes where that setting sends it.
        else if (ownRefspec(remote)) throw new Unsure(`the remote \`${remote}\` has a push refspec of its own in git's settings, so where \`${spec}\` lands cannot be read from the line.`)
      }
      // `:` alone, or `+:`, is git's "matching" refspec: every branch that both sides have.
      if (spec === ':') {
        const matched = everyBranch(remote, names)
        if (matched) return matched
        continue
      }
      if (!destination) continue
      if (destination.includes('*')) {
        const covered = [...names].find((name) => patternCovers(destination, name) && wouldMove(remote, name))
        if (covered) return covered
        continue
      }
      const branch = branchOf(destination)
      if (branch !== null && names.has(branch)) return branch
    }
    if (push.unread) throw unread()
    return null
  }
  if (push.unread) throw unread()

  if (push.everything || push.matching) {
    const remote = remoteOf(null)
    return everyBranch(remote, protectedFor(remote))
  }
  if (push.tags) return null // `--tags` with no branch named pushes tags and nothing else

  // No branch named: git decides from the branch the repository is on and from `push.default`.
  const branch = current()
  if (branch === DETACHED) return null
  const remote = remoteOf(branch)
  const names = protectedFor(remote)
  if (ownRefspec(remote)) throw new Unsure(`the remote \`${remote}\` has a push refspec of its own in git's settings, so where this push lands cannot be read from the line.`)
  const mode = setting('push.default') ?? 'simple'
  if (mode === 'nothing') return null
  if (mode === 'matching') return everyBranch(remote, names)
  if (mode === 'upstream' || mode === 'tracking') {
    const upstream = setting(`branch.${branch}.merge`)
    const to = upstream ? branchOf(upstream) : null
    return to !== null && names.has(to) ? to : orStays(null, names)
  }
  return names.has(branch) ? branch : orStays(null, names)
}

/** A push that would land on the default branch. */
function pushToDefault(call, push, repos) {
  return judged('push-default-branch', call, () => {
    const branch = landsOnDefault(call, push, repos)
    if (branch === null) return []
    const root = existsSync(call.dir) ? repos.rootOf(call.dir) : null
    const where = call.dirRead && root ? `the default branch of ${root}` : `the default branch is taken to be ${quoted(FALLBACK_DEFAULTS)}, because the repository it runs in is not spelled out on the line`
    return found('push-default-branch', call, `lands on \`${branch}\`: ${where}`)
  })
}

/** A push that overwrites what the remote has. Read off the words alone. */
function forcePush(call, push) {
  return push.force ? found('force-push', call) : []
}

/**
 * `git send-pack`, the command `git push` is built on, read as the push it
 * is: `git send-pack [options] <repository> [<ref>…]`. With no ref and no
 * `--all` it pushes every branch both sides have, and with `--stdin` the
 * refs come from its input, where the line does not show them.
 */
function sendPack(call) {
  const push = readPush(call.args)
  if (call.args.some((arg) => typedStart(arg) === '--stdin')) push.unread = true
  if (!push.refspecs.length && !push.everything) push.matching = true
  return push
}

/** The options of `git subtree` whose next word is their value. */
const SUBTREE_OPTIONS_WITH_VALUE = new Set(['-P', '--prefix', '-m', '--message', '-b', '--branch', '--onto', '--annotate'])

/**
 * `git subtree push --prefix=<dir> <repository> <refspec>` as the push it
 * ends in. `null` for the other things `git subtree` does (`add`, `merge`,
 * `split`, `pull`), which push nothing.
 */
function subtreePush(call) {
  const named = []
  for (let i = 0; i < call.args.length; i += 1) {
    const word = call.args[i]
    if (!typedStart(word).startsWith('-')) named.push(word)
    else if (word.exact && SUBTREE_OPTIONS_WITH_VALUE.has(word.text)) i += 1
  }
  const [action, repository = null, ...refspecs] = named
  if (!action || !mayBe(action, ['push'])) return null
  const push = readPush([])
  return { ...push, repository, refspecs, unread: named.some((word) => !word.exact), force: refspecs.some((refspec) => refspec.text.startsWith('+')) }
}

/* The record of the default branch */

/** Where git keeps the default branch a remote names. */
const DEFAULT_RECORD = /^refs\/remotes\/[^/]+\/HEAD$/

/**
 * Whether `call` would rewrite or remove the record of a remote's default
 * branch: `git remote set-head <remote> <branch>` or `-d`, and `git
 * symbolic-ref` or `git update-ref` given that record to change. Reading the
 * record, and `git remote set-head <remote> --auto`, which asks the remote
 * what the record should be, are not that.
 */
function rewritesDefault(call) {
  const named = call.args.filter((arg) => !typedStart(arg).startsWith('-'))
  const flagged = (...flags) => call.args.some((arg) => arg.exact && flags.includes(arg.text))
  const record = named.findIndex((arg) => arg.exact && DEFAULT_RECORD.test(arg.text))
  if (call.subcommand === 'remote') return Boolean(named[0]?.exact) && named[0].text === 'set-head' && !flagged('-a', '--auto') && (flagged('-d', '--delete') || named.length > 2)
  if (call.subcommand === 'symbolic-ref') return record !== -1 && (named.length > record + 1 || flagged('-d', '--delete'))
  return call.subcommand === 'update-ref' && record !== -1
}

/** The options of `update-ref`, `symbolic-ref`, `fetch` and `pull` whose next word is their value, and so neither a ref nor a repository. */
const WRITES_REFS_OPTIONS_WITH_VALUE = new Set(['-m', '--depth', '--deepen', '--shallow-since', '--shallow-exclude', '-j', '--jobs', '--upload-pack', '-o', '--server-option', '--negotiation-tip', '--refmap', '--filter', '--recurse-submodules-default', '-s', '--strategy', '-X', '--strategy-option', '--receive-pack', '--exec', '--repo', '--push-option'])
/** A ref that is the clone's memory of a branch on a remote, and the remote it is the memory of. */
const REMEMBERED = /^refs\/remotes\/([^/]+)\/./

/**
 * Whether `call` would write by hand what the clone remembers of a remote:
 * `true`, `false`, or `'unread'` when the refs are handed to it on its input.
 * That is `git update-ref` and `git symbolic-ref` given a ref under
 * `refs/remotes/` to set, and a `git fetch`, `git pull` or `git push` whose
 * refspec ends there without the repository being the remote of that name,
 * or with it and a source that is another branch: a side branch of the
 * remote filed as its default is as forged as a local one.
 * Removing such a ref forges nothing: a branch with no memory of its remote
 * is level with nothing.
 */
function forgesRemote(call) {
  const named = []
  for (let i = 0; i < call.args.length; i += 1) {
    if (call.args[i].exact && WRITES_REFS_OPTIONS_WITH_VALUE.has(call.args[i].text)) i += 1
    else if (!typedStart(call.args[i]).startsWith('-')) named.push(call.args[i])
  }
  const flagged = (...flags) => call.args.some((arg) => arg.exact && flags.includes(arg.text))
  if (call.subcommand === 'update-ref' && flagged('--stdin')) return 'unread'
  if (!named.length) return false
  // The record of the default branch is under `refs/remotes/` too, and has a refusal of its own: see `rewritesDefault`.
  const remembered = named[0].exact && REMEMBERED.test(named[0].text) && !DEFAULT_RECORD.test(named[0].text)
  if (call.subcommand === 'update-ref') return remembered && !flagged('-d', '--delete')
  if (call.subcommand === 'symbolic-ref') return remembered && !flagged('-d', '--delete') && named.length > 1
  if (!['fetch', 'pull', 'push'].includes(call.subcommand)) return false
  const [repository, ...refspecs] = named
  return refspecs.some((refspec) => {
    const colon = refspec.text.lastIndexOf(':')
    const destination = colon === -1 ? '' : refspec.text.slice(colon + 1)
    if (!destination.startsWith('refs/remotes/')) return false
    // Part of it is made when the line runs, so it cannot be shown to file a branch under its own name.
    if (!refspec.exact) return true
    const remote = REMEMBERED.exec(destination)?.[1]
    if (remote === undefined) return false
    if (call.subcommand === 'push' || !(repository.exact && repository.text === remote)) return true
    // From the remote itself, a branch may be filed under its own name and no other: `main:refs/remotes/origin/main`, `refs/heads/*:refs/remotes/origin/*`.
    const source = refspec.text.slice(0, colon).replace(/^\+/, '').replace(/^refs\/heads\//, '')
    return source !== destination.slice(`refs/remotes/${remote}/`.length)
  })
}

/**
 * The branch that would lose its protection if `call` ran, or `null`: `git
 * remote remove <remote>` takes the remote's record of its default branch
 * with it, and that matters when no other remote records the same branch and
 * it is not one protected without a record.
 */
function forgetsDefault(call, repos) {
  if (call.subcommand !== 'remote') return null
  const [verb, remote] = call.args.filter((arg) => !typedStart(arg).startsWith('-'))
  if (!verb?.exact || !['remove', 'rm'].includes(verb.text) || !remote?.exact) return null
  const root = call.dirRead && existsSync(call.dir) ? repos.rootOf(call.dir) : null
  if (root === null) return null
  const recorded = recordedDefaults(root)
  const branch = recorded.get(remote.text)
  if (branch === undefined) return null
  recorded.delete(remote.text)
  return [...recorded.values()].includes(branch) || unrecordedDefaults(root).has(branch) ? null : branch
}

/* Where a remote points */

/** What `git remote` can be asked to do that changes which remotes a clone has, where they point, or what is fetched from them. */
const REPOINTS = ['add', 'set-url', 'rename', 'remove', 'rm', 'set-branches']
/** git's settings that decide where a remote is fetched from: its address and refspecs, a rewrite of addresses, and a file of more settings. git matches these names whatever their case. */
const POINTS_A_REMOTE = /^(?:remote|url|include|includeif)\./i
const POINTING_SECTIONS = ['remote.', 'url.', 'include.', 'includeif.']
const CONFIG_READS = new Set(['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--get-color', '--get-colorbool', '-l', '--list'])
const CONFIG_WRITES = new Set(['--add', '--replace-all', '--unset', '--unset-all'])
const CONFIG_VERBS = new Set(['list', 'get', 'set', 'unset', 'rename-section', 'remove-section', 'edit'])
const CONFIG_OPTIONS_WITH_VALUE = new Set(['-f', '--file', '--blob', '--default', '-t', '--type', '--comment', '--value', '--url'])
/** The commands of git that ask a remote what it has, and write what the clone remembers of it. */
const ASKS_A_REMOTE = new Set(['fetch', 'pull', 'push', 'remote', 'submodule'])

/**
 * Whether a `git config` writes a setting that decides where a remote is
 * fetched from: `null`, or `{ why }`, or `{ unsure }` when the name is made
 * when the line runs. `everywhere` is true when it writes outside the
 * repository it runs in: `--global`, `--system`, or a file it is handed.
 * Both ways of typing the command are read: `git config <name> <value>` with
 * its flags, and `git config set <name> <value>`.
 */
function configRepoints(args) {
  let reads = false
  let writes = false
  let edits = false
  let sections = false
  let everywhere = false
  const named = []
  for (let i = 0; i < args.length; i += 1) {
    const typed = typedStart(args[i])
    if (!typed.startsWith('-')) {
      named.push(args[i])
      continue
    }
    const flag = typed.split('=')[0]
    if (CONFIG_READS.has(flag)) reads = true
    if (CONFIG_WRITES.has(flag)) writes = true
    if (flag === '-e' || flag === '--edit') edits = true
    if (flag === '--rename-section' || flag === '--remove-section') sections = true
    if (flag === '--global' || flag === '--system' || flag === '-f' || flag === '--file') everywhere = true
    if (args[i].exact && CONFIG_OPTIONS_WITH_VALUE.has(typed)) i += 1
  }
  // A setting's name always holds a `.`, so a first word without one is a command.
  const verb = named[0]?.exact && CONFIG_VERBS.has(named[0].text) ? named[0].text : null
  const names = verb ? named.slice(1) : named
  if (verb === 'list' || verb === 'get') reads = true
  if (verb === 'edit') edits = true
  if (!verb && !sections && !writes && names.length === 1) reads = true // `git config <name>` prints the setting

  if (edits) return { why: "it opens git's settings in an editor, where a remote can be pointed anywhere", everywhere }
  if (reads) return null
  const touched = names.find((word) => word.exact && POINTS_A_REMOTE.test(word.text))
  if (touched) return { why: `it writes \`${touched.text}\`, a setting that decides where a remote is fetched from`, everywhere }
  const [name] = names
  if (name && !name.exact) {
    const typed = typedStart(name).toLowerCase()
    if (POINTING_SECTIONS.some((section) => section.startsWith(typed) || typed.startsWith(section))) {
      return { unsure: `the setting it writes, \`${name.raw}\`, is made when the line runs and may be one that decides where a remote is fetched from.`, everywhere }
    }
  }
  return null
}

/**
 * Whether `call` changes where a remote points or what is fetched from it:
 * `null`, `{ why }`, or `{ unsure }`. That is `git remote` adding, removing,
 * renaming or repointing a remote, `git config` writing one of the settings
 * above, and a command that asks a remote, handed such a setting for the one
 * run (`-c`, `--config-env`, a `GIT_CONFIG_…` variable).
 */
function repoints(call) {
  if (call.subcommand === 'config') return configRepoints(call.args)
  if (call.subcommand === 'remote') {
    const verb = call.args.find((arg) => !typedStart(arg).startsWith('-'))
    if (verb && !verb.exact && mayBe(verb, REPOINTS)) return { unsure: 'what `git remote` is asked to do is made when the line runs, and it may point a remote somewhere else.' }
    if (verb?.exact && REPOINTS.includes(verb.text)) return { why: `\`git remote ${verb.text}\` changes which remotes this clone has, where they point, or what is fetched from them` }
  }
  if (call.subcommand === null ? call.made : ASKS_A_REMOTE.has(call.subcommand)) {
    const setting = call.config.filter((_, i) => i % 2 === 1).find((pair) => POINTS_A_REMOTE.test(pair))
    if (setting) return { why: `it is handed \`-c ${setting.split('=')[0]}=…\` on the line, which points a remote somewhere else for this one command` }
    if (call.settingsHidden) return { unsure: 'git is handed settings the line does not show (`-c` with a value made when the line runs, `--config-env`, or a `GIT_CONFIG_…` variable), and they may point a remote somewhere else.' }
  }
  return null
}

/**
 * The finding for a command that repoints a remote. It is held in a
 * repository that lists production commands, since "level with the default
 * branch" is read from what the clone holds of its remote; a repository with
 * no such list has nothing to be level for, and its remotes are left alone.
 * It is also noted for the rest of the line, where a production command is
 * then refused: see `obstacle` in `production.mjs`. A command that only the
 * pin of another remote lists does not make a repository one that lists
 * production commands: it is refused there whatever the remotes say.
 */
function repointed(call, repos, settings) {
  const change = repoints(call)
  if (change === null) return []
  let known = call.dirRead
  let root = null
  if (known) {
    try {
      root = existsSync(call.dir) ? repos.rootOf(call.dir) : null
    } catch {
      known = false
    }
  }
  if (!known || change.everywhere || (root === null && !existsSync(call.dir))) repos.repointed = true
  else if (root !== null) repos.left(root).repointed = true

  return judged('remote-repoint', call, () => {
    const lists = (dir) => settings.listsProduction(dir)
    if (!change.everywhere) {
      if (!known) throw new Unsure(`${change.unsure ?? `${change.why}.`} The repository it runs in is not spelled out on the line, so whether that repository lists production commands cannot be read.`)
      if (root === null) {
        const before = existsSync(call.dir) ? undefined : call.stood.find((dir) => existsSync(dir) && lists(dir))
        if (before === undefined) return []
        throw new Unsure(`${change.unsure ?? `${change.why}.`} The directory it runs in, ${call.dir}, is not there yet: unless an earlier command on the line makes it, it runs in ${before}, which lists production commands.`)
      }
      if (!lists(root)) return []
    }
    return change.unsure ? unjudged('remote-repoint', call, change.unsure) : found('remote-repoint', call, change.why)
  })
}

/* git reset */

/** `--hard`, under any beginning of the name that git takes for it. */
const HARD = /^--h(?:a(?:r(?:d)?)?)?$/
const OTHER_RESET_MODE = /^--(?:soft|mixed|keep|merge)$/

/** A `git reset --hard` on the default branch. */
function resetHard(call, repos) {
  const hard = call.args.some((arg) => arg.exact && HARD.test(arg.text))
  // With no mode spelled out, a word made when the line runs may be `--hard`.
  const maybe = !hard && call.args.some((arg) => !arg.exact) && !call.args.some((arg) => arg.exact && OTHER_RESET_MODE.test(arg.text))
  if (!hard && !maybe) return []

  return judged('reset-hard-default-branch', call, () => {
    if (!call.dirRead) throw new Unsure('the repository it runs in is not spelled out on the line, so the branch it would rewind cannot be read.')
    if (!existsSync(call.dir)) throw new Unsure(`the directory it runs in, ${call.dir}, is not there yet, so the branch it would rewind cannot be read: an earlier command on the line may make it, and if none does it runs where the line stood before.`)
    const root = repos.rootOf(call.dir)
    if (root === null) return [] // not in a repository: there is no branch to rewind
    const branch = repos.branchAt(root)
    if (branch === UNKNOWN) throw new Unsure('an earlier command on the line moves the repository to a branch the line does not spell out, which may be the default branch.')
    const defaults = defaultBranches(root)
    if (!defaults.has(branch)) {
      const stays = repos.staysOn(root, defaults)
      if (stays === null) return []
      throw new Unsure(`an earlier \`git checkout\` or \`git switch\` on the line may not succeed while the tree holds changes, which would leave the repository on \`${stays}\`, its default branch, for this to rewind.`)
    }
    if (maybe) throw new Unsure(`its mode is made when the line runs and may be \`--hard\`, and it runs on \`${branch}\`, the default branch of ${root}.`)
    return found('reset-hard-default-branch', call, `on \`${branch}\`, the default branch of ${root}`)
  })
}

/**
 * The findings of every git gate for one command, which is known to be a
 * `git` command. Never throws.
 */
export function gitGates(command, repos, settings) {
  const call = gitCall(command)
  // `git <command> --help` is `git help <command>`, and `git <command> -h` with nothing else prints its usage: neither runs the command.
  const [first] = call.args
  if (call.subcommand !== null && first?.exact && (first.text === '--help' || (first.text === '-h' && call.args.length === 1))) return []
  const findings = repointed(call, repos, settings)
  const forges = call.made ? false : forgesRemote(call)
  if (forges === true) {
    findings.push(...found('push-default-branch', call, 'would write by hand what this clone remembers of its remote, which is what tells this gate whether a push would move the default branch and whether a branch is level with its upstream; `git fetch <remote>` writes it from the remote itself'))
  } else if (forges === 'unread') {
    findings.push(...unjudged('push-default-branch', call, 'the refs it writes are handed to it on its input, so it cannot be told apart from one that rewrites what this clone remembers of its remote.'))
  }
  if (call.made) {
    // `git "$COMMAND" …`: it may be a push.
    findings.push(...unjudged('push-default-branch', call, "git's command is made when the line runs, so it cannot be told apart from a push to the default branch."))
  } else if (call.subcommand === 'push' || call.subcommand === 'send-pack' || call.subcommand === 'subtree') {
    const push = call.subcommand === 'push' ? readPush(call.args) : call.subcommand === 'send-pack' ? sendPack(call) : subtreePush(call)
    // `git push --dry-run` does everything except send the update, so it lands nowhere and overwrites nothing.
    const rehearsal = call.subcommand === 'push' && push.dry
    if (push && !rehearsal) findings.push(...pushToDefault(call, push, repos), ...forcePush(call, push))
  } else if (call.subcommand === 'reset') {
    findings.push(...resetHard(call, repos))
  } else if (rewritesDefault(call)) {
    findings.push(...found('push-default-branch', call, 'would rewrite what this repository records as its default branch, which is the branch this gate protects; `git remote set-head <remote> --auto` asks the remote which branch that is'))
  } else {
    findings.push(
      ...judged('push-default-branch', call, () => {
        const branch = forgetsDefault(call, repos)
        return branch === null ? [] : found('push-default-branch', call, `would remove the remote that holds what this repository records as its default branch, \`${branch}\`, which is the branch this gate protects; \`git remote set-url\` points a remote somewhere else and keeps the record`)
      }),
    )
  }
  settle(call, repos)
  return findings
}
