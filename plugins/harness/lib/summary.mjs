/**
 * A receipt as a short summary a person reads in a terminal or on an issue.
 *
 * The same text is printed and, when asked, posted. So it carries counts and
 * names only: no command line (one may hold a secret in an environment
 * assignment), no path outside the repository, no user name.
 */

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

function headline(receipt, issue) {
  if (receipt.issue !== null) {
    if (issue?.title) return [`Change receipt for #${receipt.issue} · ${issue.title}`, ...(issue.useCase ? [issue.useCase] : [])]
    if (!issue) return [`Change receipt for #${receipt.issue}`, "The issue's title was not looked up (--offline)."]
    return [`Change receipt for #${receipt.issue}`, `The issue's title could not be read: ${issue.error ?? 'the issue has no title'}.`]
  }
  if (receipt.branch) {
    return [`Change receipt for branch ${receipt.branch}`, 'No issue number was found in the branch name, so this receipt is filed under the branch name.']
  }
  return [`Change receipt for ${receipt.task}`, 'HEAD was on no branch, so no issue number was found and this receipt is filed under the commit.']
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
    `- Repository: ${receipt.remote ?? receipt.repo}${receipt.branch ? `, branch ${receipt.branch}` : ''}`,
    `- Rules: ${receipt.rules.sha256 ? `${receipt.rules.path} sha256 ${receipt.rules.sha256.slice(0, 12)}` : `${receipt.rules.path} was not found`}`,
    `- Commits: ${receipt.accepted_commit ? `accepted ${short(receipt.accepted_commit)}` : 'no commit yet'}, ${rollback}, ${uncommitted}`,
    `- Agents: ${mainText}; ${subagentText}`,
    `- Tools: ${plural(counts.tool_calls, 'call')}${tools.length ? ` (${tools.join(', ')})` : ''}`,
    `- Context: ${plural(counts.files_read, 'file')} read, ${plural(instructionFiles.length, 'instruction file')} loaded`,
    `- Tests: ${counts.test_commands ? `${plural(counts.test_commands, 'run')}, ${counts.tests_passed} passed, ${counts.tests_failed} failed${counts.tests_unknown ? `, ${counts.tests_unknown} result unknown` : ''} (${runners.join(', ')})` : 'none run'}`,
    `- Retries: ${counts.retries}`,
    `- Handoffs: ${handoffText(receipt, subagents)}`,
    `- User prompts: ${counts.user_prompts}, user corrections: ${counts.user_corrections}`,
    ...(counts.malformed_lines ? [`- Malformed transcript lines skipped: ${counts.malformed_lines}`] : []),
    `- Sessions: ${counts.sessions}, last updated ${receipt.updated_at}`,
  ]
  return `${lines.join('\n')}\n`
}
