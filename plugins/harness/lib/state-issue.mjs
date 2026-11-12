/**
 * The issue's title and use case, as the state keeps them.
 *
 * They are read from GitHub once, at the first record for a task that is an
 * issue, and stored with the state, so that every later session is told the
 * number, the title and the use case without GitHub being asked again. When
 * GitHub cannot answer, the state is recorded all the same and says why the
 * title is not known.
 *
 * What GitHub gives is text someone typed into an issue. It is stored as one
 * line, without the characters that do not show (`oneLine()`), and bounded,
 * and a session is handed it quoted, as data.
 */

import { execFileSync } from 'node:child_process'
import { useCaseOf } from './github.mjs'
import { oneLine } from './state.mjs'

/** The longest title and use case kept. GitHub caps a title at 256 characters; a use case is cut to whole sentences by `useCaseOf()`. */
export const TITLE_MAX = 300
export const USE_CASE_MAX = 600

/** How long `gh` is waited for: as long as `issueInfo()` in `github.mjs` waits. */
const GH_TIMEOUT_MS = 10000

/**
 * An issue's title and use case asked of GitHub, read only, as `issueInfo()`
 * in `github.mjs` asks: in the checkout `cwd`, where `gh` reads the host and
 * the repository from the remotes, or by the repository's name `repo`, with
 * `--repo`, for work named by a `HARNESS-TASK` line in no checkout of it.
 *
 * The lookup runs inside a tool call, and the agent waits for it. So a `gh`
 * that has not answered when the wait runs out is ended with SIGKILL, not
 * asked to stop: the signal a wait sends by default, SIGTERM, can be ignored,
 * and a `gh` that ignored it held the tool call for as long as it ran.
 * Nothing is lost by it: `gh issue view` only reads.
 */
function askGitHub(number, { cwd, repo }) {
  let out
  try {
    out = execFileSync('gh', ['issue', 'view', String(number), ...(repo ? ['--repo', repo] : []), '--json', 'title,body'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: GH_TIMEOUT_MS, killSignal: 'SIGKILL' })
  } catch (error) {
    return { title: null, useCase: null, error: error.code === 'ENOENT' ? 'the gh CLI is not installed' : 'gh could not read the issue' }
  }
  try {
    const { title, body } = JSON.parse(out)
    return { title: typeof title === 'string' && title ? title : null, useCase: useCaseOf(body), error: null }
  } catch {
    return { title: null, useCase: null, error: 'gh answered with something that is not JSON' }
  }
}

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
  if (ctx.root) found = askGitHub(number, { cwd: ctx.root })
  else if (ctx.remote && ctx.host) found = askGitHub(number, { repo: `${ctx.host}/${ctx.remote}` })
  else found = { title: null, useCase: null, error: 'the HARNESS-TASK line names no host and no checkout of the repository was found, so GitHub was not asked' }
  const title = bounded(found.title, TITLE_MAX)
  return { title, use_case: title ? bounded(found.useCase, USE_CASE_MAX) : null, error: title ? null : (found.error ?? 'the issue has no title'), looked_up_at: now }
}
