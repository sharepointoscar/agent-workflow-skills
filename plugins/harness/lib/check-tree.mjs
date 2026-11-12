/**
 * The declared files of a task as they are on disk at one moment, kept as a
 * digest per file.
 *
 * A transcript shows the edits the file tools made and the writes a command
 * line spells out. It does not show what a script, a patch or a code
 * generator changed. So the harness does not guess: it notes the declared
 * files when the check is declared and before every run of the declared test
 * and of the suite, and compares one note with the next. A file whose digest
 * differs between two notes changed between them, whoever changed it.
 *
 * Only files that differ from the commit the check was declared on, or are
 * new and not ignored, are in a note: a file that is not in it is as it was
 * at that commit. What is kept of a file is a digest, never its text.
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { git } from './git.mjs'

/** The tree git compares against when the work started from no commit at all. */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
/** How many notes a check keeps besides the one made when it was declared. */
export const TREES_MAX = 200

/**
 * Every file of the checkout at `root` that differs from the commit `base`,
 * committed or not, and every new file git does not ignore, sorted; or
 * `null` when git could not say.
 */
export function changedSince(root, base) {
  const differing = git(root, 'diff', '--name-only', '--no-renames', '-z', base ?? EMPTY_TREE)
  const untracked = git(root, 'ls-files', '--others', '--exclude-standard', '-z')
  if (differing === null || untracked === null) return null
  return [...new Set(`${differing}\0${untracked}`.split('\0').filter(Boolean))].sort()
}

/** What stands for a file in a note: a digest of what it holds, `gone` when it is not there, or why it could not be read. */
function digestOf(path) {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 32)
  } catch (error) {
    return error.code === 'ENOENT' ? 'gone' : `unread:${error.code ?? 'unknown'}`
  }
}

/**
 * The note of the files `owns` says are declared, as they are now in the
 * checkout at `root`: `{ <file>: <digest> }`, or `null` when git could not
 * say which files differ from `base`.
 */
export function treeOf(root, base, owns) {
  const changed = changedSince(root, base)
  if (changed === null) return null
  return Object.fromEntries(changed.filter(owns).map((file) => [file, digestOf(join(root, file))]))
}

/** The files that are not the same in the notes `a` and `b`, sorted. */
export function treeChanges(a, b) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((file) => a[file] !== b[file]).sort()
}
