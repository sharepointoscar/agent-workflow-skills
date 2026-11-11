/**
 * The little the harness asks of GitHub, through the `gh` CLI: an issue's
 * title to print beside its number, and, only when a person asks, one comment.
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

/**
 * An issue's title and use case. Reads only. Returns
 * `{ title, useCase, error }`; when GitHub cannot be asked, `title` is `null`
 * and `error` says why in a few words.
 */
export function issueInfo(repoRoot, number) {
  let out
  try {
    out = execFileSync('gh', ['issue', 'view', String(number), '--json', 'title,body'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10000,
    })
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

/**
 * Post `body` as one comment on issue `number`. This writes to GitHub, so it
 * is called only when a person asked for it by name; no hook calls it.
 * Every call adds a comment: asking twice posts twice.
 *
 * Returns `{ ok, url, error }`. `url` is what gh printed, the comment's address.
 */
export function postIssueComment(repoRoot, number, body) {
  const done = spawnSync('gh', ['issue', 'comment', String(number), '--body-file', '-'], { cwd: repoRoot, input: body, encoding: 'utf8', timeout: 30000 })
  if (done.error) return { ok: false, url: null, error: done.error.code === 'ENOENT' ? 'the gh CLI is not installed' : done.error.message }
  if (done.status !== 0) return { ok: false, url: null, error: done.stderr.trim().split('\n')[0] || `gh exited with ${done.status}` }
  return { ok: true, url: done.stdout.trim() || null, error: null }
}
