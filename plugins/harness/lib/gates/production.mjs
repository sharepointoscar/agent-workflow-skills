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
 * commands listed there too, in its pin: see `pins.mjs`. A command a pin
 * lists is a production command in every folder on the machine, in any
 * checkout and outside all of them, whatever a repository's own file says
 * and wherever a copy says it came from. It runs only in a checkout of the
 * remote whose pin lists it, where that pin is met, and is refused anywhere
 * else, naming that remote and the root-owned file. When two pins list the
 * same command it runs where either is met. With no list, nothing is a
 * deploy. An entry is a command as it is typed. A
 * command on a line is that entry when it runs the same program and carries
 * the entry's other words, in the entry's order, anywhere among its own: so
 * `terraform -chdir=live apply -auto-approve` is the entry `terraform apply`.
 * A program written with a `/` is the file it names, from the repository's
 * root, however the line reaches it (`bash scripts/deploy.sh`, `cd scripts &&
 * ./deploy.sh`, an absolute path). A program written without one is matched
 * by name. Outside any checkout there is no root to find a file from, so
 * there a program written with a `/` is also that entry by its name.
 *
 * A command is looked up in the list of every repository it reaches: the one
 * the line stands in when it starts, the one its program file is in, and the
 * one of any folder it is handed (`terraform -chdir=<dir>`, `make -C <dir>`,
 * `npm --prefix <dir>`). It is refused when any of them lists it and is not
 * fit to deploy from, since which folder a tool works in is the tool's to
 * decide. It is refused as well where git answers for files kept somewhere
 * else than the folder it is asked in (`core.worktree`, `GIT_WORK_TREE`):
 * what git says there is not about the files the command would use. When the folder the line stands in is not there yet, the command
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
 * a reason to fall back on the checkout. A commit's name only says what the
 * files are while git reads that commit under it, so a checkout that holds
 * replacements (`refs/replace/`) is refused: see `replaced`. A checkout of a remote that is not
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
 * file does not count. Under a pin it is judged on an index the gate builds
 * from the pinned commit, not on the checkout's own, and only a `.gitignore`
 * that commit holds can make a file not count: see `uncommittedAsPinned`. A
 * checkout where git would run a clean or process filter on a committed file
 * cannot be compared to the pinned commit at all, and is held for a person,
 * and so is one where a file on disk is not byte for byte the committed one
 * although git, converting it, reads it as that file. A checkout set not to
 * see exec bits or links (`core.fileMode=false`, `core.symlinks=false`) is
 * compared with them seen whenever the filesystem it is on keeps them, so a
 * changed exec bit or a link replaced by a file counts as a change.
 * What a script, a Makefile target or a CI job goes on to run is not seen;
 * list the command a person types.
 */

import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { git, gitOrWhy } from '../git.mjs'
import { harnessHome } from '../home.mjs'
import { mayBe, oneWord, shown as asTyped } from './commands.mjs'
import { GATES } from './catalog.mjs'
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
/** A path as the system itself names it, links followed and letters in the case the disk has them. */
const onDisk = (path) => {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

/**
 * Whether `folder` is in the work tree at `top`, or is its top.
 *
 * Git says in a folder which work tree it answers for, and that is not
 * always one the folder is in: a git directory can be set to answer for
 * files kept somewhere else (`core.worktree`), from a folder that only
 * points at it (a `.git` file), and `GIT_WORK_TREE` does the same for every
 * folder. Everything git then says, of the remote, the branch, the commit
 * and what is committed, is about those other files, and none of it about
 * the ones a command typed in the folder would use.
 */
function inTree(folder, top) {
  const here = onDisk(folder)
  const tree = onDisk(top)
  return here === tree || here.startsWith(tree.endsWith(sep) ? tree : tree + sep)
}

/** Why what git says in `folder` is not about the files there: it answers for the work tree at `top`, and the folder is not in it. */
const notItsFiles = (folder, top) => `it would run in ${folder}, and git answers there for the files in ${top}, which that folder is not in (a \`core.worktree\` setting, or \`GIT_WORK_TREE\`), so nothing git says there is about the files this command would use`

/**
 * Whether `command` is the production command `entry`: `'yes'`, `'no'`, or
 * the word made when the line runs that may make it so. `root` is where a
 * program written with a `/` is found from. `rooted` is false when that is
 * no repository's root, and the program is then the entry's by its name too.
 */
function isEntry(entry, command, root, rooted = true) {
  const [program, ...rest] = entry.words
  const typed = command.words[0].text
  const followed = command.dirRead || isAbsolute(typed)
  const sameProgram = !program.includes('/')
    ? command.program === program
    : (followed && real(resolve(command.dir, typed)) === real(resolve(root, program))) || ((!followed || !rooted) && command.program === basename(program))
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
  return statusFiles(listed)
}

/** The files `git status --porcelain=v1 -z` names. */
function statusFiles(listed) {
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

/**
 * The entries `git status --porcelain=v2 -z` gives for changed files, as
 * `{ file, index, disk, blob }`: the file's name, the mode the index has for
 * it, the mode it has on disk, and the blob the index has for it. A rename or
 * a copy is followed by the name the file had before, which is not another
 * file; a header (`#`) is not a file.
 */
function changedEntries(listed) {
  const changed = []
  const entries = listed.split('\0')
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]
    // `1 XY sub mH mI mW hH hI path`, `2 XY sub mH mI mW hH hI score path`, `u XY sub m1 m2 m3 mW h1 h2 h3 path`, `? path`, `! path`.
    const fields = { 1: 8, 2: 9, u: 10 }[entry[0]]
    if (fields === undefined) {
      if (/^[?!] /.test(entry)) changed.push({ file: entry.slice(2), index: null, disk: null, blob: null })
      continue
    }
    const words = entry.split(' ')
    const file = words.slice(fields).join(' ')
    changed.push(entry[0] === 'u' ? { file, index: null, disk: words[6], blob: null } : { file, index: words[4], disk: words[5], blob: words[7] })
    if (entry[0] === '2') i += 1
  }
  return changed
}

/**
 * Of `changed`, the files whose only change is one the checkout's own
 * setting hides, and that the gate made git see by setting it `true`
 * (`forced`, see `seenOn`): `[{ file, setting }]`. A file committed as a
 * link that is a plain file holding the link's target is `core.symlinks`'s;
 * a file whose exec bit is the only change is `core.fileMode`'s. Each is
 * read again as the bytes on disk, and only one that is byte for byte the
 * committed blob counts: putting it back as committed then throws nothing
 * away.
 */
function unseenOf(ask, changed, forced) {
  const sees = (setting) => forced.includes(`${setting}=true`)
  const files = new Set(['100644', '100755'])
  const candidates = changed.filter(({ index, disk }) =>
    (sees('core.symlinks') && index === '120000' && files.has(disk)) || (sees('core.fileMode') && files.has(index) && files.has(disk) && index !== disk))
  const byName = new Map(candidates.map((candidate) => [candidate.file, candidate]))
  const unseen = []
  for (const run of callsOf([...byName.keys()])) {
    const onDisk = ask('hash-object', '--no-filters', '--', ...run).split('\n')
    run.forEach((file, i) => {
      const { index, blob } = byName.get(file)
      if (onDisk[i] === blob) unseen.push({ file, setting: index === '120000' ? 'core.symlinks' : 'core.fileMode' })
    })
  }
  return unseen
}

/** A file's name as one word a shell reads back as that name, and git as that one file: quoted, with git told not to read a pattern in it. */
const asPath = (file) => `'${(/^:|[*?[\\]/.test(file) ? `:(literal)${file}` : file).replace(/'/g, "'\\''")}'`

/**
 * What a person does in place of a pinned command refused for `files`, when
 * some of them (`unseen`, see `unseenOf`) changed only in what the
 * checkout is set not to see: the setting to turn on and the files to check
 * out, for each, and the gate's own `instead` for the rest. `undefined`
 * when none did, and the gate's own `instead` says it all.
 */
function putBack(unseen, files) {
  if (!unseen?.length) return undefined
  const said = []
  for (const setting of UNSEEN) {
    const these = unseen.filter((one) => one.setting === setting).map(({ file }) => file)
    if (!these.length) continue
    // A name that cannot be written on one line is left for `git status` to show.
    const written = these.filter((file) => !/[\u0000-\u001f\u007f`]/.test(file)).slice(0, FILES_NAMED_MAX)
    const more = these.length - written.length
    const which =
      setting === 'core.symlinks'
        ? `${these.length > 1 ? `${these.length} links the pinned commit holds are plain files` : 'a link the pinned commit holds is a plain file'} here, holding the link's target, and this checkout makes no links (\`core.symlinks=false\`)`
        : `${these.length > 1 ? `${these.length} files differ` : 'a file differs'} from the pinned commit only in the exec bit, which this checkout does not see (\`core.fileMode=false\`)`
    const checkout = written.length ? `, then \`git checkout -- ${written.map(asPath).join(' ')}\`${more ? `, and check out the other ${more} that \`git status\` then lists the same way` : ''}` : `, then check out the ${more} files \`git status\` then lists`
    said.push(`${which}: run \`git config ${setting} true\`${checkout}`)
  }
  const rest = files.length > unseen.length ? ` The other files hold work that is not committed: ${GATES[GATE].instead}` : ' Then run the production command again.'
  return `${said.join('; ')}, to put ${unseen.length > 1 ? 'them' : 'it'} back as committed.${rest}`
}

/**
 * What git is told for every question asked on the gate's own index: to read
 * every file rather than trust what it noted of it before, to start no
 * program the checkout names to watch the files, and to keep no index of its
 * own beside it. The checkout's settings could otherwise have git take a
 * changed file for unchanged.
 */
const READ_EVERY_FILE = ['core.fsmonitor=false', 'core.untrackedCache=false', 'core.ignoreStat=false', 'core.checkStat=default', 'core.trustctime=true', 'core.sparseCheckout=false', 'index.sparse=false'].flatMap((setting) => ['-c', setting])

/** How many bytes of file names one git call is handed, well inside what a command line may hold. */
const NAMES_A_CALL_MAX = 64 * 1024

/** How many files one git call is asked about, so what it says back stays well inside what the gate reads of it. */
const FILES_A_CALL_MAX = 4096

/** `files` in runs that each fit one git call. */
function* callsOf(files) {
  for (let start = 0; start < files.length; ) {
    let end = start
    for (let bytes = 0; end < files.length && end - start < FILES_A_CALL_MAX && (end === start || bytes + files[end].length < NAMES_A_CALL_MAX); end += 1) bytes += files[end].length + 1
    yield files.slice(start, end)
    start = end
  }
}

/**
 * Git's settings as git uses them, the last value set for each winning:
 * the setting's name, in the case git gives it, to its value, or to `null`
 * for a setting named with no value (which git reads as on). `ask` asks git
 * on the gate's index.
 */
function settingsOn(ask) {
  const last = new Map()
  for (const entry of ask('config', '-z', '--list').split('\0')) {
    const cut = entry.indexOf('\n')
    if (entry !== '') last.set(cut === -1 ? entry : entry.slice(0, cut), cut === -1 ? null : entry.slice(cut + 1))
  }
  return last
}

/**
 * The first file the gate's index holds that git would run a clean or
 * process filter on, as `{ name, file }`, or `null` when there is none.
 * `ask` asks git on that index, and `settings` are git's (`settingsOn`). A
 * filter is a program the checkout's attributes (`.git/info/attributes`, a
 * `.gitattributes`, the file `core.attributesFile` names) pick for a file and
 * git's settings name (`filter.<name>.clean` or `filter.<name>.process`, in
 * the checkout's settings or the person's own). Git hands it the file and
 * compares what it hands back, so it can make an edited file read as the
 * committed one. Only settings and attributes are read here: no filter is
 * started.
 */
function filterOn(ask, settings) {
  // An empty value names no program.
  const running = new Set()
  for (const [key, value] of settings) {
    const driver = /^filter\.(.*)\.(?:clean|process)$/s.exec(key)
    if (driver && value !== '') running.add(driver[1])
  }
  if (running.size === 0) return null
  for (const files of callsOf(ask('ls-files', '-z').split('\0').filter(Boolean))) {
    const said = ask('check-attr', '-z', 'filter', '--', ...files).split('\0')
    for (let i = 0; i + 2 < said.length; i += 3) if (running.has(said[i + 2])) return { name: said[i + 2], file: said[i] }
  }
  return null
}

/** Why a checkout where git would run a filter on a committed file cannot be judged (Bear's ruling, 2026-11-12). */
const usesFilters = ({ name, file }) => `the checkout uses filters: git would run ${named(`filter.${name}`)} on ${named(file)}, a file the pinned commit holds, and a filter can hand git the committed bytes for a file that was edited, so it cannot be compared to the pinned commit. A checkout that uses filters (one with Git LFS does) does not meet a pin, and a person decides.`

/** The attributes that have git convert a file's bytes on their way in and out, short of a filter. */
const CONVERTING = ['ident', 'working-tree-encoding', 'text', 'eol', 'crlf']

/** A boolean setting git reads as off. */
const OFF = new Set(['false', 'no', 'off', '0', ''])

/**
 * The first file the gate's index holds whose bytes on disk are not the
 * bytes the commit holds, as `{ file, how }`, or `null` when every file is
 * byte for byte the committed one. Asked only once git, on that index, has
 * found nothing changed: a file it then finds different is one git converts
 * (`ident` folds `$Id: … $` back, `text`, `eol`, `crlf` and `core.autocrlf`
 * turn line endings back, `working-tree-encoding` reads another encoding),
 * so an edit can hide in what the conversion undoes. `how` is what git is
 * told to convert it with: the attributes set on it, and `core.autocrlf` and
 * `core.eol` when they are set. Every committed file is read again for this,
 * as it is, with no conversion; links and submodules hold no bytes of their
 * own and are left out. The index is listed once, whole: handed names, git
 * matches every file it holds against each of them, which on a large
 * checkout takes seconds a call.
 */
function convertedOn(ask, settings) {
  const committed = new Map()
  for (const entry of ask('ls-files', '-s', '-z').split('\0')) {
    const listed = /^(100644|100755) ([0-9a-f]+) 0\t(.*)$/s.exec(entry)
    if (listed) committed.set(listed[3], listed[2])
  }
  for (const plain of callsOf([...committed.keys()])) {
    const onDisk = ask('hash-object', '--no-filters', '--', ...plain).split('\n')
    const file = plain.find((name, i) => onDisk[i] !== committed.get(name))
    if (file === undefined) continue
    const said = ask('check-attr', '-z', ...CONVERTING, '--', file).split('\0')
    const how = []
    for (let i = 0; i + 2 < said.length; i += 3) {
      const [attribute, value] = [said[i + 1], said[i + 2]]
      if (value === 'set') how.push(attribute)
      else if (value === 'unset') how.push(`-${attribute}`)
      else if (value !== 'unspecified') how.push(`${attribute}=${value}`)
    }
    const autocrlf = settings.get('core.autocrlf')
    if (autocrlf === null || (autocrlf !== undefined && !OFF.has(autocrlf.toLowerCase()))) how.push(autocrlf === null ? 'core.autocrlf' : `core.autocrlf=${autocrlf}`)
    if (settings.has('core.eol')) how.push(`core.eol=${settings.get('core.eol')}`)
    return { file, how }
  }
  return null
}

/** Why a checkout with a file git converts back to the committed one cannot be judged (the orchestrator, under Bear's ruling of 2026-11-12). */
const converts = ({ file, how }) => `the checkout converts files: ${named(file)} on disk is not the bytes the pinned commit holds, yet git reads it as the committed file, because it is told to convert it (${how.length > 0 ? how.map(named).join(', ') : 'by something the gate cannot name'}). A conversion can undo an edit, so it cannot be compared to the pinned commit. A checkout git converts files in (line endings, \`ident\`, \`working-tree-encoding\`) does not meet a pin, and a person decides.`

/** The settings that, set to `false`, keep git from seeing a changed exec bit or a link replaced by a file. */
const UNSEEN = ['core.fileMode', 'core.symlinks']

/**
 * Whether the filesystem `root` is on keeps exec bits and links, tried the
 * way `git init` tries it before it writes `core.fileMode` and
 * `core.symlinks`: an exec bit flipped on a file made for it, and a link
 * made. Tried in a folder made on that filesystem and removed after: the
 * harness scratch folder when it is on it, otherwise the repository's git
 * folder. `{ 'core.fileMode', 'core.symlinks' }`, each `true` when kept, or
 * `null` when no folder can be made on that filesystem.
 */
function keptOn(root, ask) {
  const device = statSync(root).dev
  for (const place of [join(harnessHome(), 'scratch'), () => ask('rev-parse', '--absolute-git-dir')]) {
    let made = null
    try {
      const folder = typeof place === 'function' ? place() : place
      if (statSync(folder).dev !== device) continue
      made = mkdtempSync(join(folder, 'harness-probe-'))
    } catch (error) {
      if (error instanceof Unsure || error?.code === 'EBUDGET') throw error
      continue
    }
    try {
      return { 'core.fileMode': flips(join(made, 'file')), 'core.symlinks': links(join(made, 'link')) }
    } finally {
      rmSync(made, { recursive: true, force: true })
    }
  }
  return null
}

/** Whether `file`, made for it, takes a flipped exec bit: a filesystem without exec bits lets the change be asked for and keeps the mode it had. */
function flips(file) {
  try {
    writeFileSync(file, '', { mode: 0o644 })
    const before = statSync(file).mode
    chmodSync(file, before ^ 0o100)
    return statSync(file).mode !== before
  } catch {
    return false
  }
}

/** Whether a link can be made at `link` and is one when looked at. */
function links(link) {
  try {
    symlinkSync('testing', link)
    return lstatSync(link).isSymbolicLink()
  } catch {
    return false
  }
}

/**
 * What the gate's own index is asked with so that the checkout's
 * `core.fileMode=false` and `core.symlinks=false` count only where the
 * filesystem truly lacks what they turn off (the orchestrator, 2026-11-12):
 * `{ forced, cannot }`. `forced` is the `-c` pairs that set each one the
 * checkout turns off, and the filesystem keeps, back to `true`. Git itself
 * reads the settings, so every spelling of false counts. Nothing is tried
 * when neither is off.
 */
function seenOn(root, ask) {
  const off = UNSEEN.filter((name) => ask('config', '--type=bool', '--default=true', '--get', name) === 'false')
  if (off.length === 0) return { forced: [], cannot: null }
  const kept = keptOn(root, ask)
  if (kept === null) return { forced: [], cannot: untried(off) }
  return { forced: off.filter((name) => kept[name]).flatMap((name) => ['-c', `${name}=true`]), cannot: null }
}

/** Why a checkout set not to see exec bits or links cannot be compared when the filesystem it is on cannot be tried. */
const untried = (off) => `the checkout is set not to see exec bits or links (${off.map((name) => named(`${name}=false`)).join(', ')}), and the gate could not make a folder on the filesystem it is on to try whether that filesystem keeps them, so it cannot be compared to the pinned commit. A checkout whose filesystem cannot be tried does not meet a pin, and a person decides.`

/** Why a pinned checkout was not compared in the time the hook gives git (`HARNESS_GIT_BUDGET_MS`): `said` is the reason `run()` in `git.mjs` gave. */
const inTime = (said) => `the checkout could not be compared to the pinned commit in time: ${said}, so whether it is at the commit the pinned remote holds, with every file as committed, cannot be read. A checkout that cannot be compared in time does not meet a pin, and a person decides.`

/** Why a checkout git cannot list in one answer cannot be compared: `said` is the reason `run()` in `git.mjs` gave. */
const tooLarge = (said) => `the checkout is too large to compare to the pinned commit: ${said}, so whether every file in it is as committed cannot be read. A checkout git cannot list in one answer does not meet a pin, and a person decides.`

/**
 * The files in the work tree at `root` that are not as the commit of
 * `branch` has them, judged on an index the gate builds from that commit
 * (Bear's ruling, 2026-11-11), as `{ files, cannot }`. `offRemote` then
 * holds that commit to the one the pinned remote has, so when a pinned
 * command runs it is the pinned commit. `null` when the branch holds no
 * commit: `offRemote` says so.
 *
 * Nothing git is told to do with a file's bytes takes part (Bear's ruling,
 * 2026-11-12). When git would run a clean or process filter on a file the
 * commit holds, the tree is not compared at all and no filter is started
 * (see `filterOn`). When git finds nothing changed but a file on disk is not
 * byte for byte the committed one, git converted it back (see
 * `convertedOn`). Either way `cannot` says why the tree cannot be compared to
 * the commit, and `files` is empty. `cannot` is `null` otherwise.
 *
 * The checkout's own index is not asked. Git can be told there to skip a
 * file (`--skip-worktree`), to take it as unchanged (`--assume-unchanged`),
 * or to trust a size and a time an edit can put back, and it then calls a
 * changed file unchanged. The gate's index is built fresh, in a temporary
 * file under the harness home that is removed after, so git reads every file
 * once. New files count unless a `.gitignore` the commit holds ignores them:
 * the checkout's `.git/info/exclude` and `core.excludesFile` are not read,
 * and a `.gitignore` nobody committed, in a folder git looks into, counts as
 * a new file itself. A tracked `.gitignore` that was changed is a changed
 * file, so the ones read are the ones committed. Throws `Unsure` when git
 * cannot say.
 */
function uncommittedAsPinned(root, branch) {
  const commit = git(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`)
  if (commit === null) return null
  let made = null
  try {
    const scratch = join(harnessHome(), 'scratch')
    mkdirSync(scratch, { recursive: true, mode: 0o700 })
    made = mkdtempSync(join(scratch, 'index-'))
    const own = { cwd: root, env: { GIT_INDEX_FILE: join(made, 'index') } }
    // Set once the checkout's own settings are read, which this must not change: see `seenOn`.
    let forced = []
    const ask = (...args) => {
      const said = git(own, ...READ_EVERY_FILE, ...forced, ...args)
      if (said === null) throw new Unsure(`git could not say, on an index built from ${shown(commit)}, whether the tree holds work that is not committed.`)
      return said
    }
    ask('read-tree', commit)
    const settings = settingsOn(ask)
    const filtered = filterOn(ask, settings)
    if (filtered !== null) return { files: [], cannot: usesFilters(filtered) }
    const seen = seenOn(root, ask)
    if (seen.cannot !== null) return { files: [], cannot: seen.cannot }
    forced = seen.forced
    const changed = changedEntries(ask('status', '--porcelain=v2', '-z', '--untracked-files=no', '--ignore-submodules=none'))
    const files = changed.map(({ file }) => file)
    const entries = (listed) => listed.split('\0').filter(Boolean)
    files.push(...entries(ask('ls-files', '-z', '--others', '--directory', '--exclude-per-directory=.gitignore')))
    // A `.gitignore` nobody committed that hides what is beside it, or itself. One inside an ignored folder is folded into it.
    files.push(...entries(ask('ls-files', '-z', '--others', '--ignored', '--directory', '--exclude-per-directory=.gitignore', '--', ':(glob)**/.gitignore')).filter((entry) => !entry.endsWith('/')))
    if (files.length > 0) return { files: [...new Set(files)], cannot: null, unseen: forced.length ? unseenOf(ask, changed, forced) : [] }
    const converted = convertedOn(ask, settings)
    return { files: [], cannot: converted === null ? null : converts(converted) }
  } catch (error) {
    if (error instanceof Unsure || error?.code === 'EBUDGET') throw error
    // Too large is held as a filter is, once the remote has been asked, so a commit the remote does not hold is still refused.
    if (error?.code === 'ENOBUFS') return { files: [], cannot: tooLarge(error.message) }
    throw new Unsure(`the gate could not build an index of its own from ${shown(commit)} to judge the tree on (${error.message}).`)
  } finally {
    if (made !== null) rmSync(made, { recursive: true, force: true })
  }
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

/** What the `origin` of a checkout is, as a refusal says it: `address` is what git gives for it, `key` the remote that names. */
const originSaid = (address, key) => (address === null ? 'this checkout has no `origin`' : key === null ? "this checkout's `origin` is not an address the harness can read" : `this checkout's \`origin\` is ${key}`)

/** The pinned remotes `keys`, named in a sentence: the first few, and how many more. */
function remotesNamed(keys) {
  const named = keys.slice(0, PINS_NAMED_MAX)
  const more = keys.length - named.length
  if (more > 0) return `${named.join(', ')} and ${more} more`
  return named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named[0]
}

/** Where alone a command runs that the pins of the remotes `keys` list, and the pin of the checkout it would run in does not. */
const onlyWhere = (keys) => `the command runs only in a checkout of ${keys.length > 1 ? 'one of the remotes whose pins list it' : 'the remote whose pin lists it'}, on the branch pinned for it, at the commit that remote holds`

/**
 * Why a command the pins of the remotes `keys` list is refused in the
 * repository at `root`, whose `origin` is none of them: a sentence. The
 * checkout cannot meet a pin it is no checkout of, whatever branch it is on
 * and whatever it holds.
 */
function notItsRemote(root, keys) {
  const address = git(root, 'remote', 'get-url', 'origin')
  return `${originSaid(address, remoteKey(address))}: ${onlyWhere(keys)}`
}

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
    return { refusal: `${originSaid(address, key)}, and ${pinned}: a production command runs only in a checkout of a pinned remote, on its pinned branch` }
  }
  if (branch !== pin.branch) return { refusal: `the repository is on ${branch ? `\`${branch}\`` : 'no branch'}, not on \`${pin.branch}\`, the branch ${pins.file} pins for ${pin.key}` }
  return { pin }
}

/** How much of what git said a refusal quotes. */
const SAID_SHOWN_MAX = 200
/** `scheme://name:password@`, as far as the last `@` before the host. */
const LOGS_IN_WITH = /([a-z][a-z0-9+.-]*:\/\/)[^/\s]*@/gi

/**
 * What git said when it could not read from a remote, fit to be quoted on
 * one line of a refusal, or `''` when it said nothing. It is the first line
 * that is git's own: not one the remote sent along, a hint or a warning.
 * Git names the remote in it by its address, and writes an address without
 * the name and password that log in. That is not relied on: what logs in is
 * cut from every address in the line. The text may still hold words a
 * remote chose, so it is cut short, and nothing in it can end the quote or
 * start a line.
 */
function gitsWords(said) {
  const lines = said.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const line = lines.find((candidate) => !/^(?:remote|hint|warning):/i.test(candidate)) ?? lines[0] ?? ''
  const plain = line.replace(LOGS_IN_WITH, '$1').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029`]/g, '?')
  return plain.length > SAID_SHOWN_MAX ? `${plain.slice(0, SAID_SHOWN_MAX - 1)}…` : plain
}

/**
 * What keeps the repository at `root`, on the pinned branch `branch`, from
 * being at the commit the pinned remote has as that branch: a sentence, or
 * `null` when it is at that very commit.
 *
 * The remote is asked now, by the address the root-owned file gives for it.
 * The address is handed to git and to nothing else: the sentences name the
 * remote by its key, which holds no password and no token. No answer is a
 * refusal, whatever kept the answer away, and it says why in git's own
 * words, which name the remote the way git does: see `gitsWords` for what
 * is shown of them.
 */
function offRemote(root, branch, pin, file) {
  const remote = `the pinned remote ${pin.key}`
  const silent = (why) => `${remote} gave no answer (${why}), so where its \`${pin.branch}\` is cannot be known: a production command runs only from the commit the pinned remote itself holds`
  const ref = `refs/heads/${pin.branch}`
  let goesTo
  let said
  let why
  try {
    // Git's settings can answer for an address from another place: a `url.<base>.insteadOf` rule, or a remote set up
    // under the address as its name. `--get-url` says where git would really go for it, and talks to nobody.
    ;({ out: goesTo, said: why } = gitOrWhy(root, 'ls-remote', '--get-url', '--', pin.address))
    if (goesTo !== null && remoteKey(goesTo) !== pin.key) {
      return `git on this machine is set to ask another place than ${remote} when it is given that remote's address (a \`url.<base>.insteadOf\` rule, or a remote set up under that address), so its answer would not be the pinned remote's. Take that setting out, then run the production command again`
    }
    if (goesTo !== null) ({ out: said, said: why } = gitOrWhy(root, 'ls-remote', '--', pin.address, ref))
    else said = null
  } catch (error) {
    // A remote not asked because the hook's time for git is spent did not fail to answer: see `obstacle`.
    if (error?.code === 'EBUDGET') throw error
    return silent(error.message)
  }
  if (said === null) {
    const words = gitsWords(why)
    return silent(words ? `git said: \`${words}\`` : 'git could not read from it, and did not say why')
  }
  // Asked for `refs/heads/main`, git also answers with any branch whose name ends that way. Only the branch of that exact name counts.
  const held = said.split('\n').map((line) => line.split('\t')).find(([, name]) => name === ref)?.[0]
  if (held === undefined) return `${remote} has no branch \`${pin.branch}\`, the branch ${file} pins for it`
  if (!COMMIT.test(held)) return silent('what git answered for it does not name a commit')

  const here = git(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`)
  if (here === null) return `\`${branch}\` holds no commit here, and ${remote} has \`${pin.branch}\` at ${shown(held)}`
  if (here !== held) return `\`${branch}\` is at ${shown(here)} here, and ${remote} has \`${pin.branch}\` at ${shown(held)}: a production command runs only from the very commit the pinned remote holds, whatever this checkout remembers of it`
  return null
}

/**
 * What makes a commit's name say nothing of the files in the repository at
 * `root`, which is a checkout of the pinned remote `pin` names: a sentence,
 * or `null`.
 *
 * A replacement (`git replace`, a ref under `refs/replace/`) makes git read
 * one commit, tree or file in place of another, under the first one's name.
 * A branch then sits at the commit the pinned remote holds, by name, and git
 * finds nothing to commit, while the files are another commit's. No checkout
 * that production is built from needs one, so a checkout that has any is
 * refused. Throws `Unsure` when git cannot say.
 */
function replaced(root, pin) {
  const any = git(root, 'for-each-ref', '--count=1', '--format=%(refname)', 'refs/replace/')
  if (any === null) throw new Unsure('git could not say whether this checkout holds replacements (`refs/replace/`).')
  if (!any) return null
  return `this checkout holds replacements (\`refs/replace/\`), which make git read one commit, tree or file in place of another, so being at the commit the pinned remote ${pin.key} holds says nothing of the files here. Take them out (\`git replace -d\`), then run the production command again`
}

/** What in the tree at `root` is not committed, as a sentence, or `null` when everything is. `files` are the files that are not. */
function notCommitted(root, files = uncommitted(root)) {
  if (!files?.length) return null
  const more = files.length - FILES_NAMED_MAX
  return `the tree holds work that is not committed: ${files.slice(0, FILES_NAMED_MAX).map(named).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}

/**
 * What stands in the way of a production command run in the repository at
 * `root` now: `{ why }`, a sentence, with `instead` when there is more to
 * say of what to do than the gate's own `instead` (see `putBack`), or
 * `null` when nothing does. `pins` is what the
 * root-owned file pins (`Settings.pins`), and has to be handed in: there is
 * no pin, and no absence of pins, that this assumes. `elsewhere` is the
 * entry's, when it has one: the remotes whose pins list the command, none of
 * which this repository is a checkout of.
 */
function obstacle(root, repos, pins, elsewhere = undefined) {
  if (!['none', 'pins', 'unknown'].includes(pins?.state)) throw new Error('the production gate was not told what the root-owned file pins')
  // The hook saw the change itself, so this is a refusal and not a question.
  if (repos.repointed || repos.left(root).repointed) return { why: 'an earlier command on the line changes where a remote points or what is fetched from it, so what this clone holds of its remote cannot be taken for the default branch. Run the production command on its own, with the remote as a person set it' }
  // No branch and no commit makes this a checkout of the remote whose pin lists the command, so nothing else is asked.
  if (elsewhere) return { why: notItsRemote(root, elsewhere) }
  const branch = repos.branchAt(root)
  if (repos.lost || repos.left(root).disturbed || branch === UNKNOWN) {
    throw new Unsure('an earlier command on the line changes the repository, so the branch it will be on, and whether that branch will be level with its upstream, cannot be known before the line runs. Run the production command as a command of its own.')
  }
  if (pins.state === 'pins') {
    try {
      return againstPin(root, branch, pins)
    } catch (error) {
      // Wherever the time runs out, the checkout was not compared, and is held: neither a refusal nor a pass is known.
      if (error?.code === 'EBUDGET') throw new Unsure(inTime(error.message))
      throw error
    }
  }
  const off = offDefault(root, branch) ?? notCommitted(root)
  if (off) return { why: off }
  // Fit to deploy from as far as the checkout says, and the file that may pin it elsewhere cannot be relied on.
  if (pins.state === 'unknown') throw new Unsure(`whether this repository is pinned to a production remote and branch is not known: ${pins.why}`)
  return null
}

/** What keeps the repository at `root`, on `branch`, from meeting what the root-owned file pins (`pins`): as `obstacle` says it. */
function againstPin(root, branch, pins) {
  // What the checkout itself shows comes first, and the remote is asked last: it is the one question that leaves this machine.
  const { pin, refusal } = pinOf(root, branch, pins)
  const before = refusal ?? replaced(root, pin)
  if (before) return { why: before }
  const tree = uncommittedAsPinned(root, branch)
  const left = tree?.cannot ? null : notCommitted(root, tree?.files ?? null)
  if (left) return { why: left, instead: putBack(tree.unseen, tree.files) }
  // A tree that cannot be compared is held, but only once the remote has been asked: neither a filter nor a conversion can soften a refusal into a hold.
  const off = offRemote(root, branch, pin, pins.file)
  if (off) return { why: off }
  if (!tree?.cannot) return null
  throw new Unsure(tree.cannot)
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
 * not judged where production commands are listed and one of them would not
 * be let through now: in a repository that lists some, and, once a pin lists
 * any, in every folder but a checkout that meets the pin of each. Never
 * throws.
 */
export function unreadScriptGate(command, repos, settings) {
  // Where the line stands, or where it stood before when that folder is not there yet.
  const folders = existsSync(command.dir) ? [command.dir] : command.stood.filter((dir) => existsSync(dir))
  for (const folder of folders) {
    const production = settings.productionFor(folder)
    if (!production.length) continue
    // The script may be any command on the list. One that a pin lists for another remote is never let through here, so
    // it is looked for first. The others are all let through, or all not, by the same checks.
    const entry = production.find((listed) => listed.elsewhere) ?? production[0]
    return judged(GATE, command, () => {
      if (entry.unsure) throw new Unsure(notRead(entry))
      const top = repos.rootOf(folder)
      if (top === null && !entry.elsewhere) return []
      const problem =
        !(command.dirRead && folder === command.dir) ? 'the directory it runs in is not spelled out on the line, so the branch it would deploy from cannot be read'
        : top === null ? `it would run outside any checkout: ${onlyWhere(entry.elsewhere)}`
        : !inTree(folder, top) ? notItsFiles(folder, top)
        : (obstacle(top, repos, settings.pins, entry.elsewhere)?.why ?? null)
      if (problem === null) {
        const pinned = production.find((listed) => listed.pin)
        if (!pinned || command.alone) return []
        return unjudged(GATE, command, `the script it hands a shell is made when the line runs, so it cannot be told apart from a production command ${settings.pins.file} lists for ${pinned.pin}, such as \`${pinned.text}\`, and ${NOT_ALONE}`)
      }
      const lists = entry.elsewhere ? `${settings.pins.file} lists for ${remotesNamed(entry.elsewhere)}` : 'this repository lists'
      return unjudged(GATE, top === null ? command : { ...command, dir: top }, `the script it hands a shell is made when the line runs, so it cannot be told apart from a production command ${lists}, such as \`${entry.text}\`, and ${problem}.`)
    })
  }
  return []
}

/**
 * Why a pinned production command that would run is held instead: it shares
 * its line with another command. What the others do to the files it runs,
 * before it runs or around it, is not judged, so it runs unasked only on a
 * line of its own (Bear's ruling, 2026-11-11).
 */
const NOT_ALONE = 'it is one of several commands on this line, and the others could change what it runs before it runs, so it is not run unasked: run it on a line of its own, after at most one `cd <dir> &&`.'

/**
 * The findings for the commands of a line whose program is named only when
 * the line runs (`readCommands`): a pattern, a variable or a substitution.
 * Once the root-owned file pins anything, each is held for a person, in
 * every folder: what it starts may be a pinned production command, and
 * nothing on the line says it is not (Bear's ruling, 2026-11-11). With
 * nothing pinned, they are as before. Never throws.
 */
export function madeNameGate(unnamed, settings) {
  if (!unnamed.length || settings.pins.state !== 'pins') return []
  return unnamed.flatMap((command) => unjudged(GATE, command, `its program is named only when the line runs (\`${asTyped([command.words[0]])}\` is a pattern, a variable or a substitution the shell fills in), and ${settings.pins.file} pins production, so what it starts may be a pinned production command, which runs only typed as it is listed: type the program in full.`))
}

/** Why a command a pin lists cannot be judged when git gave no answer about the folder it would run in. */
const notRead = (entry) => `it is a production command the pins of ${remotesNamed(entry.elsewhere)} list (\`${entry.text}\`), and git gave no answer about the folder it would run in (${entry.unsure}), so whether that folder is a checkout of that remote is not known.`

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
  // Git may answer here for a work tree this folder is not in. The folder is then in no repository as far as its files go.
  const rooted = root !== null && inTree(folder, root)
  let match = 'no'
  let entry
  for (entry of production) {
    // In a folder that is not there yet, a program written with a `/` cannot be followed to its file, and is matched by name.
    // So is one in a folder that is in no repository, which has no root to find the file from.
    match = isEntry(entry, stoodHere ? { ...command, dirRead: false } : command, rooted ? root : folder, rooted)
    if (match !== 'no') break
  }
  if (match === 'no') return []

  // An entry of a pin is named with the pinned remote, or remotes, and the file that pins them. An entry the working copy no
  // longer has is one the default branch still lists.
  const pinned = entry.pin ?? (entry.elsewhere ? remotesNamed(entry.elsewhere) : null)
  const by = pinned ? ` of ${pinned} in ${settings.pins.file}` : entry.on ? ` on \`${entry.on()}\`` : ''
  const reached = runsHere ? '' : entry.elsewhere ? `, and it reaches ${root ?? folder}` : entry.pin ? `, which ${root ?? folder} is a checkout of` : ` of ${root ?? folder}`
  const listed = `listed as a production command${by}${reached}: \`${entry.text}\``
  return judged(GATE, command, () => {
    if (stoodHere) throw new Unsure(`the directory it runs in, ${command.dir}, is not there yet, so the branch it would deploy from cannot be read: an earlier command on the line may make it, and if none does it runs in ${folder}. It is ${listed}.`)
    if (runsHere && !command.dirRead) throw new Unsure('the directory it runs in is not spelled out on the line, so the branch it would deploy from cannot be read.')
    if (entry.unsure) throw new Unsure(notRead(entry))
    const top = repos.rootOf(folder)
    if (top === null && !entry.elsewhere) return found(GATE, command, `${listed}; it would run outside the repository, where there is no default branch to be on`)
    // Asked before anything else of the checkout: when git answers for other files, none of its other answers count.
    if (top !== null && !inTree(folder, top)) return found(GATE, command, `${listed}; ${notItsFiles(folder, top)}`)
    const off = top === null ? { why: `it would run outside any checkout: ${onlyWhere(entry.elsewhere)}` } : obstacle(top, repos, settings.pins, entry.elsewhere)
    const problem = off?.why ?? null
    // The finding is filed under the repository that lists the command, whose settings are the ones that speak. Outside any
    // repository it is filed where the command would run.
    const filed = runsHere || top === null ? command : { ...command, dir: top }
    const mayBeIt = match === 'yes' ? '' : `\`${match.arg.raw}\` is made when the line runs and may be \`${match.word}\`, which would make this the production command \`${entry.text}\`, and `
    if (problem === null) return entry.pin && !command.alone ? unjudged(GATE, filed, match === 'yes' ? `it is ${listed}, and ${NOT_ALONE}` : `${mayBeIt}${NOT_ALONE}`) : []
    if (match === 'yes') return found(GATE, filed, `${listed}; ${problem}`, off.instead)
    return unjudged(GATE, filed, `${mayBeIt}${problem}.`)
  })
}
