/**
 * The rules about how a turn ends.
 *
 * Each check is handed what Claude Code tells a `Stop` or `SubagentStop` hook
 * and returns a finding when the turn should not end as it is. As with the
 * checks on a command, a check only finds: its rule's mode decides what is
 * done about it.
 *
 * A check that needs git and gets no answer finds nothing to hold the turn
 * for: it returns a finding marked `unchecked`, so the person can be told
 * what was not checked while the turn ends.
 *
 * @typedef {import('./tool.mjs').Finding} Finding
 */

import { existsSync } from 'node:fs'
import { ask as git, GitSilent } from './ask.mjs'
import { bareIssueNumbers } from './issue-number.mjs'

/** How many uncommitted files are listed before the rest are only counted. */
const LISTED = 30

/**
 * Files that differ from the last commit in the repository `cwd` is in:
 * modified, staged, deleted, renamed and new ones, but not ignored ones. Each
 * is a line as `git status --short` prints it, its path from the top of the
 * repository. A new folder is one line, however much is in it.
 */
function uncommitted(cwd) {
  if (!cwd || !existsSync(cwd)) return null
  const root = git(cwd, 'rev-parse', '--show-toplevel')
  if (!root) return null // not in a repository: there is nothing to commit to
  const lines = []
  // With -z a path is given as it is, never quoted, and a rename's old path is the entry after it.
  const entries = (git(root, 'status', '--porcelain=v1', '-z') ?? '').split('\0').filter(Boolean)
  for (let i = 0; i < entries.length; i += 1) {
    const state = entries[i].slice(0, 2)
    const moved = state.includes('R') || state.includes('C')
    lines.push(`${entries[i]}${moved ? ` (was ${entries[i + 1]})` : ''}`)
    if (moved) i += 1
  }
  return { root, lines }
}

/** A turn that ends with uncommitted files in the repository the hook was told the agent is in. */
function uncommittedFiles({ cwd }) {
  let found
  try {
    found = uncommitted(cwd)
  } catch (error) {
    if (!(error instanceof GitSilent)) throw error
    return [{ rule: 'uncommitted-files', unchecked: true, found: `git could not be asked about ${cwd}: ${error.message}` }]
  }
  if (!found?.lines.length) return []
  const { root, lines } = found
  const count = `${lines.length} uncommitted ${lines.length === 1 ? 'file' : 'files'} in ${root}:`
  const rest = lines.length > LISTED ? [`… and ${lines.length - LISTED} more`] : []
  return [
    {
      rule: 'uncommitted-files',
      found: [count, ...lines.slice(0, LISTED), ...rest].join('\n'),
      instead: 'commit them before the turn ends, each change in a commit of its own, with every file added by its path.',
    },
  ]
}

/** How many bare issue numbers are shown before the rest are only counted. */
const NAMED = 10

/** A turn whose last message names an issue by its number alone. */
function bareIssueNumber({ last_assistant_message: message }) {
  const bare = bareIssueNumbers(message)
  if (!bare.length) return []
  const count = `${bare.length} issue ${bare.length === 1 ? 'number' : 'numbers'} with no title in the last message:`
  const rest = bare.length > NAMED ? [`… and ${bare.length - NAMED} more`] : []
  return [
    {
      rule: 'bare-issue-number',
      found: [count, ...bare.slice(0, NAMED).map(({ number, context }) => `${number} in "${context}"`), ...rest].join('\n'),
      instead: 'say it again with the title of each issue after its number, as in `#12 · Title`. Read each title from its issue; do not write one from memory.',
    },
  ]
}

/** Every check made when a turn ends, in the order their findings are reported. */
export const STOP_CHECKS = [uncommittedFiles, bareIssueNumber]
