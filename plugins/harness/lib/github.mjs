/**
 * The little the harness asks of GitHub, through the `gh` CLI.
 *
 * `gh` is run in the repository, without a shell, so it resolves the host and
 * the repository from the remotes the way it does for the person.
 */

import { execFileSync } from 'node:child_process'

const clip = (text, max = 400) => (text.length > max ? `${text.slice(0, max)}…` : text)

/**
 * The first paragraph under an issue's `## Use case` heading, on one line, or
 * `null` when the issue has no such section.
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
  return paragraph.length ? clip(paragraph.join(' ')) : null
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
