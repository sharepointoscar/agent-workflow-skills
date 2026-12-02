/**
 * Where a path leads, and whether two paths lead to the same place.
 *
 * A file is protected by where it is, and a path can be spelled many ways
 * that end there: through `..`, through a link, by a second name for the same
 * file, in other letter case on a disk that does not tell case apart. So a
 * path is never compared as it is written. It is compared by every place it
 * may lead to.
 *
 * Nothing here needs the path to exist: the place a file would be created
 * is found the same way as the place of a file that is there.
 */

import { lstatSync, readlinkSync, statSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'

/** More links than this on the way and the path is taken to go round in a circle. */
const LINKS_MAX = 40

/** What the link at `path` points at, or `null` when nothing there is a link. What cannot be looked at is not a link. */
function linkAt(path) {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null
  } catch {
    return null
  }
}

/**
 * The absolute `path` as the system walks it: every link on the way followed,
 * and `..` taken as the parent of where the walk stands, which after a link
 * is the parent of the place the link leads to and not of the link. A part
 * that does not exist cannot be a link and is kept as written.
 *
 * With `entry`, a link in the last place is not followed: the result is the
 * directory entry the path names, rather than what that entry points at.
 * Returns `null` when the links go round in a circle.
 */
export function walked(path, { entry = false } = {}) {
  let rest = path.split('/')
  let at = '/'
  let links = 0
  while (rest.length) {
    const part = rest.shift()
    if (part === '' || part === '.') continue
    if (part === '..') {
      at = dirname(at)
      continue
    }
    const next = at === '/' ? `/${part}` : `${at}/${part}`
    const last = rest.every((later) => later === '' || later === '.')
    const link = entry && last ? null : linkAt(next)
    if (link === null) {
      at = next
      continue
    }
    links += 1
    if (links > LINKS_MAX) return null
    if (isAbsolute(link)) at = '/'
    rest = [...link.split('/'), ...rest]
  }
  return at
}

/** A path with what a disk may not tell apart made the same: letter case, and the two ways of writing an accented letter. */
const folded = (path) => path.normalize('NFC').toLowerCase()

/** The file or directory `path` is now, as the disk numbers it, or `null` when nothing is there. */
function identity(path) {
  try {
    const { dev, ino } = statSync(path)
    return `${dev}:${ino}`
  } catch {
    return null
  }
}

/**
 * Everything the absolute `path` may lead to.
 *
 * `names` holds the path read three ways: with `..` taken off the text, as a
 * program does that tidies a path before it opens it; as the system walks
 * it; and as the system walks it up to its last part, which is the entry a
 * rename or a removal acts on. A tool may read a path either of the first
 * two ways and which one is not known here, so both count. `identity` is the
 * file that is there now, which a second name for the same file shares.
 */
export function reach(path) {
  const names = new Set([resolve(path), walked(path), walked(path, { entry: true })].filter((name) => name !== null).map(folded))
  return { names, identity: identity(path) }
}

/** Whether two results of `reach` lead to the same place: by any name, or by being the same file. */
export function samePlace(a, b) {
  if (a.identity !== null && a.identity === b.identity) return true
  for (const name of a.names) if (b.names.has(name)) return true
  return false
}
