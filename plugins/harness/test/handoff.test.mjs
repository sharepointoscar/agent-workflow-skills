/**
 * #7 · [Task] Every finished task leaves a receipt of how it was produced.
 *
 * QA fixes, review findings and rule violations are not in any transcript as
 * numbers: the independent agent that counted them says so on the fixed last
 * line of its handoff, and the receipt reads that line. These tests replay
 * real hook runs against transcripts in the shape Claude Code writes.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { HANDOFF_FORMAT, formatHandoff, parseHandoff } from '../lib/handoff.mjs'
import { sandbox, stopPayload, subagentStopPayload } from './helpers/sandbox.mjs'
import { AGENT, SESSION, ended, shortSession } from './helpers/sessions.mjs'
import { Transcript, transcriptPaths } from './helpers/transcript.mjs'

const BRANCH = 'feat/7-receipt-probe'
const RECEIPT = 'receipts/shop/7.json'
const REPORT = 'Reviewed the change.\n\nTwo defects fixed, three findings left open.\n\nHARNESS-HANDOFF qa_fixes=2 review_findings=3 rule_violations=0'

const subagentOf = (receipt, agentId = AGENT) => receipt.agents.find((a) => a.agent_id === agentId)
const handoffTotals = ({ counts }) => ({ qa_fixes: counts.qa_fixes, review_findings: counts.review_findings, rule_violations: counts.rule_violations })

test('the receipt reads the QA fixes, review findings and rule violations from the last line of an independent agent\'s handoff', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', BRANCH)
  const session = shortSession(box, repo, BRANCH)

  // As seen live: when the subagent stops, its last message is in the hook's
  // payload and not yet in its transcript.
  ended(session.subagentStop(REPORT))

  const early = box.readReceipt(RECEIPT)
  assert.deepEqual(subagentOf(early).handoff, { qa_fixes: 2, review_findings: 3, rule_violations: 0 })
  assert.deepEqual(handoffTotals(early), { qa_fixes: 2, review_findings: 3, rule_violations: 0 })

  session.finish(REPORT)
  ended(session.stop())

  const receipt = box.readReceipt(RECEIPT)
  assert.deepEqual(subagentOf(receipt).handoff, { qa_fixes: 2, review_findings: 3, rule_violations: 0 })
  assert.equal(receipt.agents.find((a) => a.role === 'main').handoff, null, 'relaying a subagent\'s report is not the main agent reporting')
  assert.deepEqual(handoffTotals(receipt), { qa_fixes: 2, review_findings: 3, rule_violations: 0 }, 'counted once, however many stops read it')
})

test('the handoff line is read from the subagent\'s transcript when its own stop was never seen', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', BRANCH)
  const session = shortSession(box, repo, BRANCH)
  session.finish(REPORT)

  ended(session.stop())

  assert.deepEqual(subagentOf(box.readReceipt(RECEIPT)).handoff, { qa_fixes: 2, review_findings: 3, rule_violations: 0 })
})

test('a handoff read when the subagent stopped is kept if its last message never reaches its transcript', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', BRANCH)
  const session = shortSession(box, repo, BRANCH)
  ended(session.subagentStop(REPORT))

  // The session stops and the subagent's transcript still ends at its tool call.
  ended(session.stop())

  assert.deepEqual(subagentOf(box.readReceipt(RECEIPT)).handoff, { qa_fixes: 2, review_findings: 3, rule_violations: 0 })
})

test('an agent can say a count was not measured, and the totals add up only what agents did measure', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', BRANCH)
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  new Transcript({ sessionId: SESSION, cwd: repo, branch: BRANCH }).prompt('check the work').bash('echo probe', { result: 'probe' }).write(paths.main)

  const agents = [
    { id: 'aaaa000000000001', type: 'test-writer-fixer', report: 'QA done.\nHARNESS-HANDOFF qa_fixes=2 review_findings=na rule_violations=1' },
    { id: 'bbbb000000000002', type: 'code-reviewer', report: 'Review done.\nHARNESS-HANDOFF qa_fixes=na review_findings=4 rule_violations=2' },
    { id: 'cccc000000000003', type: 'general-purpose', report: 'Built it.' },
  ]
  for (const agent of agents) {
    new Transcript({ sessionId: SESSION, cwd: repo, branch: BRANCH, agentId: agent.id, agentType: agent.type }).prompt('go').bash('echo work', { result: 'work' }).write(paths.subagent(agent.id))
    ended(box.hook(subagentStopPayload({ sessionId: SESSION, transcriptPath: paths.main, agentTranscriptPath: paths.subagent(agent.id), cwd: repo, agentId: agent.id, agentType: agent.type, lastMessage: agent.report })))
  }

  const receipt = box.readReceipt(RECEIPT)
  assert.deepEqual(subagentOf(receipt, agents[0].id).handoff, { qa_fixes: 2, review_findings: null, rule_violations: 1 })
  assert.deepEqual(subagentOf(receipt, agents[1].id).handoff, { qa_fixes: null, review_findings: 4, rule_violations: 2 })
  assert.equal(subagentOf(receipt, agents[2].id).handoff, null, 'a builder that ends without the line reported nothing')
  assert.deepEqual(handoffTotals(receipt), { qa_fixes: 2, review_findings: 4, rule_violations: 3 })

  const shown = box.command(repo, ['--offline'])
  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /- Handoffs: QA fixes 2, review findings 4, rule violations 3 \(reported by 2 of 3 subagents\)/)
})

test('when no agent ends its handoff with the line the receipt says the counts were not reported, not that they were zero', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', BRANCH)
  const session = shortSession(box, repo, BRANCH)
  ended(session.subagentStop('All good, nothing to add.'))
  session.finish('All good, nothing to add.')
  ended(session.stop())

  const receipt = box.readReceipt(RECEIPT)
  assert.equal(subagentOf(receipt).handoff, null)
  assert.deepEqual(handoffTotals(receipt), { qa_fixes: null, review_findings: null, rule_violations: null })

  const shown = box.command(repo, ['--offline'])
  assert.match(shown.stdout, /- Handoffs: no agent reported QA fixes, review findings or rule violations/)
})

test('a line that is not the last line, or is not exactly in the fixed format, is not taken for a handoff', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', BRANCH)
  const session = shortSession(box, repo, BRANCH)

  ended(session.subagentStop('HARNESS-HANDOFF qa_fixes=2 review_findings=3 rule_violations=0\n\nOne more thought after the line.'))
  assert.equal(subagentOf(box.readReceipt(RECEIPT)).handoff, null, 'not the last line')

  for (const line of [
    'HARNESS-HANDOFF qa_fixes=2 review_findings=3',
    'HARNESS-HANDOFF review_findings=3 qa_fixes=2 rule_violations=0',
    'HARNESS-HANDOFF qa_fixes=-1 review_findings=3 rule_violations=0',
    'HARNESS-HANDOFF qa_fixes=two review_findings=3 rule_violations=0',
    'HARNESS-HANDOFF qa_fixes=2 review_findings=3 rule_violations=0 and more',
    'handoff: qa_fixes=2 review_findings=3 rule_violations=0',
  ]) {
    assert.equal(parseHandoff(`Report.\n${line}`), null, line)
  }
})

test('the line is still read when the agent wraps it in backticks or a code block', () => {
  const expected = { qa_fixes: 2, review_findings: 3, rule_violations: 0 }
  assert.deepEqual(parseHandoff(`Report.\n\`HARNESS-HANDOFF qa_fixes=2 review_findings=3 rule_violations=0\``), expected)
  assert.deepEqual(parseHandoff('Report.\n```\nHARNESS-HANDOFF qa_fixes=2 review_findings=3 rule_violations=0\n```\n'), expected)
  assert.deepEqual(parseHandoff('Report.\n**HARNESS-HANDOFF qa_fixes=2 review_findings=3 rule_violations=0**  \n\n'), expected)
})

test('the line an agent is told to write is the line the receipt reads back', () => {
  assert.equal(HANDOFF_FORMAT, 'HARNESS-HANDOFF qa_fixes=<n|na> review_findings=<n|na> rule_violations=<n|na>')
  const line = formatHandoff({ qa_fixes: 5, review_findings: null, rule_violations: 0 })
  assert.equal(line, 'HARNESS-HANDOFF qa_fixes=5 review_findings=na rule_violations=0')
  assert.deepEqual(parseHandoff(`Done.\n${line}`), { qa_fixes: 5, review_findings: null, rule_violations: 0 })
  assert.equal(parseHandoff(''), null)
  assert.equal(parseHandoff(null), null)
})

test('a session that is itself the independent agent reports through its own last message', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', BRANCH)
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  const main = new Transcript({ sessionId: SESSION, cwd: repo, branch: BRANCH })
  main.prompt('review this branch').bash('npm test', { result: 'all passing' }).write(paths.main)

  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo, lastMessage: 'Reviewed.\nHARNESS-HANDOFF qa_fixes=na review_findings=1 rule_violations=0' })))

  const receipt = box.readReceipt(RECEIPT)
  assert.deepEqual(receipt.agents[0].handoff, { qa_fixes: null, review_findings: 1, rule_violations: 0 })
  assert.deepEqual(handoffTotals(receipt), { qa_fixes: null, review_findings: 1, rule_violations: 0 })
})

test('a subagent that delivers its report through the SubagentHandback tool is read the same way', (t) => {
  // The shape is the documented one (the report is the tool's `message`
  // input). It has not been seen in a live transcript.
  const box = sandbox(t)
  const repo = box.repo('shop', BRANCH)
  const session = shortSession(box, repo, BRANCH)
  session.sub.tool('SubagentHandback', { message: REPORT }, { result: 'delivered' }).flush(session.paths.subagent(AGENT))

  ended(session.stop())

  assert.deepEqual(subagentOf(box.readReceipt(RECEIPT)).handoff, { qa_fixes: 2, review_findings: 3, rule_violations: 0 })
})

test('a handoff line an agent writes in the middle of its work, before it calls a tool, is not taken for its report', (t) => {
  // Seen live on 2.1.311: an agent wrote the line, then called a tool, then
  // ended its turn with something else. Only the message that ends a turn
  // can carry the handoff.
  const box = sandbox(t)
  const repo = box.repo('shop', BRANCH)
  const session = shortSession(box, repo, BRANCH)
  session.sub.narrate('HARNESS-HANDOFF qa_fixes=9 review_findings=9 rule_violations=9').bash('echo more', { result: 'more' }).say('Built it.').flush(session.paths.subagent(AGENT))

  ended(session.stop())

  const receipt = box.readReceipt(RECEIPT)
  assert.equal(subagentOf(receipt).handoff, null)
  assert.deepEqual(handoffTotals(receipt), { qa_fixes: null, review_findings: null, rule_violations: null })
  assert.deepEqual(subagentOf(receipt).tools, { Bash: 2 }, 'the work around the line is counted as usual')
})
