/**
 * The production pin: which remote, and which branch of it, production is
 * built from. It is read from the root-owned file and from no other, per
 * repository:
 *
 *   { "gates": { "production_pins": [ { "remote": "https://github.com/acme/shop.git", "branch": "main" } ] } }
 *
 * Without a pin, the production gate asks the checkout itself which branch
 * is the default and what the remote holds of it, and a copy answers both as
 * it likes: `git clone` of a checkout that is on a feature branch gives a
 * copy to which that branch is the default, level and clean.
 *
 * How a checkout is matched to a pin. Nothing a checkout holds says whether
 * it has to be pinned: its path, the address of its `origin` and its history
 * are all the copy's to choose, so a rule that began "a repository that …"
 * could be copied out of. The rule is therefore about every checkout: once
 * the root-owned file pins anything, a command a repository lists as
 * production runs only in a checkout whose `origin` is one of the pinned
 * remotes, on the branch pinned for it. The address of `origin` then only
 * picks which pin has to be met, and a checkout that names a pinned remote
 * still has to be on its pinned branch, at the commit the pinned remote says
 * that branch is at when it is asked (`production.mjs`). The remote is asked
 * by the address written here, in the root-owned file, never by the one the
 * checkout gives for its `origin`.
 * A repository that lists production commands and is not pinned is refused
 * until it is pinned too, which is the price of there being no way out.
 *
 * Two addresses name the same remote when they differ only in how they are
 * spelled: the scheme, who logs in, the case of the host, the port a scheme
 * uses anyway, a trailing `/` and one `.git`. Everything else is compared as
 * written, and an address that cannot be read this way names nothing.
 */

/** No address of a remote is longer than this. */
const ADDRESS_MAX = 2048
const BRANCH_MAX = 255
const KEY_SHOWN_MAX = 40
/** The port each scheme uses when the address names none. */
const USUAL_PORT = new Map([
  ['http', '80'],
  ['https', '443'],
  ['ssh', '22'],
  ['git+ssh', '22'],
  ['ssh+git', '22'],
  ['git', '9418'],
])
const WITH_SCHEME = /^([a-z][a-z0-9+.-]*):\/\/([^/]*)(\/.*)?$/i
/** `[user@]host:path`, the way `scp` writes it. A one-letter host is a Windows drive, not a host. */
const SCP_LIKE = /^(?:[^@/:\s]+@)?([^@/:\s]{2,}):(.+)$/
const HOST = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/
/** What an address may not hold: a space, a control character, a backslash, or a backtick that would end the quote it is shown in. */
const NOT_IN_AN_ADDRESS = /[\s\u0000-\u001f\u007f\\`]/
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** The folders of a path, or `null` when one of them is empty, `.` or `..`: such a path can name the same place in more than one way. */
function folders(path) {
  const parts = path.split('/')
  return parts.length && parts.every((part) => part !== '' && part !== '.' && part !== '..') ? parts : null
}

/** A host as it is compared: lower case, with its port unless the scheme uses that port anyway. `null` when it is not a host. */
function hostKey(authority, scheme) {
  const hostPort = authority.slice(authority.lastIndexOf('@') + 1).toLowerCase()
  const [, host, port = ''] = /^(.*?)(?::(\d*))?$/.exec(hostPort)
  if (!HOST.test(host)) return null
  return port && port !== USUAL_PORT.get(scheme) ? `${host}:${port}` : host
}

/**
 * The remote an address names, as one string two spellings of the same
 * remote share: `github.com/acme/shop` for a remote with a host,
 * `local:/srv/git/shop.git` for a folder on this machine. `null` when the
 * address is not one a remote can be told from another by: a relative path,
 * a path with `..` in it, a host that is not a host.
 *
 * A user name, a password or a token in the address is not part of the
 * result, so the result can be shown.
 */
export function remoteKey(address) {
  if (typeof address !== 'string') return null
  const text = address.trim()
  if (!text || text.length > ADDRESS_MAX || NOT_IN_AN_ADDRESS.test(text)) return null

  const local = (path) => {
    const bare = path.replace(/\/+$/, '')
    return bare.startsWith('/') && folders(bare.slice(1)) ? `local:${bare}` : null
  }
  const remote = (host, path) => {
    const bare = path.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/, '').replace(/\/+$/, '')
    return host && folders(bare) ? `${host}/${bare}` : null
  }

  const url = WITH_SCHEME.exec(text)
  if (url) {
    const [, scheme, authority, path = ''] = url
    if (scheme.toLowerCase() === 'file') return authority === '' || authority.toLowerCase() === 'localhost' ? local(path) : null
    return remote(hostKey(authority, scheme.toLowerCase()), path)
  }
  if (text.startsWith('/')) return local(text)
  const scp = SCP_LIKE.exec(text)
  return scp ? remote(hostKey(scp[1], null), scp[2]) : null
}

/** Whether `name` is the plain name of a branch, as `git branch` shows it: not a ref, not an option, not a range. */
function isBranchName(name) {
  return name.length <= BRANCH_MAX && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name) && !/\.\.|\/\/|\/\.|\.lock(?:\/|$)|[/.]$/.test(name) && !name.startsWith('refs/')
}

/**
 * What the root-owned file pins. `root` is the file as `readRootSettings`
 * read it.
 *
 * Returns `{ state, pins, problems, why }`:
 *
 * - `state` `'none'`: no root-owned file, or one that pins nothing. The
 *   production gate judges a checkout as it does without pins.
 * - `state` `'pins'`: the file lists pins. `pins` are the ones that can be
 *   used, `{ key, branch }` each, `key` as `remoteKey` gives it. An entry that
 *   cannot be used is a sentence in `problems` and matches nothing, so a list
 *   with a mistake in it never becomes no list. Each pin also carries
 *   `address`, the remote as the file writes it, which is what git is handed
 *   to ask the remote. It may hold a password or a token, so it is kept out
 *   of everything that lists a pin's properties: it is not printed, not
 *   copied and not compared, and nothing shows it.
 * - `state` `'unknown'`: the file is there and does not count, or its list is
 *   not a list. What it meant to pin cannot be known, and `why` says so.
 */
export function pinsOf(root) {
  const none = { state: 'none', pins: [], problems: [], why: null }
  if (!root.counts) return root.present ? { state: 'unknown', pins: [], problems: [], why: root.problems[0] ?? `${root.file} was ignored.` } : none
  const list = root.gates.production_pins
  if (list === undefined) return none
  if (!Array.isArray(list)) {
    const why = `\`gates.production_pins\` in ${root.file} is not a list of pins, so what it pins is not known.`
    return { state: 'unknown', pins: [], problems: [why], why }
  }
  if (!list.length) return none

  const pins = []
  const problems = []
  const pinnedBy = new Map()
  list.forEach((entry, i) => {
    const wrong = (what) => problems.push(`Entry ${i + 1} of \`gates.production_pins\` in ${root.file} ${what}, so it pins nothing.`)
    if (!isPlainObject(entry)) return wrong('is not an object with `remote` and `branch`')
    const extra = Object.keys(entry).find((key) => key !== 'remote' && key !== 'branch')
    if (extra !== undefined) return wrong(`sets \`${extra.replace(NOT_IN_AN_ADDRESS, '?').slice(0, KEY_SHOWN_MAX)}\`, and a pin has \`remote\` and \`branch\` and nothing else`)
    if (typeof entry.remote !== 'string' || !entry.remote.trim()) return wrong('has no `remote`')
    if (typeof entry.branch !== 'string' || !entry.branch) return wrong('has no `branch`')
    // The address is not repeated in the sentence: it may carry a password or a token.
    const key = remoteKey(entry.remote)
    if (key === null) return wrong('cannot be used: its `remote` is not a URL or an absolute path the harness can tell from another')
    if (!isBranchName(entry.branch)) return wrong('cannot be used: its `branch` is not the plain name of a branch')
    if (pinnedBy.has(key)) return wrong(`names ${key}, which entry ${pinnedBy.get(key)} pins already`)
    pinnedBy.set(key, i + 1)
    pins.push(Object.defineProperty({ key, branch: entry.branch }, 'address', { value: entry.remote.trim(), enumerable: false }))
  })
  return { state: 'pins', pins, problems, why: null }
}

/** Where a repository is pinned, as the end of a sentence about a pin found in a file that cannot pin. */
export function pinnedIn(file) {
  return typeof file === 'string' && file !== '' ? `a repository is pinned only in ${file}, which root owns` : 'a repository is pinned only in a root-owned settings file, and the harness reads none on this system'
}
