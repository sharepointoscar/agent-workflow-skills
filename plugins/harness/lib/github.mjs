/**
 * The little the harness asks of GitHub, through the `gh` CLI: an issue's
 * title to print beside its number, and, only when a person asks, one comment
 * that holds the receipt, replaced when the receipt is posted again.
 *
 * `gh` is run in the repository, without a shell, so it resolves the host and
 * the repository from the remotes the way it does for the person.
 */

import { execFileSync, spawnSync } from 'node:child_process'

const USE_CASE_MAX = 300
const SENTENCE_MAX = 600

/**
 * `text` cut to whole sentences: the first one always, then as many more as
 * keep the total within `max` characters. Only a first sentence longer than
 * `SENTENCE_MAX` is cut inside, at a word.
 */
function fit(text, max = USE_CASE_MAX) {
  if (text.length <= max) return text
  const [first, ...rest] = text.split(/(?<=[.!?])\s+/)
  if (first.length > SENTENCE_MAX) return `${first.slice(0, first.lastIndexOf(' ', SENTENCE_MAX))}…`
  let kept = first
  for (const sentence of rest) {
    if (kept.length + 1 + sentence.length > max) break
    kept = `${kept} ${sentence}`
  }
  return kept
}

/**
 * The first paragraph under an issue's `## Use case` heading, on one line and
 * cut to whole sentences when long, or `null` when the issue has no such
 * section.
 */
export function useCaseOf(body) {
  const lines = String(body ?? '').split(/\r?\n/)
  const start = lines.findIndex((line) => /^#{1,6}\s+use case\s*$/i.test(line))
  if (start < 0) return null
  const paragraph = []
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line)) break
    if (!line.trim()) {
      if (paragraph.length) break
      continue
    }
    paragraph.push(line.trim())
  }
  return paragraph.length ? fit(paragraph.join(' ')) : null
}

/** How long `gh` is waited for when an issue's title is asked. */
const ISSUE_TIMEOUT_MS = 10000

/**
 * An issue's title and use case asked of GitHub, read only: in the checkout
 * `cwd`, where `gh` reads the host and the repository from the remotes, or by
 * the repository's name `repo`, with `--repo`, for work named by a
 * `HARNESS-TASK` line in no checkout of it. Returns
 * `{ title, useCase, error }`; when GitHub cannot be asked, `title` is `null`
 * and `error` says why in a few words.
 *
 * Whoever asks waits for the answer: an agent inside a tool call, a person
 * at a command. So a `gh` that has not answered when the wait runs out is
 * ended with SIGKILL, not asked to stop: the signal a wait sends by default,
 * SIGTERM, can be ignored, and a `gh` that ignored it held the caller for as
 * long as it ran. Nothing is lost by it: `gh issue view` only reads.
 */
export function askIssue(number, { cwd, repo } = {}) {
  let out
  try {
    out = execFileSync('gh', ['issue', 'view', String(number), ...(repo ? ['--repo', repo] : []), '--json', 'title,body'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: ISSUE_TIMEOUT_MS, killSignal: 'SIGKILL' })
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

/** The title and use case of issue `number` of the repository checked out at `repoRoot`: `askIssue()` there. */
export function issueInfo(repoRoot, number) {
  return askIssue(number, { cwd: repoRoot })
}

/**
 * The last line of every receipt comment the harness posts: an HTML comment,
 * which GitHub does not show. It is how the harness knows a comment as its
 * own when the receipt is posted again.
 */
export const RECEIPT_MARKER = '<!-- harness:receipt -->'

const firstLine = (text) => String(text ?? '').trim().split('\n')[0]

/** Run `gh` in the repository with `input` on standard input. Returns `{ out, error }`. */
function gh(repoRoot, args, input) {
  const done = spawnSync('gh', args, { cwd: repoRoot, input, encoding: 'utf8', timeout: 30000 })
  if (done.error) return { out: null, error: done.error.code === 'ENOENT' ? 'the gh CLI is not installed' : done.error.message }
  if (done.status !== 0) return { out: null, error: firstLine(done.stderr) || `gh exited with ${done.status}` }
  return { out: done.stdout, error: null }
}

/**
 * Post `body` as the receipt comment on issue `number`. This writes to
 * GitHub, so it is called only when a person asked for it by name; no hook
 * calls it.
 *
 * An issue holds one receipt comment. The first call adds it, with
 * `RECEIPT_MARKER` as its last line. A later call replaces the text of that
 * comment instead of adding another. The comment replaced is the latest one
 * that the account `gh` is signed in as wrote and whose last line is the
 * marker; no other comment is ever touched: not one somebody else wrote, with
 * or without the marker, and not one that only quotes or mentions it.
 *
 * The comments are read first. When they cannot be read, or the earlier
 * comment cannot be replaced, nothing is posted: adding a comment blind would
 * pile up a second receipt.
 *
 * Returns `{ ok, url, replaced, error }`. `url` is the comment's address.
 */
export function postIssueComment(repoRoot, number, body) {
  // A blank line first, so the marker is a block of its own and never part of the summary's last list item.
  const marked = `${body.trimEnd()}\n\n${RECEIPT_MARKER}\n`

  const listed = gh(repoRoot, ['issue', 'view', String(number), '--json', 'comments'])
  let comments
  try {
    comments = listed.error ? null : JSON.parse(listed.out).comments
  } catch {
    comments = null
  }
  if (!Array.isArray(comments)) return { ok: false, url: null, replaced: false, error: `the comments on #${number} could not be read (${listed.error ?? 'gh answered with something that is not a list of comments'}), so nothing was posted` }

  const own = comments.filter((c) => c?.viewerDidAuthor === true && typeof c.body === 'string' && c.body.trimEnd().split('\n').at(-1) === RECEIPT_MARKER).at(-1)
  if (!own) {
    const added = gh(repoRoot, ['issue', 'comment', String(number), '--body-file', '-'], marked)
    if (added.error) return { ok: false, url: null, replaced: false, error: `gh could not comment on #${number}: ${added.error}` }
    return { ok: true, url: added.out.trim() || null, replaced: false, error: null }
  }

  // GitHub edits a comment by the number at the end of its address.
  const id = /#issuecomment-(\d+)$/.exec(String(own.url ?? ''))?.[1]
  if (!id) return { ok: false, url: null, replaced: true, error: `gh could not replace the receipt comment on #${number}: its address does not give its number` }
  const edited = gh(repoRoot, ['api', '--method', 'PATCH', `repos/{owner}/{repo}/issues/comments/${id}`, '--input', '-'], JSON.stringify({ body: marked }))
  if (edited.error) return { ok: false, url: null, replaced: true, error: `gh could not replace the receipt comment on #${number}: ${edited.error}` }
  return { ok: true, url: own.url, replaced: true, error: null }
}
