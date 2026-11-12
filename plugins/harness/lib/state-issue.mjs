/**
 * The issue's title and use case, as the state keeps them.
 *
 * They are read from GitHub once, at the first record for a task that is an
 * issue, and stored with the state, so that every later session is told the
 * number, the title and the use case without GitHub being asked again. When
 * GitHub cannot answer, the state is recorded all the same and says why the
 * title is not known.
 *
 * GitHub is asked by `askIssue()` in `github.mjs`, which ends a `gh` that
 * outlives the wait. What GitHub gives is text someone typed into an issue.
 * It is stored as one line, without the characters that do not show
 * (`oneLine()`), and bounded, and a session is handed it quoted, as data.
 */

import { askIssue } from './github.mjs'
import { oneLine } from './state.mjs'

/** The longest title and use case kept. GitHub caps a title at 256 characters; a use case is cut to whole sentences by `useCaseOf()`. */
export const TITLE_MAX = 300
export const USE_CASE_MAX = 600

/** `text` as one line of at most `max` characters, or `null` when nothing is left of it. */
function bounded(text, max) {
  const line = oneLine(text)
  if (!line) return null
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/**
 * What the state stores of issue `number` of the repository `ctx`, the
 * context of a checkout from `repoContext()` or of the repository a line
 * names: `{ title, use_case, error, looked_up_at }`. `title` is `null` when
 * GitHub could not say, and `error` then says why in a few words.
 */
export function lookUpIssue(ctx, number, now = new Date().toISOString()) {
  let found
  // With no checkout, GitHub is asked by the repository's full name, and never on a host nobody named.
  if (ctx.root) found = askIssue(number, { cwd: ctx.root })
  else if (ctx.remote && ctx.host) found = askIssue(number, { repo: `${ctx.host}/${ctx.remote}` })
  else found = { title: null, useCase: null, error: 'the HARNESS-TASK line names no host and no checkout of the repository was found, so GitHub was not asked' }
  const title = bounded(found.title, TITLE_MAX)
  return { title, use_case: title ? bounded(found.useCase, USE_CASE_MAX) : null, error: title ? null : (found.error ?? 'the issue has no title'), looked_up_at: now }
}
