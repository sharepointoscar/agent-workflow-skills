/**
 * A receipt as a short summary a person reads in a terminal or on an issue.
 *
 * The same text is printed and, when asked, posted. So it carries counts and
 * names only: no command line (one may hold a secret in an environment
 * assignment), no path outside the repository, no user name.
 */

import { filedLine } from './receipt.mjs'

const short = (sha) => (sha ? sha.slice(0, 7) : null)
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`
const unique = (values) => [...new Set(values)]
const list = (values, none) => (values.length ? values.join(', ') : none)

/** `claude-x (effort medium)` for the runs given. */
function modelsAndEffort(runs) {
  const models = list(unique(runs.flatMap((r) => r.models)), 'model not recorded')
  const efforts = unique(runs.flatMap((r) => r.effort))
  return efforts.length ? `${models} (effort ${efforts.join(', ')})` : models
}

/**
 * The repository of a receipt as it is shown: `host/owner/name` when the
 * receipt says its host, `owner/name` when it does not, and the folder name
 * for a repository with no remote.
 */
const repoOf = (receipt) => (receipt.remote ? (receipt.host ? `${receipt.host}/${receipt.remote}` : receipt.remote) : receipt.repo)

/**
 * Said after the repository of a receipt whose host nothing told: one filed
 * by a `HARNESS-TASK` line that names no host, for a repository no checkout
 * of which was found, or one written before receipts were filed by host.
 */
const hostNote = (receipt) => (receipt.remote && !receipt.host ? ', host not known' : '')

function headline(receipt, issue) {
  if (receipt.issue !== null) {
    if (issue?.title) return [`Change receipt for #${receipt.issue} · ${issue.title}`, ...(issue.useCase ? [issue.useCase] : [])]
    if (!issue) return [`Change receipt for #${receipt.issue}`, "The issue's title was not looked up (--offline)."]
    return [`Change receipt for #${receipt.issue}`, `The issue's title could not be read: ${issue.error ?? 'the issue has no title'}.`]
  }
  if (receipt.feature) {
    const named = receipt.branch ? `the branch ${receipt.branch} is named for it` : 'the task is named for it'
    return [`Change receipt for feature ${receipt.feature}`, `${receipt.feature} is a feature number, not an issue: ${named}, so this receipt is filed under the feature number.`]
  }
  if (receipt.branch) {
    return [`Change receipt for branch ${receipt.branch}`, 'No issue number was found in the branch name, so this receipt is filed under the branch name.']
  }
  return [`Change receipt for ${receipt.task}`]
}

/** What the independent agents reported on their handoff lines. */
function handoffText(receipt, subagents) {
  const reporters = receipt.agents.filter((a) => a.handoff)
  if (!reporters.length) return 'no agent reported QA fixes, review findings or rule violations'
  const say = (count) => (count === null ? 'not measured' : count)
  const { qa_fixes: fixes, review_findings: findings, rule_violations: violations } = receipt.counts
  const fromSubagents = reporters.filter((a) => a.role === 'subagent').length
  const who = fromSubagents === reporters.length ? `${fromSubagents} of ${plural(subagents.length, 'subagent')}` : plural(reporters.length, 'agent')
  return `QA fixes ${say(fixes)}, review findings ${say(findings)}, rule violations ${say(violations)} (reported by ${who})`
}

/**
 * The check of the task as the receipt holds it: one line with the state and
 * the exit code of the red run, the green run and the suite run, then one
 * line per acceptance check with `pass`, `fail` or `unverified`. No line for
 * a receipt written before the check was kept. The id of a check is text an
 * agent declared: it is quoted, and nothing else an agent wrote is shown.
 */
function checkLines(check) {
  if (check === undefined) return []
  if (check === null) return ['- Check: none declared']
  if (check.state === 'unreadable') return ['- Check: the check file could not be read']
  const run = (name, kept) => `${name} ${kept ? `exit ${kept.exit}` : 'not seen'}`
  return [
    `- Check: ${check.state}, ${run('red run', check.red_run)}, ${run('green run', check.green_run)}, ${run('suite run', check.suite_run)}`,
    ...(check.checks ?? []).map((each, i) => `    ${i + 1}. ${JSON.stringify(String(each.id))}: ${['pass', 'fail'].includes(each.result) ? each.result : 'unverified'}`),
  ]
}

/** The repair rounds the task used, out of its limit, and how many a person released: nothing for a receipt that holds no rounds. */
function roundsLines(rounds) {
  if (rounds === undefined || rounds === null) return []
  const released = rounds.releases?.length ?? 0
  return [`- Rounds: ${rounds.used} of ${rounds.limit} used${released > 0 ? `, released ${released}` : ''}`]
}

/**
 * Render `receipt` as text. `issue` is what `issueInfo()` returned for the
 * receipt's issue, or `null` when GitHub was not asked.
 */
export function renderSummary(receipt, issue = null) {
  const counts = receipt.counts
  const mains = receipt.agents.filter((a) => a.role === 'main')
  const subagents = receipt.agents.filter((a) => a.role === 'subagent')

  const byType = new Map()
  for (const agent of subagents) {
    const type = agent.agent_type ?? 'type not recorded'
    byType.set(type, [...(byType.get(type) ?? []), agent])
  }
  const subagentText = byType.size
    ? `${plural(subagents.length, 'subagent')}: ${[...byType].map(([type, runs]) => `${type} ×${runs.length} on ${modelsAndEffort(runs)}`).join('; ')}`
    : 'no subagents'
  const mainText = mains.length ? `main agent on ${modelsAndEffort(mains)}` : 'main agent not recorded'

  const tools = Object.entries(receipt.tools).map(([name, count]) => `${name} ${count}`)
  const runners = unique(receipt.agents.flatMap((a) => a.test_commands.map((t) => t.runner)))
  const instructionFiles = unique(receipt.agents.flatMap((a) => a.instructions.map((i) => i.path)))

  const rollback = receipt.rollback_commit ? `roll back to ${short(receipt.rollback_commit)} (${receipt.rollback_basis})` : `no rollback commit (${receipt.rollback_basis})`
  const uncommitted = receipt.uncommitted_files === null ? 'uncommitted files not counted' : `${plural(receipt.uncommitted_files, 'file')} uncommitted`

  const lines = [
    ...headline(receipt, issue),
    '',
    `- Repository: ${repoOf(receipt)}${hostNote(receipt)}${receipt.branch ? `, branch ${receipt.branch}` : ''}`,
    `- Rules: ${receipt.rules.sha256 ? `${receipt.rules.path} sha256 ${receipt.rules.sha256.slice(0, 12)}` : `${receipt.rules.path} was not found`}`,
    `- Commits: ${receipt.accepted_commit ? `accepted ${short(receipt.accepted_commit)}` : 'no commit yet'}, ${rollback}, ${uncommitted}`,
    `- Agents: ${mainText}; ${subagentText}`,
    `- Tools: ${plural(counts.tool_calls, 'call')}${tools.length ? ` (${tools.join(', ')})` : ''}`,
    `- Context: ${plural(counts.files_read, 'file')} read, ${plural(instructionFiles.length, 'instruction file')} loaded`,
    `- Tests: ${counts.test_commands ? `${plural(counts.test_commands, 'run')}, ${counts.tests_passed} passed, ${counts.tests_failed} failed${counts.tests_unknown ? `, ${counts.tests_unknown} result unknown` : ''} (${runners.join(', ')})` : 'none run'}`,
    ...checkLines(receipt.check),
    `- Retries: ${counts.retries}`,
    ...roundsLines(receipt.rounds),
    `- Handoffs: ${handoffText(receipt, subagents)}`,
    `- User prompts: ${counts.user_prompts}, user corrections: ${counts.user_corrections}`,
    ...(counts.malformed_lines ? [`- Malformed transcript lines skipped: ${counts.malformed_lines}`] : []),
    `- Sessions: ${counts.sessions}, last updated ${receipt.updated_at}`,
    filedLine(receipt),
  ]
  return `${lines.join('\n')}\n`
}

/** What a receipt is the receipt of: an issue by its number, a feature by its number, else the branch. */
const taskOf = (receipt) => (receipt.issue !== null ? `#${receipt.issue}` : receipt.feature ? `feature ${receipt.feature}` : receipt.branch ? `the branch ${receipt.branch}` : receipt.task)
const nameOf = (receipt) => `${taskOf(receipt)} in ${repoOf(receipt)}`

/**
 * The repository of a receipt as two receipts are matched by it: owner and
 * name in lower case, since GitHub treats `Acme/Shop` and `acme/shop` as one
 * repository; a repository with no remote by its folder's name as it is
 * spelled.
 */
const matchedBy = (receipt) => (receipt.remote ? receipt.remote.toLowerCase() : receipt.repo)

/**
 * Whether two receipts are of one task: the same task of the same repository
 * on the same host, the owner and the name in any letter case. A receipt
 * that does not say its host is not told apart from the other by the host.
 */
const isOneTask = (a, b) => taskOf(a) === taskOf(b) && matchedBy(a) === matchedBy(b) && (!a.host || !b.host || a.host === b.host)

/** The headline of a comparison: the task, by number, title and use case when GitHub was asked. */
function comparedTask(receipt, issue) {
  if (receipt.issue === null) return [`Comparing two runs of ${taskOf(receipt)}`]
  if (issue?.title) return [`Comparing two runs of #${receipt.issue} · ${issue.title}`, ...(issue.useCase ? [issue.useCase] : [])]
  if (!issue) return [`Comparing two runs of #${receipt.issue}`]
  return [`Comparing two runs of #${receipt.issue}`, `The issue's title could not be read: ${issue.error ?? 'the issue has no title'}.`]
}

/** One row of a comparison: the two values and what separates them. A count no agent reported is `null`. */
function comparedRow(name, a, b) {
  const [inA, inB] = [Number.isFinite(a), Number.isFinite(b)]
  const difference = inA && inB ? (b === a ? 'same' : b > a ? `+${b - a}` : `-${a - b}`) : inA ? 'not reported in B' : inB ? 'not reported in A' : 'not reported in either'
  return { cells: [name, inA ? String(a) : '-', inB ? String(b) : '-', difference], differs: inA !== inB || (inA && a !== b) }
}

/** Rows as a table: the first column to the left, the two values to the right. */
function table(rows) {
  const width = (column) => Math.max(...rows.map((row) => row[column].length))
  const [name, a, b] = [width(0), width(1), width(2)]
  return rows.map((row) => `${row[0].padEnd(name)}  ${row[1].padStart(a)}  ${row[2].padStart(b)}  ${row[3]}`)
}

/**
 * Two receipts side by side, count for count. `labels` says where each came
 * from, A then B. `issue` is what `issueInfo()` returned for the task's
 * issue, or `null` when GitHub was not asked.
 *
 * Every count of a receipt has a row, in the receipt's own order, with the
 * value in A, the value in B and the difference: `same`, how many more or
 * fewer B has than A, or which of the two did not report it. The tools follow
 * by name. Like the summary, it holds counts and names only.
 */
export function renderComparison(a, b, { labels, issue = null }) {
  const about = (receipt) => {
    const rules = receipt.rules.sha256 ? `rules sha256 ${receipt.rules.sha256.slice(0, 12)}` : 'no rules file found'
    return `   ${repoOf(receipt)}${hostNote(receipt)}${receipt.branch ? `, branch ${receipt.branch}` : ''}, ${receipt.accepted_commit ? `accepted ${short(receipt.accepted_commit)}` : 'no commit'}, ${rules}, last updated ${receipt.updated_at}`
  }
  const sameOrNot = (x, y) => (x === y ? 'the same in A and B' : 'different in A and B')

  const names = unique([...Object.keys(a.counts), ...Object.keys(b.counts)])
  const counts = names.map((name) => comparedRow(name, a.counts[name], b.counts[name]))
  const tools = unique([...Object.keys(a.tools), ...Object.keys(b.tools)]).sort().map((name) => comparedRow(name, a.tools[name] ?? 0, b.tools[name] ?? 0))
  const differing = counts.filter((row) => row.differs).length

  const lines = [
    ...comparedTask(a, issue),
    ...(isOneTask(a, b) ? [] : [`A is the receipt of ${nameOf(a)} and B is the receipt of ${nameOf(b)}: these are not two runs of one task.`]),
    '',
    `A: ${labels[0]}`,
    about(a),
    `B: ${labels[1]}`,
    about(b),
    `Rules: ${sameOrNot(a.rules.sha256, b.rules.sha256)}`,
    `Accepted commit: ${sameOrNot(a.accepted_commit, b.accepted_commit)}`,
    '',
    ...table([['Count', 'A', 'B', 'Difference (B against A)'], ...counts.map((row) => row.cells)]),
    ...(tools.length ? ['', ...table([['Tool', 'A', 'B', 'Difference (B against A)'], ...tools.map((row) => row.cells)])] : []),
    '',
    differing ? `${differing} of ${counts.length} counts differ.` : `0 of ${counts.length} counts differ: the two runs came out the same count for count.`,
  ]
  return `${lines.join('\n')}\n`
}
