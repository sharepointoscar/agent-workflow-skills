/**
 * #7 · [Task] Every finished task leaves a receipt of how it was produced.
 *
 * The five steps of the issue's "How to test", run against the real hook
 * script, real git repositories and transcripts in the shape Claude Code
 * writes. Each test name says what a person can now do.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sandbox, stopPayload, subagentStopPayload } from './helpers/sandbox.mjs'
import { AGENT, SESSION, ended, shortSession } from './helpers/sessions.mjs'
import { MODEL, Transcript, transcriptPaths } from './helpers/transcript.mjs'

test('after a session on a branch named for an issue stops, a person finds one receipt for that issue naming the model, the subagent type and the Bash tool', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const session = shortSession(box, repo, 'feat/7-receipt-probe')

  ended(session.subagentStop())
  session.finish()
  ended(session.stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json'])
  const receipt = box.readReceipt('receipts/shop/7.json')

  assert.equal(receipt.issue, 7)
  assert.equal(receipt.task, '7')
  assert.equal(receipt.repo, 'shop')
  assert.equal(receipt.branch, 'feat/7-receipt-probe')
  assert.deepEqual(receipt.session_ids, [SESSION])

  const main = receipt.agents.find((a) => a.role === 'main')
  const subagent = receipt.agents.find((a) => a.role === 'subagent')
  assert.deepEqual(main.models, [MODEL], 'the receipt names the model the session ran on')
  assert.deepEqual(main.effort, ['medium'])
  assert.equal(subagent.agent_type, 'general-purpose', 'the receipt names the subagent type')
  assert.equal(subagent.agent_id, AGENT)
  assert.deepEqual(subagent.models, [MODEL])
  assert.deepEqual(main.tools, { Bash: 1, Agent: 1 })
  assert.deepEqual(subagent.tools, { Bash: 1 })
  assert.deepEqual(receipt.tools, { Bash: 2, Agent: 1 }, 'the receipt names the Bash tool and counts its calls')
  assert.equal(receipt.counts.subagents, 1)
  assert.equal(receipt.counts.tool_calls, 3)
})

test('a subagent whose own stop was never seen still appears in the receipt when the session stops', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const session = shortSession(box, repo, 'feat/7-receipt-probe')

  session.finish()
  ended(session.stop())

  const receipt = box.readReceipt('receipts/shop/7.json')
  const subagent = receipt.agents.find((a) => a.role === 'subagent')
  assert.equal(subagent.agent_type, 'general-purpose')
  assert.deepEqual(subagent.tools, { Bash: 1 })
})

test('stopping a second time updates the same receipt instead of writing a second file', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const session = shortSession(box, repo, 'feat/7-receipt-probe')

  ended(session.subagentStop())
  session.finish()
  ended(session.stop())
  const first = box.readReceipt('receipts/shop/7.json')

  session.main.say('finished').prompt('one more thing').bash('echo again', { result: 'again' }).flush(session.paths.main)
  ended(session.stop('finished again'))

  assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json'], 'still exactly one receipt file')
  const second = box.readReceipt('receipts/shop/7.json')
  assert.deepEqual(second.session_ids, [SESSION])
  assert.equal(second.agents.length, first.agents.length, 'the same agents, not duplicates of them')
  assert.equal(first.counts.tool_calls, 3)
  assert.equal(second.counts.tool_calls, 4, 'the second turn\'s Bash call is counted')
  assert.equal(first.counts.user_prompts, 1)
  assert.equal(second.counts.user_prompts, 2)

  // Idempotent: a stop with nothing new leaves the receipt as it was.
  ended(session.stop('finished again'))
  const third = box.readReceipt('receipts/shop/7.json')
  assert.deepEqual({ ...third, updated_at: null }, { ...second, updated_at: null })
  assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json'])
})

test('a session on a branch with no issue number is filed under the branch name, and the summary says no issue was found', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'chore/tidy-docs')
  const session = shortSession(box, repo, 'chore/tidy-docs')

  session.finish()
  ended(session.stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/shop/chore%2Ftidy-docs.json'])
  const receipt = box.readReceipt('receipts/shop/chore%2Ftidy-docs.json')
  assert.equal(receipt.issue, null)
  assert.equal(receipt.task, 'chore/tidy-docs')
  assert.equal(receipt.branch, 'chore/tidy-docs')

  const shown = box.command(repo)
  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /No issue number was found in the branch name/)
  assert.match(shown.stdout, /chore\/tidy-docs/)
})

test('work on a branch named for a feature number is filed under the feature number, and the receipt and the summary say it is a feature, not an issue', (t) => {
  // Ruling of 2026-11-11: `feat/F013-openapi-spec` is filed as `F013.json`,
  // with `issue` null and a `feature` field of `F013`.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/F013-openapi-spec')
  const session = shortSession(box, repo, 'feat/F013-openapi-spec')
  session.finish()
  ended(session.stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/shop/F013.json'])
  const receipt = box.readReceipt('receipts/shop/F013.json')
  assert.deepEqual([receipt.task, receipt.issue, receipt.feature, receipt.branch], ['F013', null, 'F013', 'feat/F013-openapi-spec'])
  assert.deepEqual(Object.keys(receipt).slice(0, 4), ['schema', 'task', 'issue', 'feature'], 'the feature sits beside the issue')

  // A second branch named for the same feature adds to the same receipt.
  box.git(repo, 'checkout', '-q', '-b', 'fix/F013-typo')
  const later = shortSession(box, repo, 'fix/F013-typo', { sessionId: OTHER_SESSION })
  later.finish()
  ended(later.stop())
  assert.deepEqual(box.receiptFiles(), ['receipts/shop/F013.json'])
  assert.deepEqual(box.readReceipt('receipts/shop/F013.json').session_ids, [SESSION, OTHER_SESSION])

  const shown = box.command(repo, ['--offline'])
  assert.equal(shown.status, 0, shown.stderr)
  const [first, second] = shown.stdout.split('\n')
  assert.equal(first, 'Change receipt for feature F013')
  assert.match(second, /F013 is a feature number, not an issue/, 'the summary says what kind of number it is')
  assert.doesNotMatch(shown.stdout, /#F013|No issue number was found/)

  // Every receipt has the field: a branch named for an issue, or for neither, carries no feature.
  for (const [branch, file] of [['feat/7-receipt-probe', 'receipts/shop/7.json'], ['chore/tidy-docs', 'receipts/shop/chore%2Ftidy-docs.json']]) {
    box.git(repo, 'checkout', '-q', '-b', branch)
    const other = shortSession(box, repo, branch, { sessionId: THIRD_SESSION })
    other.finish()
    ended(other.stop())
    assert.equal(box.readReceipt(file).feature, null, branch)
  }
})

test('in a folder that is not a git repository the hook exits cleanly, writes nothing, and the turn still ends', (t) => {
  const box = sandbox(t)
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  const payloadFor = (cwd) => stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd })

  // The same stop inside a repository does write a receipt, so the silence
  // below is the hook declining, not the hook being absent.
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-receipt-probe' }).prompt('hello').bash('echo hi', { result: 'hi' }).write(paths.main)
  ended(box.hook(payloadFor(repo)))
  assert.deepEqual(box.files(), ['receipts/shop/7.json'])

  const other = sandbox(t)
  const folder = other.folder('not-a-repo')
  const otherPaths = transcriptPaths(join(other.projects, 'project'), SESSION)
  new Transcript({ sessionId: SESSION, cwd: folder, branch: 'HEAD' }).prompt('hello').bash('echo hi', { result: 'hi' }).write(otherPaths.main)
  const run = other.hook(stopPayload({ sessionId: SESSION, transcriptPath: otherPaths.main, cwd: folder }))

  ended(run)
  assert.equal(run.stderr, '')
  assert.deepEqual(other.files(), [], 'nothing at all is written under the harness home')
  assert.equal(existsSync(other.harnessHome), false)
})

test('a malformed transcript line is skipped and counted, and the receipt is still written', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-receipt-probe' })
    .prompt('run the probe')
    .bash('echo one', { result: 'one' })
    .raw('{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash"')
    .raw('this line is not JSON at all')
    .bash('echo two', { result: 'two' })
    .write(paths.main)

  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })))

  const receipt = box.readReceipt('receipts/shop/7.json')
  const main = receipt.agents.find((a) => a.role === 'main')
  assert.equal(main.malformed_lines, 2, 'both broken lines are counted')
  assert.equal(receipt.counts.malformed_lines, 2)
  assert.deepEqual(main.tools, { Bash: 2 }, 'the good lines on either side of the broken ones are still counted')
})

test('the receipt records the rules version, the context read, the test runs, the retries, the corrections and the two commits', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'fix/42-broken-total')
  const rollback = box.git(repo, 'rev-parse', 'HEAD')
  const accepted = box.commit(repo)
  box.writeRules('# rules under test\n')
  const rulesHash = createHash('sha256').update('# rules under test\n').digest('hex')
  const loaded = '# rules as loaded\n'

  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  new Transcript({ sessionId: SESSION, cwd: repo, branch: 'fix/42-broken-total' })
    .instructions([{ path: join(box.home, '.claude', 'CLAUDE.md'), type: 'User', content: loaded }])
    .prompt('fix the total')
    .read(join(repo, 'note.txt'))
    .read(join(repo, 'note.txt'))
    .read(join(box.home, 'elsewhere.txt'))
    .bash('npm test', { ok: false, result: '1 failing' })
    .bash('npm test', { ok: false, result: '1 failing' })
    .bash('npm test', { result: 'all passing' })
    .bash('echo not-a-test', { result: 'not-a-test' })
    .rejectedTool('Bash', { command: 'git push', description: 'push' })
    .prompt('do not push; say done')
    .interrupt()
    .costState()
    .write(paths.main)

  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo, lastMessage: 'done' })))

  const receipt = box.readReceipt('receipts/shop/42.json')
  assert.equal(receipt.issue, 42)
  assert.deepEqual(receipt.rules, { path: '~/.claude/CLAUDE.md', sha256: rulesHash })
  assert.equal(receipt.accepted_commit, accepted)
  assert.equal(receipt.rollback_commit, rollback)
  assert.equal(receipt.rollback_basis, 'merge-base with main')
  assert.equal(receipt.uncommitted_files, 0)

  const main = receipt.agents.find((a) => a.role === 'main')
  assert.deepEqual(main.instructions, [{ path: '~/.claude/CLAUDE.md', type: 'User', loaded_sha256: createHash('sha256').update(loaded).digest('hex') }])
  assert.deepEqual(main.files_read, { 'note.txt': 2, '~/elsewhere.txt': 1 }, 'files inside the repository are named relative to it')
  assert.deepEqual(main.test_commands, [
    { command: 'npm test', runner: 'npm test', result: 'failed' },
    { command: 'npm test', runner: 'npm test', result: 'failed' },
    { command: 'npm test', runner: 'npm test', result: 'passed' },
  ])
  assert.deepEqual(main.retries, [{ tool: 'Bash', input: 'npm test', attempts: 3, retries: 2 }])
  assert.deepEqual(main.user_corrections, { interrupts: 2, rejected_tool_calls: 1, total: 2 }, 'a refused tool call and its interrupt marker are one correction, not two')
  assert.equal(main.user_prompts, 2)

  assert.deepEqual(receipt.counts, {
    sessions: 1,
    agents: 1,
    subagents: 0,
    tool_calls: 8,
    files_read: 2,
    test_commands: 3,
    tests_passed: 1,
    tests_failed: 2,
    tests_unknown: 0,
    retries: 2,
    user_prompts: 2,
    user_corrections: 2,
    qa_fixes: null,
    review_findings: null,
    rule_violations: null,
    malformed_lines: 0,
  })
})

test('a person reading the receipt finds no cost, money, budget or token figure in it', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const session = shortSession(box, repo, 'feat/7-receipt-probe')
  session.main.costState()
  session.finish()
  ended(session.stop())

  const text = readFileSync(join(box.harnessHome, 'receipts/shop/7.json'), 'utf8')
  assert.ok(text.includes(MODEL), 'the receipt was written from the transcript that carries the cost lines')
  assert.doesNotMatch(text, /cost|usd|price|budget|spend|token|billing/i)
})

test('two runs of the same task can be compared count for count', (t) => {
  const run = (extraCall) => {
    const box = sandbox(t)
    const repo = box.repo('shop', 'feat/7-receipt-probe')
    const session = shortSession(box, repo, 'feat/7-receipt-probe')
    if (extraCall) session.main.bash('npm test', { ok: false, result: 'failing' })
    session.finish()
    ended(session.stop())
    return box.readReceipt('receipts/shop/7.json').counts
  }

  const before = run(false)
  const same = run(false)
  const after = run(true)

  assert.deepEqual(same, before, 'the same work gives the same counts')
  const changed = Object.keys(after).filter((k) => after[k] !== before[k])
  assert.deepEqual(changed, ['tool_calls', 'test_commands', 'tests_failed'], 'one extra failing test run moves exactly the counts it should')
})

test('when the hook cannot read its input the turn still ends and the error is logged under the harness home', (t) => {
  const box = sandbox(t)
  const run = box.hook('this is not the JSON Claude Code sends')

  ended(run)
  assert.deepEqual(box.files(), ['logs/errors.log'])
  const [entry] = readFileSync(join(box.harnessHome, 'logs/errors.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(entry.hook, 'receipt')
  assert.match(entry.error, /JSON/)
})

test('when the transcript named by the stop is missing the turn still ends, no receipt is invented, and the error is logged', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const run = box.hook(stopPayload({ sessionId: SESSION, transcriptPath: join(box.projects, 'project', 'gone.jsonl'), cwd: repo }))

  ended(run)
  assert.deepEqual(box.files(), ['logs/errors.log'])
  assert.match(readFileSync(join(box.harnessHome, 'logs/errors.log'), 'utf8'), /transcript/)
})

test('when git stalls the turn still ends, and no receipt is filed under the wrong task', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const session = shortSession(box, repo, 'feat/7-receipt-probe')
  box.slowGit(1500)

  // Git answers after 1.5 s; the hook is told to wait 300 ms for it.
  const stopped = session.stop('finished', { HARNESS_GIT_TIMEOUT_MS: '300' })

  ended(stopped)
  assert.deepEqual(box.receiptFiles(), [], 'a git that did not answer is not a branch with no issue, a detached HEAD or a folder outside git')
  const [entry] = readFileSync(join(box.harnessHome, 'logs', 'errors.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.equal(entry.hook, 'receipt')
  assert.match(entry.error, /git .* did not answer within 300 ms/)
})

test('when git is only slow the receipt is still filed under the right task', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const session = shortSession(box, repo, 'feat/7-receipt-probe')
  box.slowGit(150)

  ended(session.stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json'])
  assert.equal(box.readReceipt('receipts/shop/7.json').branch, 'feat/7-receipt-probe')
})

test('when git cannot read the repository the turn still ends and the reason is logged, instead of the folder being taken for one outside git', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const session = shortSession(box, repo, 'feat/7-receipt-probe')
  writeFileSync(join(repo, '.git', 'config'), 'this is not a git config\n')

  ended(session.stop())

  assert.deepEqual(box.receiptFiles(), [])
  const [entry] = readFileSync(join(box.harnessHome, 'logs', 'errors.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.equal(entry.hook, 'receipt')
  assert.match(entry.error, /git rev-parse failed: .*bad config/)
})

test('a last line Claude Code is still writing is not counted as malformed, and is read once it is finished', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  const main = new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-receipt-probe' })
  main.prompt('run the probe').bash('echo one', { result: 'one' }).write(paths.main)

  // The next line has reached the file only in part: no closing brace, no newline.
  const next = new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-receipt-probe' }).bash('echo two', { result: 'two' }).text()
  const [callLine, resultLine] = next.split('\n')
  appendFileSync(paths.main, callLine.slice(0, 120))

  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })))
  const during = box.readReceipt('receipts/shop/7.json')
  assert.equal(during.counts.malformed_lines, 0, 'half a line is not a broken line')
  assert.deepEqual(during.tools, { Bash: 1 })

  appendFileSync(paths.main, `${callLine.slice(120)}\n${resultLine}\n`)
  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })))
  const after = box.readReceipt('receipts/shop/7.json')
  assert.equal(after.counts.malformed_lines, 0)
  assert.deepEqual(after.tools, { Bash: 2 })
})

const LOOKER = '99999999-8888-4777-8666-555555555555'
const SHOW = '/bin/sh "/plugins/harness/runtime/run" "/plugins/harness/scripts/show-receipt.mjs" --offline'

test('looking at a receipt with /harness:receipt does not change it', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const session = shortSession(box, repo, 'feat/7-receipt-probe')
  ended(session.subagentStop())
  session.finish()
  ended(session.stop())
  const before = readFileSync(join(box.harnessHome, 'receipts/shop/7.json'), 'utf8')

  // A second session on the same branch, whose only turn prints the receipt.
  const paths = transcriptPaths(join(box.projects, 'project'), LOOKER)
  new Transcript({ sessionId: LOOKER, cwd: repo, branch: 'feat/7-receipt-probe' }).slashCommand('harness:receipt', '--offline').bash(SHOW, { result: 'Change receipt for #7' }).write(paths.main)
  ended(box.hook(stopPayload({ sessionId: LOOKER, transcriptPath: paths.main, cwd: repo, lastMessage: 'Change receipt for #7' })))

  assert.equal(readFileSync(join(box.harnessHome, 'receipts/shop/7.json'), 'utf8'), before, 'the file is byte for byte what it was')
  assert.deepEqual(box.files(), ['receipts/shop/7.json'], 'and nothing else was written, no error included')
})

test('a session that looks at the receipt and then does work is recorded for the work, not for the look', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const paths = transcriptPaths(join(box.projects, 'project'), LOOKER)
  const main = new Transcript({ sessionId: LOOKER, cwd: repo, branch: 'feat/7-receipt-probe' })
  main.slashCommand('harness:receipt', '--offline').bash(SHOW, { ok: false, result: 'No receipt yet for #7' }).say('No receipt yet.')
  main.prompt('now fix the total').bash('npm test', { result: 'all passing' }).read(join(repo, 'note.txt'))
  main.write(paths.main)

  ended(box.hook(stopPayload({ sessionId: LOOKER, transcriptPath: paths.main, cwd: repo })))

  const receipt = box.readReceipt('receipts/shop/7.json')
  assert.equal(receipt.counts.user_prompts, 1)
  assert.deepEqual(receipt.tools, { Bash: 1, Read: 1 })
  assert.deepEqual(receipt.agents[0].test_commands.map((run) => run.command), ['npm test'])
  assert.equal(receipt.counts.retries, 0)
})

test('a session whose only turn is some other slash command is still recorded', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const paths = transcriptPaths(join(box.projects, 'project'), LOOKER)
  new Transcript({ sessionId: LOOKER, cwd: repo, branch: 'feat/7-receipt-probe' }).slashCommand('devopsoscar:ship', '').bash('npm test', { result: 'all passing' }).write(paths.main)

  ended(box.hook(stopPayload({ sessionId: LOOKER, transcriptPath: paths.main, cwd: repo })))

  const receipt = box.readReceipt('receipts/shop/7.json')
  assert.equal(receipt.counts.user_prompts, 1)
  assert.deepEqual(receipt.tools, { Bash: 1 })
})

test('the notice that a background subagent finished is not counted as a prompt a person typed', (t) => {
  // As seen live on 2.1.311: the subagent runs in the background, the
  // session's turn ends, and Claude Code itself starts the next turn with a
  // task notification. The person typed one prompt.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  const stop = () => ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })))

  const main = new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-receipt-probe' })
  main.prompt('run the probe').bash('echo probe', { result: 'probe' }).backgroundAgent({ agentId: AGENT, agentType: 'general-purpose' }).say('launched').write(paths.main)
  new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-receipt-probe', agentId: AGENT, agentType: 'general-purpose' }).prompt('do the work').bash('echo sub-probe', { result: 'sub-probe' }).say('done').write(paths.subagent(AGENT))
  stop()

  main.taskNotification({ agentId: AGENT }).bash('echo after-the-notice', { result: 'after-the-notice' }).say('finished').flush(paths.main)
  stop()

  const receipt = box.readReceipt('receipts/shop/7.json')
  const own = receipt.agents.find((a) => a.role === 'main')
  assert.equal(own.user_prompts, 1, 'one prompt was typed; the notice is Claude Code talking to the agent')
  assert.equal(receipt.counts.user_prompts, 1)
  assert.equal(receipt.counts.user_corrections, 0)
  assert.deepEqual(own.tools, { Agent: 1, Bash: 2 }, 'the work done in the turn the notice started is still counted')
})

test('work a background subagent\'s notice sets off after a person looked at the receipt is recorded, though the look is not', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const paths = transcriptPaths(join(box.projects, 'project'), LOOKER)
  const main = new Transcript({ sessionId: LOOKER, cwd: repo, branch: 'feat/7-receipt-probe' })
  main.slashCommand('harness:receipt', '--offline').bash(SHOW, { ok: false, result: 'No receipt yet for #7' }).say('No receipt yet.')
  main.taskNotification({ agentId: AGENT }).bash('npm test', { result: 'all passing' }).say('finished')
  main.write(paths.main)

  ended(box.hook(stopPayload({ sessionId: LOOKER, transcriptPath: paths.main, cwd: repo })))

  const receipt = box.readReceipt('receipts/shop/7.json')
  assert.equal(receipt.counts.user_prompts, 0, 'the person typed nothing but the look')
  assert.deepEqual(receipt.tools, { Bash: 1 }, 'the test run the notice set off is counted; the command that printed the receipt is not')
  assert.equal(receipt.counts.test_commands, 1)
})

test('receipts and the error log can be read only by the person they belong to', (t) => {
  // A receipt holds command lines and file paths, and the log holds stack
  // traces. Other accounts on the machine have no business reading either.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const session = shortSession(box, repo, 'feat/7-receipt-probe')
  ended(session.stop())
  ended(box.hook('not json'))

  const others = (relative) => statSync(join(box.harnessHome, relative)).mode & 0o077
  for (const path of ['', 'receipts', 'receipts/shop', 'logs']) assert.equal(others(path), 0, `the folder ${path || 'harness home'} is closed to others`)
  for (const path of ['receipts/shop/7.json', 'logs/errors.log']) assert.equal(others(path), 0, `${path} is closed to others`)
})

test('a subagent that works in another worktree is filed under that worktree\'s task, not the session\'s', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const worktree = join(box.root, 'shop.worktrees', '8-other')
  box.git(repo, 'worktree', 'add', '-q', '-b', 'fix/8-other', worktree)

  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  const main = new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-receipt-probe' })
  main.prompt('send a builder to the other task').agent({ agentId: AGENT, agentType: 'general-purpose' }).write(paths.main)
  // The subagent starts where the session is and moves into the worktree.
  const sub = new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-receipt-probe', agentId: AGENT, agentType: 'general-purpose' })
  sub.prompt('build task 8 in its worktree')
  sub.cwd = worktree
  sub.branch = 'fix/8-other'
  sub.bash('npm test', { result: 'all passing' }).say('built')
  sub.write(paths.subagent(AGENT))

  // Claude Code reports the session's directory in the payload, not the subagent's.
  ended(box.hook(subagentStopPayload({ sessionId: SESSION, transcriptPath: paths.main, agentTranscriptPath: paths.subagent(AGENT), cwd: repo, agentId: AGENT, agentType: 'general-purpose' })))
  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })))

  assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json', 'receipts/shop/8.json'], 'both worktrees file under the one repository')
  const other = box.readReceipt('receipts/shop/8.json')
  assert.equal(other.branch, 'fix/8-other')
  assert.deepEqual(other.agents.map((a) => [a.role, a.agent_id]), [['subagent', AGENT]])
  assert.equal(other.counts.test_commands, 1)
  const own = box.readReceipt('receipts/shop/7.json')
  assert.deepEqual(own.agents.map((a) => a.role), ['main'], 'the session\'s receipt holds the session, and not the subagent that worked elsewhere')
  assert.deepEqual(own.tools, { Agent: 1 })
})

/**
 * A session in `repo` that sends one subagent to work in `elsewhere`. The
 * subagent starts where the session is and moves, as the test above has it.
 * Returns the two stops, to fire or not.
 */
function sessionWithSubagentIn(box, repo, elsewhere, branchThere) {
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  const main = new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-receipt-probe' })
  main.prompt('send a builder elsewhere').agent({ agentId: AGENT, agentType: 'general-purpose' }).write(paths.main)
  const sub = new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-receipt-probe', agentId: AGENT, agentType: 'general-purpose' })
  sub.prompt('build it there')
  sub.cwd = elsewhere
  sub.branch = branchThere
  sub.bash('npm test', { result: 'all passing' }).say('built')
  sub.write(paths.subagent(AGENT))
  return {
    subagentStop: () => box.hook(subagentStopPayload({ sessionId: SESSION, transcriptPath: paths.main, agentTranscriptPath: paths.subagent(AGENT), cwd: repo, agentId: AGENT, agentType: 'general-purpose' })),
    stop: () => box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })),
  }
}

const rolesIn = (box, receipt) => box.readReceipt(receipt).agents.map((a) => a.role)

test('a subagent that worked in another worktree and whose own stop was never seen is still filed under that worktree\'s task when the session stops', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const worktree = join(box.root, 'shop.worktrees', '8-other')
  box.git(repo, 'worktree', 'add', '-q', '-b', 'fix/8-other', worktree)
  const session = sessionWithSubagentIn(box, repo, worktree, 'fix/8-other')

  // Only the session's stop is seen: the subagent's own stop was lost, to a
  // git that stalled at that moment for instance.
  ended(session.stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json', 'receipts/shop/8.json'], 'the work done for task 8 is not lost')
  const other = box.readReceipt('receipts/shop/8.json')
  assert.equal(other.branch, 'fix/8-other')
  assert.deepEqual(other.agents.map((a) => [a.role, a.agent_id]), [['subagent', AGENT]])
  assert.equal(other.counts.test_commands, 1)
  assert.deepEqual(rolesIn(box, 'receipts/shop/7.json'), ['main'], 'and it is not filed under the session\'s task instead')

  // Stopping again, and the subagent's stop arriving late, add nothing twice.
  ended(session.subagentStop())
  ended(session.stop())
  assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json', 'receipts/shop/8.json'])
  assert.deepEqual(rolesIn(box, 'receipts/shop/8.json'), ['subagent'])
  assert.deepEqual(rolesIn(box, 'receipts/shop/7.json'), ['main'])
})

test('a subagent that worked in another repository and whose own stop was never seen is filed under that repository\'s task when the session stops', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const library = box.repo('library', 'fix/3-typo')
  const session = sessionWithSubagentIn(box, repo, library, 'fix/3-typo')

  ended(session.stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/library/3.json', 'receipts/shop/7.json'])
  assert.deepEqual(rolesIn(box, 'receipts/library/3.json'), ['subagent'])
  assert.equal(box.readReceipt('receipts/library/3.json').repo, 'library')
  assert.deepEqual(rolesIn(box, 'receipts/shop/7.json'), ['main'])
})

test('a subagent that ended in a folder outside any repository is filed under the session\'s task, whether or not its own stop was seen', (t) => {
  for (const ownStopSeen of [true, false]) {
    const box = sandbox(t)
    const repo = box.repo('shop', 'feat/7-receipt-probe')
    const session = sessionWithSubagentIn(box, repo, box.folder('scratch-folder'), 'HEAD')

    if (ownStopSeen) ended(session.subagentStop())
    ended(session.stop())

    assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json'])
    assert.deepEqual(rolesIn(box, 'receipts/shop/7.json').sort(), ['main', 'subagent'], `its own stop ${ownStopSeen ? 'seen' : 'not seen'}`)
  }
})

test('a subagent whose worktree is gone by the time the session stops stays where its own stop filed it, and is not filed a second time', (t) => {
  // Seen live on 2.1.311: a subagent given a worktree of its own is filed
  // under that worktree's branch when it stops, and Claude Code removes the
  // worktree before the session stops.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const worktree = join(box.root, 'shop.worktrees', 'agent-a1')
  box.git(repo, 'worktree', 'add', '-q', '-b', 'worktree-agent-a1', worktree)
  const session = sessionWithSubagentIn(box, repo, worktree, 'worktree-agent-a1')

  ended(session.subagentStop())
  box.git(repo, 'worktree', 'remove', '--force', worktree)
  ended(session.stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json', 'receipts/shop/worktree-agent-a1.json'])
  assert.deepEqual(rolesIn(box, 'receipts/shop/worktree-agent-a1.json'), ['subagent'])
  assert.deepEqual(rolesIn(box, 'receipts/shop/7.json'), ['main'], 'the same run is not counted in two receipts')
  assert.deepEqual(box.files().filter((f) => f.startsWith('logs/')), [], 'and nothing is logged as an error')
})

test('a receipt file that was damaged is rebuilt at the next stop, and a person asking for it meanwhile is told so plainly', (t) => {
  const damage = {
    'cut off in the middle': '{"schema": "harness-rec',
    'empty': '',
    'not a receipt at all': '"hello"',
    'its list of agents replaced by a word': JSON.stringify({ schema: 'harness-receipt/1', agents: 'oops' }),
    'an agent replaced by nothing': JSON.stringify({ schema: 'harness-receipt/1', agents: [null] }),
    'an agent with most of its fields gone': JSON.stringify({ schema: 'harness-receipt/1', agents: [{ session_id: 'an-earlier-session', agent_id: null, role: 'main' }] }),
    'no list of agents': JSON.stringify({ schema: 'harness-receipt/1', task: '7', issue: 7 }),
  }
  for (const [label, content] of Object.entries(damage)) {
    const box = sandbox(t)
    const repo = box.repo('shop', 'feat/7-receipt-probe')
    const session = shortSession(box, repo, 'feat/7-receipt-probe')
    mkdirSync(join(box.harnessHome, 'receipts', 'shop'), { recursive: true })
    writeFileSync(join(box.harnessHome, 'receipts', 'shop', '7.json'), content)

    const asked = box.command(repo, ['--offline'])
    assert.equal(asked.status, 1, label)
    assert.equal(asked.stdout, '', label)
    assert.match(asked.stderr, /^The receipt at .*7\.json (could not be read|is damaged)/, `${label}: said in a sentence`)
    assert.doesNotMatch(asked.stderr, /\n\s+at /, `${label}: and not as a stack trace`)

    session.finish()
    ended(session.stop())

    const receipt = box.readReceipt('receipts/shop/7.json')
    assert.equal(receipt.counts?.tool_calls, 3, `${label}: the receipt is whole again`)
    assert.deepEqual(receipt.agents.map((a) => a.role).sort(), ['main', 'subagent'], label)
    const [entry] = readFileSync(join(box.harnessHome, 'logs', 'errors.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(entry.note, 'the existing receipt could not be read and was rebuilt from this stop', `${label}: and the log says what happened to the old one`)
    assert.equal(box.command(repo, ['--offline']).status, 0, label)
  }
})

test('a session on a branch whose name is too long for a file name still leaves a receipt, and a person can still ask for it', (t) => {
  // A file name may hold 255 bytes. A branch name is encoded to make one, and
  // a character outside ASCII takes nine bytes once encoded.
  for (const branch of [`chore/${'a'.repeat(240)}`, `chore/${'日'.repeat(40)}`]) {
    const box = sandbox(t)
    const repo = box.repo('shop', branch)
    const session = shortSession(box, repo, branch)

    session.finish()
    ended(session.stop())

    assert.equal(box.receiptFiles().length, 1, `one receipt for a branch name of ${branch.length} characters`)
    const receipt = box.readReceipt(box.receiptFiles()[0])
    assert.equal(receipt.branch, branch, 'the receipt itself holds the whole name')
    assert.equal(receipt.task, branch)
    assert.deepEqual(box.files().filter((f) => f.startsWith('logs/')), [], 'and nothing went wrong on the way')

    ended(session.stop())
    assert.equal(box.receiptFiles().length, 1, 'a second stop finds the same file')

    const shown = box.command(repo, ['--offline'])
    assert.equal(shown.status, 0, shown.stderr)
    assert.ok(shown.stdout.startsWith(`Change receipt for branch ${branch}\n`))
  }
})

test('a receipt damaged deep inside one entry is rebuilt at the next stop too, and asking for it meanwhile gives a sentence, not a stack trace', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const session = shortSession(box, repo, 'feat/7-receipt-probe')
  session.finish()
  ended(session.stop())
  const file = join(box.harnessHome, 'receipts', 'shop', '7.json')
  const whole = JSON.parse(readFileSync(file, 'utf8'))
  const askedFor = (label) => {
    const asked = box.command(repo, ['--offline'])
    assert.equal(asked.status, 1, label)
    assert.equal(asked.stdout, '', label)
    assert.match(asked.stderr, /^The receipt at .*7\.json is damaged/, `${label}: said in a sentence`)
    assert.doesNotMatch(asked.stderr, /\n\s+at /, `${label}: and not as a stack trace`)
  }

  // The rules version is no longer text.
  writeFileSync(file, JSON.stringify({ ...whole, rules: { ...whole.rules, sha256: 12345 } }))
  askedFor('the rules version replaced by a number')

  // An earlier session's entry has lost one of its test runs.
  const earlier = { ...whole.agents.find((a) => a.role === 'main'), session_id: 'an-earlier-session', test_commands: [null] }
  writeFileSync(file, JSON.stringify({ ...whole, agents: [earlier, ...whole.agents] }))
  askedFor('a test run replaced by nothing')

  ended(session.stop())

  const receipt = box.readReceipt('receipts/shop/7.json')
  assert.deepEqual(receipt.session_ids, whole.session_ids, 'the receipt is rebuilt from this stop')
  assert.deepEqual(receipt.counts, whole.counts)
  const logged = readFileSync(join(box.harnessHome, 'logs', 'errors.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.equal(logged.at(-1).note, 'the existing receipt could not be read and was rebuilt from this stop', 'and the log says what happened to the old one')
  assert.equal(box.command(repo, ['--offline']).status, 0)
})

const OTHER_SESSION = '22222222-3333-4444-8555-666666666666'
const THIRD_SESSION = '33333333-4444-4555-8666-777777777777'

test('two repositories with the same name under different owners keep separate receipts, and a worktree of one files beside it', (t) => {
  // The host and the owner come from the `origin` remote, which is only read, never fetched.
  // The host is the first folder (ruled 2026-11-11).
  const box = sandbox(t)
  const acme = box.repo('checkout-one', 'feat/7-receipt-probe')
  const globex = box.repo('checkout-two', 'feat/7-receipt-probe')
  box.git(acme, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git')
  box.git(globex, 'remote', 'add', 'origin', 'git@github.com:globex/shop.git')

  ended(shortSession(box, acme, 'feat/7-receipt-probe').stop())
  ended(shortSession(box, globex, 'feat/7-receipt-probe', { sessionId: OTHER_SESSION }).stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/shop/7.json', 'receipts/github.com/globex/shop/7.json'], 'one receipt each, under host, owner and name')
  const one = box.readReceipt('receipts/github.com/acme/shop/7.json')
  const two = box.readReceipt('receipts/github.com/globex/shop/7.json')
  assert.deepEqual(one.session_ids, [SESSION], 'the first holds only the work done in the first repository')
  assert.deepEqual(two.session_ids, [OTHER_SESSION])
  assert.deepEqual([one.host, one.repo, one.remote], ['github.com', 'github.com/acme/shop', 'acme/shop'])
  assert.deepEqual([two.host, two.repo, two.remote], ['github.com', 'github.com/globex/shop', 'globex/shop'])

  const worktree = join(box.root, 'checkout-one.worktrees', '8-other')
  box.git(acme, 'worktree', 'add', '-q', '-b', 'fix/8-other', worktree)
  ended(shortSession(box, worktree, 'fix/8-other', { sessionId: THIRD_SESSION }).stop())
  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/shop/7.json', 'receipts/github.com/acme/shop/8.json', 'receipts/github.com/globex/shop/7.json'])

  const shown = box.command(globex, ['--offline'])
  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /^- Repository: github\.com\/globex\/shop, branch feat\/7-receipt-probe$/m)
  assert.match(shown.stdout, /^- Sessions: 1,/m, 'the command reads the receipt of the repository it is run in')

  const others = (relative) => statSync(join(box.harnessHome, relative)).mode & 0o077
  for (const folder of ['receipts/github.com', 'receipts/github.com/acme', 'receipts/github.com/acme/shop']) assert.equal(others(folder), 0, `the folder ${folder} is closed to others`)
})

test('one owner and name on two GitHub hosts keep separate receipts, each says its host, and a token in a remote reaches neither the path nor the receipt', (t) => {
  // Ruling of 2026-11-11: the host is part of the key,
  // `<HARNESS_HOME>/receipts/<host>/<owner>/<repo>/<task>.json`.
  const box = sandbox(t)
  const dotCom = box.repo('checkout-one', 'feat/7-receipt-probe')
  const enterprise = box.repo('checkout-two', 'feat/7-receipt-probe')
  const withToken = box.repo('checkout-three', 'feat/7-receipt-probe')
  box.git(dotCom, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git')
  box.git(enterprise, 'remote', 'add', 'origin', 'git@github.ibm.com:acme/shop.git')
  box.git(withToken, 'remote', 'add', 'origin', 'https://x-access-token:s3cr3t-token@GitHub.com:443/globex/shop.git')

  ended(shortSession(box, dotCom, 'feat/7-receipt-probe').stop())
  ended(shortSession(box, enterprise, 'feat/7-receipt-probe', { sessionId: OTHER_SESSION }).stop())
  ended(shortSession(box, withToken, 'feat/7-receipt-probe', { sessionId: THIRD_SESSION }).stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/shop/7.json', 'receipts/github.com/globex/shop/7.json', 'receipts/github.ibm.com/acme/shop/7.json'])
  const one = box.readReceipt('receipts/github.com/acme/shop/7.json')
  const two = box.readReceipt('receipts/github.ibm.com/acme/shop/7.json')
  assert.deepEqual([one.host, one.repo, one.remote, one.session_ids], ['github.com', 'github.com/acme/shop', 'acme/shop', [SESSION]])
  assert.deepEqual([two.host, two.repo, two.remote, two.session_ids], ['github.ibm.com', 'github.ibm.com/acme/shop', 'acme/shop', [OTHER_SESSION]])
  assert.deepEqual(Object.keys(one).slice(0, 7), ['schema', 'task', 'issue', 'feature', 'host', 'repo', 'remote'], 'the host sits in front of the repository')

  const shown = box.command(enterprise, ['--offline'])
  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /^- Repository: github\.ibm\.com\/acme\/shop, branch feat\/7-receipt-probe$/m, 'the summary names the host')
  assert.match(shown.stdout, /^- Sessions: 1,/m, 'the command reads the receipt of the host it is run in')

  const three = box.readReceipt('receipts/github.com/globex/shop/7.json')
  assert.deepEqual([three.host, three.repo], ['github.com', 'github.com/globex/shop'])
  assert.ok(!JSON.stringify(three).includes('s3cr3t-token') && !box.files().join('\n').includes('s3cr3t-token'), 'the token is nowhere in what was written')
  assert.equal(box.readReceipt('receipts/github.com/acme/shop/7.json').host, 'github.com')

  // A repository with no remote has no host and keeps its one folder.
  const local = box.repo('shop', 'feat/7-receipt-probe')
  ended(shortSession(box, local, 'feat/7-receipt-probe', { sessionId: LOOKER }).stop())
  assert.deepEqual([box.readReceipt('receipts/shop/7.json').host, box.readReceipt('receipts/shop/7.json').repo], [null, 'shop'])
})

test('a repository with no remote keeps the folder it was filed in, and a receipt filed by name alone is neither read nor changed for a repository that has an owner', (t) => {
  const box = sandbox(t)
  // No remote: filed under the name of its folder. That is also where every
  // repository called `shop` was filed before receipts were kept by owner.
  const local = box.repo('shop', 'feat/7-receipt-probe')
  ended(shortSession(box, local, 'feat/7-receipt-probe').stop())
  assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json'])
  const before = readFileSync(join(box.harnessHome, 'receipts/shop/7.json'), 'utf8')

  // Another repository, called `shop` on its remote.
  const owned = box.repo('elsewhere', 'feat/7-receipt-probe')
  box.git(owned, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git')
  const asked = box.command(owned, ['--offline'])
  assert.equal(asked.status, 1)
  assert.match(asked.stderr, /^No receipt yet for #7 in github\.com\/acme\/shop\. /, 'the receipt filed by name alone is not taken for this repository\'s')
  assert.ok(asked.stderr.includes(join(box.harnessHome, 'receipts', 'github.com', 'acme', 'shop', '7.json')), 'and the person is told where it was looked for')

  ended(shortSession(box, owned, 'feat/7-receipt-probe', { sessionId: OTHER_SESSION }).stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/shop/7.json', 'receipts/shop/7.json'])
  assert.deepEqual(box.readReceipt('receipts/github.com/acme/shop/7.json').session_ids, [OTHER_SESSION], 'nothing was carried over from the other file')
  assert.equal(readFileSync(join(box.harnessHome, 'receipts/shop/7.json'), 'utf8'), before, 'which is byte for byte what it was')
})

test('a test run whose result the transcript cannot tell is recorded as result unknown and counted as neither passed nor failed', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'fix/42-broken-total')
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  new Transcript({ sessionId: SESSION, cwd: repo, branch: 'fix/42-broken-total' })
    .prompt('fix the total')
    // The exit status Claude Code records is tail's, which succeeds whatever the tests did.
    .bash('node --test test/total.test.mjs 2>&1 | tail -n 4', { result: '# pass 3\n# fail 1' })
    .bash('npm test || true', { result: '1 failing' })
    .bash('npm test; echo "exit=$?"', { result: '1 failing\nexit=1' })
    .bash('npm test && npm run build', { ok: false, result: 'build failed' })
    // These three say what the tests did.
    .bash('cd api && npm test', { ok: false, result: '1 failing' })
    .bash('npm test > out.txt 2>&1', { result: '' })
    .bash('npm run lint; npm test', { result: 'all passing' })
    .write(paths.main)

  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo, lastMessage: 'done' })))

  const receipt = box.readReceipt('receipts/shop/42.json')
  const runs = receipt.agents[0].test_commands
  assert.deepEqual(runs.map((run) => [run.command, run.result]), [
    ['node --test test/total.test.mjs 2>&1 | tail -n 4', 'unknown'],
    ['npm test || true', 'unknown'],
    ['npm test; echo "exit=$?"', 'unknown'],
    ['npm test && npm run build', 'unknown'],
    ['cd api && npm test', 'failed'],
    ['npm test > out.txt 2>&1', 'passed'],
    ['npm run lint; npm test', 'passed'],
  ])
  for (const run of runs) {
    assert.equal('passed' in run, false, 'a run is passed, failed or unknown, never two of them')
    assert.equal(typeof run.why === 'string' && run.why.length > 0, run.result === 'unknown', `${run.command}: an unknown result says why, and only an unknown one does`)
  }
  assert.match(runs[0].why, /piped/)

  const { test_commands: all, tests_passed: passed, tests_failed: failed, tests_unknown: unknown } = receipt.counts
  assert.deepEqual({ all, passed, failed, unknown }, { all: 7, passed: 2, failed: 1, unknown: 4 })
  assert.deepEqual(Object.keys(receipt.counts).slice(5, 9), ['test_commands', 'tests_passed', 'tests_failed', 'tests_unknown'], 'the new count sits with the other test counts, in a fixed place')

  const shown = box.command(repo, ['--offline'])
  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /^- Tests: 7 runs, 2 passed, 1 failed, 4 result unknown \(node --test, npm test\)$/m)
})

test('the result of a test run is known only when the exit status of the whole command line is the test runner\'s own', async () => {
  const { unknownResultReason } = await import('../lib/test-commands.mjs')
  assert.equal(typeof unknownResultReason, 'function')
  const known = [
    'npm test',
    'FOO=1 npx vitest run',
    'cd api && npm test',
    'cd api; npm test',
    'export CI=1\nnpm test',
    'npm test 2>&1',
    'npm test > /dev/null 2>&1',
    'npm test &> out.txt',
    '(cd api && npm test)',
    'yes | npm test',
    'npm test && npm run test:e2e',
    'npm test && cd e2e && npx playwright test',
    'echo "a | b" && npm test',
    "echo 'x; y' ; npm test",
    'npm test -- --grep "a || b"',
    'npm test # | tail',
    'npm test;',
  ]
  const unknown = [
    ['node --test x 2>&1 | tail -n 4', /piped/],
    ['npm test |& tee log', /piped/],
    ['npm test | tee log; exit ${PIPESTATUS[0]}', /piped/],
    ['npm test || true', /after it/],
    ['npm test; echo done', /after it/],
    ['npm test\necho done', /after it/],
    ['npm test && echo ok', /after it/],
    ['npm test && npm run build', /after it/],
    ['npm test &', /background/],
    ['npm test & wait', /background/],
    ['npm run lint || npm test', /only when the command before it fails/],
    ['! npm test', /inverted or tested/],
    ['if npm test; then echo ok; fi', /inverted or tested/],
    ['npm test; npm run test:e2e', /more than one test run/],
    // A run inside a command substitution is a test run, and the line's exit status is not its own.
    ['OUT=$(npm test 2>&1); echo "$OUT" | tail -n 3', /command substitution/],
    ['echo "$(npm test)"', /command substitution/],
    ['x=$(pytest -q); npm test', /command substitution/],
  ]
  for (const command of known) assert.equal(unknownResultReason(command), null, `known: ${command}`)
  for (const [command, why] of unknown) assert.match(unknownResultReason(command) ?? 'known', why, `unknown: ${command}`)

  // Ruling of 2026-11-11: a runner named only inside a quoted string or a
  // heredoc body is not a test command. These three were test runs with an
  // unknown result; they are no test runs at all, so no result is asked for.
  const { testRunner } = await import('../lib/test-commands.mjs')
  for (const command of ['git commit -m "fix; npm test passes"', "git commit -F - <<'EOF'\nfix the total\nnpm test passes now\nEOF", 'echo "$(date); npm test"']) {
    assert.equal(testRunner(command), null, `not a test command: ${command}`)
  }
})

test('only a test runner the command line itself runs is a test command: one named inside a quoted string, a heredoc body or a comment is not', async () => {
  // Ruling of 2026-11-11: a test runner named only inside a quoted string or
  // a heredoc body is not a test command; only a runner in command position counts.
  const { testRunner } = await import('../lib/test-commands.mjs')
  const runs = [
    ['npm test', 'npm test'],
    ['cd api && npm test', 'npm test'],
    ['FOO=1 npx vitest run', 'vitest'],
    ['npm run lint; node --test test/a.test.mjs', 'node --test'],
    ['npm test 2>&1 | tail -n 4', 'npm test'],
    ['echo "a; b" && pytest -q', 'pytest'],
    // In command position behind the shell's own words.
    ['(cd api && npm test)', 'npm test'],
    ['! npm test', 'npm test'],
    ['if npm test; then echo ok; fi', 'npm test'],
    // A command substitution runs what is inside it, so a runner in command position there does run.
    ['OUT=$(npm test 2>&1); echo "$OUT" | tail -n 3', 'npm test'],
    ['echo "result: $(cd api && pytest -q)"', 'pytest'],
    ['echo `go test ./...`', 'go test'],
  ]
  const mentions = [
    'git commit -m "fix; npm test passes"',
    'git commit -m "fix: the total && npm test passes"',
    "git commit -F - <<'EOF'\nfix the total\nnpm test passes now\nEOF",
    'git commit -m "$(cat <<\'EOF\'\nfix: the total\n\nnpm test passes now\nEOF\n)"',
    'cat > notes.txt <<EOF\nfirst\npytest -q\nEOF',
    'echo "$(date); npm test"',
    "echo 'next; pytest -q'",
    "grep -rn 'x | jest --ci' src",
    'echo done # ; npm test',
    "echo '$(npm test)'",
  ]
  for (const [command, runner] of runs) assert.equal(testRunner(command), runner, `runs a test runner: ${command}`)
  for (const command of mentions) assert.equal(testRunner(command), null, `only mentions one: ${command}`)
})

test('a commit message or a heredoc that mentions a test runner is not counted as a test run, and a run inside $( … ) is counted with its result unknown', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'fix/42-broken-total')
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  new Transcript({ sessionId: SESSION, cwd: repo, branch: 'fix/42-broken-total' })
    .prompt('fix the total')
    .bash('npm test', { result: 'all passing' })
    .bash('git commit -q -m "fix: the total; npm test passes now"', { result: '' })
    .bash("git commit -q --amend -F - <<'EOF'\nfix: the total\n\nnpm test passes now\nEOF", { result: '' })
    .bash('echo "next: lint && npm test"', { result: 'next: lint && npm test' })
    .bash('OUT=$(npm test 2>&1); echo "$OUT" | tail -n 3', { result: 'all passing' })
    .write(paths.main)

  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo, lastMessage: 'done' })))

  const receipt = box.readReceipt('receipts/shop/42.json')
  const runs = receipt.agents[0].test_commands
  assert.deepEqual(runs.map((run) => [run.command, run.result]), [
    ['npm test', 'passed'],
    ['OUT=$(npm test 2>&1); echo "$OUT" | tail -n 3', 'unknown'],
  ])
  assert.match(runs[1].why, /command substitution/)
  const { tool_calls: calls, test_commands: all, tests_passed: passed, tests_failed: failed, tests_unknown: unknown } = receipt.counts
  assert.deepEqual({ calls, all, passed, failed, unknown }, { calls: 5, all: 2, passed: 1, failed: 0, unknown: 1 }, 'the three lines that only mention a runner are tool calls and nothing more')
})

/** Every line of the error log under the harness home, oldest first. */
const logged = (box) => {
  const file = join(box.harnessHome, 'logs', 'errors.log')
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
}

test('a session on a detached HEAD leaves no receipt, its turn still ends, and the log says why', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  box.git(repo, 'checkout', '-q', '--detach')
  // Claude Code records the branch of a detached HEAD as "HEAD" (seen live on 2.1.311).
  const session = shortSession(box, repo, 'HEAD')

  ended(session.subagentStop())
  session.finish()
  ended(session.stop())

  assert.deepEqual(box.receiptFiles(), [], 'nothing is filed under the commit, or anywhere else')
  const log = logged(box)
  assert.equal(log.length, 2, 'one line for the stop of the subagent and one for the stop of the session')
  for (const entry of log) {
    assert.equal(entry.hook, 'receipt')
    assert.match(entry.error, /HEAD is on no branch/, 'the reason is the detached HEAD')
    assert.match(entry.error, /HARNESS-TASK/, 'and it names what would have filed the work')
  }
  assert.deepEqual(log.map((entry) => entry.event), ['SubagentStop', 'Stop'])

  const asked = box.command(repo, ['--offline'])
  assert.equal(asked.status, 1)
  assert.match(asked.stderr, /^HEAD is on no branch/, 'a person asking for the receipt there is told the same thing')
  assert.match(asked.stderr, /name the task/i)
  assert.doesNotMatch(asked.stderr, /\n\s+at /, 'in a sentence, not as a stack trace')
  assert.match(box.command(repo, ['7', '--offline']).stderr, /^No receipt yet for #7 in shop\. /, 'and can still ask for a task by its number')
})

test('a subagent that worked on a branch is still filed when the session that sent it is on a detached HEAD', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const worktree = join(box.root, 'shop.worktrees', '8-other')
  box.git(repo, 'worktree', 'add', '-q', '-b', 'fix/8-other', worktree)
  box.git(repo, 'checkout', '-q', '--detach')

  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  new Transcript({ sessionId: SESSION, cwd: repo, branch: 'HEAD' }).prompt('send a builder to the other task').agent({ agentId: AGENT, agentType: 'general-purpose' }).write(paths.main)
  new Transcript({ sessionId: SESSION, cwd: worktree, branch: 'HEAD', agentId: AGENT, agentType: 'general-purpose' }).prompt('build task 8 in its worktree').bash('npm test', { result: 'all passing' }).say('built').write(paths.subagent(AGENT))

  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })))

  assert.deepEqual(box.receiptFiles(), ['receipts/shop/8.json'], 'the session leaves no receipt, and its subagent still does')
  assert.deepEqual(rolesIn(box, 'receipts/shop/8.json'), ['subagent'])
  assert.equal(logged(box).length, 1, 'the one thing that was not filed is logged once')
})

/**
 * Bear's ruling of 2026-11-11 on where a subagent is filed: by the
 * HARNESS-TASK line that opens its brief, else by the repository and branch
 * its commits landed in, else by its directory as before.
 *
 * `orchestrated()` is the session seen live on 2.1.311: it runs in the
 * repository `shop` and sends one subagent whose every transcript line still
 * carries the session's directory and branch, though the subagent works in a
 * worktree of another repository by absolute path.
 */
function orchestrated(box, { brief, calls = (sub) => sub, sessionPrompt = 'send a builder to the tools repository', sessionBranch = 'feat/3-orchestrate' }) {
  const shop = box.repo('shop', sessionBranch)
  const tools = box.repo('tools-checkout', 'main')
  box.git(tools, 'remote', 'add', 'origin', 'https://github.com/acme/tools.git')
  const worktree = join(box.root, 'tools.worktrees', '7-fix')
  box.git(tools, 'worktree', 'add', '-q', '-b', 'wt/7-fix', worktree)

  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  const main = new Transcript({ sessionId: SESSION, cwd: shop, branch: sessionBranch })
  main.prompt(sessionPrompt).agent({ agentId: AGENT, agentType: 'general-purpose', prompt: brief }).write(paths.main)
  const sub = new Transcript({ sessionId: SESSION, cwd: shop, branch: sessionBranch, agentId: AGENT, agentType: 'general-purpose' })
  calls(sub.prompt(brief), { shop, tools, worktree }).say('built').write(paths.subagent(AGENT))

  return {
    shop,
    tools,
    worktree,
    paths,
    subagentStop: () => box.hook(subagentStopPayload({ sessionId: SESSION, transcriptPath: paths.main, agentTranscriptPath: paths.subagent(AGENT), cwd: shop, agentId: AGENT, agentType: 'general-purpose' })),
    stop: () => box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: shop })),
  }
}

test('a subagent whose brief opens with a HARNESS-TASK line is filed under the repository and issue the line names, not under the session that sent it', (t) => {
  const box = sandbox(t)
  const session = orchestrated(box, {
    brief: 'HARNESS-TASK acme/tools#7\n\nBuild the fix in the worktree, test first.',
    calls: (sub, { worktree }) => sub.bash(`cd ${worktree} && npm test`, { result: 'all passing' }).read(join(worktree, 'note.txt')),
  })

  ended(session.subagentStop())
  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/tools/7.json'], 'filed when the subagent stops, in the repository the line names')
  ended(session.stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/tools/7.json', 'receipts/shop/3.json'])
  const filed = box.readReceipt('receipts/github.com/acme/tools/7.json')
  assert.deepEqual([filed.task, filed.issue, filed.host, filed.repo, filed.remote], ['7', 7, 'github.com', 'github.com/acme/tools', 'acme/tools'])
  assert.equal(filed.branch, 'wt/7-fix', 'the branch and commit are those of the checkout the subagent worked in')
  assert.equal(filed.accepted_commit, box.git(session.worktree, 'rev-parse', 'HEAD'))
  assert.deepEqual(filed.agents.map((a) => [a.role, a.agent_id]), [['subagent', AGENT]])
  assert.deepEqual(filed.agents[0].files_read, { 'note.txt': 1 }, 'files are named from the root of that checkout')
  assert.equal(filed.counts.tests_passed, 1)
  assert.deepEqual(rolesIn(box, 'receipts/shop/3.json'), ['main'], 'the session keeps its own receipt, without the subagent')
  assert.deepEqual(logged(box), [])

  // The same stops again add nothing twice.
  ended(session.subagentStop())
  ended(session.stop())
  assert.deepEqual(rolesIn(box, 'receipts/github.com/acme/tools/7.json'), ['subagent'])
  assert.deepEqual(rolesIn(box, 'receipts/shop/3.json'), ['main'])
})

test('a HARNESS-TASK line can name a branch for work that has no issue, and a repository with no remote by its folder name', (t) => {
  const cases = [
    ['HARNESS-TASK acme/tools@chore/tidy-docs', 'receipts/github.com/acme/tools/chore%2Ftidy-docs.json', { task: 'chore/tidy-docs', issue: null }],
    ['HARNESS-TASK acme/tools@fix/12-flaky', 'receipts/github.com/acme/tools/12.json', { task: '12', issue: 12 }],
    ['HARNESS-TASK Acme/Tools#7', 'receipts/github.com/acme/tools/7.json', { task: '7', issue: 7 }],
    ['`HARNESS-TASK acme/tools#7`', 'receipts/github.com/acme/tools/7.json', { task: '7', issue: 7 }],
    ['\n\n  HARNESS-TASK acme/tools#7  ', 'receipts/github.com/acme/tools/7.json', { task: '7', issue: 7 }],
    ['HARNESS-TASK shop#9', 'receipts/shop/9.json', { task: '9', issue: 9 }],
  ]
  for (const [line, file, { task, issue }] of cases) {
    const box = sandbox(t)
    const session = orchestrated(box, { brief: `${line}\nDo the work.`, calls: (sub, { worktree }) => sub.bash(`git -C ${worktree} status --short`, { result: '' }) })
    ended(session.subagentStop())
    assert.deepEqual(box.receiptFiles(), [file], line)
    const filed = box.readReceipt(file)
    assert.deepEqual([filed.task, filed.issue], [task, issue], line)
  }
})

test('work filed by a HARNESS-TASK line for a repository the agent never touched is still filed, saying the checkout was not found', (t) => {
  const box = sandbox(t)
  const session = orchestrated(box, { brief: 'HARNESS-TASK globex/elsewhere#21\nThink about it and report.', calls: (sub) => sub.bash('echo thinking', { result: 'thinking' }) })

  ended(session.subagentStop())

  assert.deepEqual(box.receiptFiles(), ['receipts/globex/elsewhere/21.json'])
  const filed = box.readReceipt('receipts/globex/elsewhere/21.json')
  // Neither a checkout nor a host in the line: filed by owner and name alone, with no host (ruled 2026-11-11).
  assert.deepEqual([filed.issue, filed.host, filed.repo, filed.remote, filed.branch, filed.accepted_commit, filed.rollback_commit, filed.uncommitted_files], [21, null, 'globex/elsewhere', 'globex/elsewhere', null, null, null, null])
  assert.match(filed.rollback_basis, /HARNESS-TASK/)
  assert.equal(filed.counts.tool_calls, 1)
  assert.match(box.command(session.shop, ['--offline', '--json']).stderr, /^No receipt yet for #3 in shop/, 'and nothing was filed under the session')
})

test('a HARNESS-TASK line takes its host from the checkout the agent worked in, may name a host itself, and with neither the work is filed without a host and the summary says so', async (t) => {
  // Ruling of 2026-11-11: lines keep the `owner/repo` form and resolve the
  // host from the repository's remote when the line names the repository the
  // agent is in or commits to; an optional `host/owner/repo` form is for the rest.
  const inWorktree = (sub, { worktree }) => sub.bash(`git -C ${worktree} status --short`, { result: '' })
  const nowhere = (sub) => sub.bash('echo thinking', { result: 'thinking' })
  const cases = [
    // The agent worked in a checkout of acme/tools, whose remote is on github.com.
    ['HARNESS-TASK acme/tools#7', inWorktree, 'receipts/github.com/acme/tools/7.json', { host: 'github.com', repo: 'github.com/acme/tools', branch: 'wt/7-fix' }],
    ['HARNESS-TASK github.com/acme/tools#7', inWorktree, 'receipts/github.com/acme/tools/7.json', { host: 'github.com', repo: 'github.com/acme/tools', branch: 'wt/7-fix' }],
    ['HARNESS-TASK GitHub.com/Acme/Tools#7', inWorktree, 'receipts/github.com/acme/tools/7.json', { host: 'github.com', repo: 'github.com/acme/tools', branch: 'wt/7-fix' }],
    // The line names another host: the checkout on github.com is not that repository.
    ['HARNESS-TASK github.ibm.com/acme/tools#7', inWorktree, 'receipts/github.ibm.com/acme/tools/7.json', { host: 'github.ibm.com', repo: 'github.ibm.com/acme/tools', branch: null }],
    // A repository the agent never touched: the line's own host files it.
    ['HARNESS-TASK github.ibm.com/globex/elsewhere#21', nowhere, 'receipts/github.ibm.com/globex/elsewhere/21.json', { host: 'github.ibm.com', repo: 'github.ibm.com/globex/elsewhere', branch: null }],
    ['HARNESS-TASK github.ibm.com/globex/elsewhere@chore/tidy-docs', nowhere, 'receipts/github.ibm.com/globex/elsewhere/chore%2Ftidy-docs.json', { host: 'github.ibm.com', repo: 'github.ibm.com/globex/elsewhere', branch: null }],
    // Neither a checkout nor a host in the line: filed by owner and name alone.
    ['HARNESS-TASK globex/elsewhere#21', nowhere, 'receipts/globex/elsewhere/21.json', { host: null, repo: 'globex/elsewhere', branch: null }],
  ]
  const { renderSummary } = await import('../lib/summary.mjs')
  for (const [line, calls, file, { host, repo, branch }] of cases) {
    const box = sandbox(t)
    const session = orchestrated(box, { brief: `${line}\nDo the work.`, calls })
    ended(session.subagentStop())
    assert.deepEqual(box.receiptFiles(), [file], line)
    const filed = box.readReceipt(file)
    assert.deepEqual([filed.host, filed.repo, filed.branch], [host, repo, branch], line)
    const repository = renderSummary(filed).split('\n').find((l) => l.startsWith('- Repository: '))
    if (host === null) assert.match(repository, /^- Repository: globex\/elsewhere, host not known/, 'the summary says the host is not known')
    else assert.ok(repository.startsWith(`- Repository: ${repo}`) && !/host not known/.test(repository), `${line}: ${repository}`)
    assert.deepEqual(logged(box), [], line)
  }
})

test('a subagent with no HARNESS-TASK line is filed by the repository and branch its commits landed in', (t) => {
  const committed = {
    'git -C': (worktree) => `git -C ${worktree} commit -q -m "fix: the total"`,
    'cd, add and commit': (worktree) => `cd "${worktree}" && git add -A && git commit -q -F - <<'EOF'\nfix: the total\n\nnpm test passes now\nEOF`,
  }
  for (const [how, command] of Object.entries(committed)) {
    const box = sandbox(t)
    const session = orchestrated(box, {
      brief: 'Build the fix in the tools worktree, test first.',
      calls: (sub, { worktree }) => sub.bash(`cd ${worktree} && npm test`, { result: 'all passing' }).bash(command(worktree), { result: '' }),
    })

    ended(session.subagentStop())
    ended(session.stop())

    // The commit landed on `wt/7-fix`, and `wt/` is a work prefix (ruled 2026-11-11), so that is issue 7.
    assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/tools/7.json', 'receipts/shop/3.json'], `${how}: filed under the issue of the branch the commit landed on, in its repository`)
    const filed = box.readReceipt('receipts/github.com/acme/tools/7.json')
    assert.deepEqual([filed.task, filed.issue, filed.repo, filed.branch], ['7', 7, 'github.com/acme/tools', 'wt/7-fix'], how)
    assert.deepEqual(rolesIn(box, 'receipts/github.com/acme/tools/7.json'), ['subagent'], how)
    assert.deepEqual(rolesIn(box, 'receipts/shop/3.json'), ['main'], how)
  }
})

test('a commit that failed, or one made where the session is, does not move a subagent: with neither a line nor a commit elsewhere it stays under its directory', (t) => {
  const stays = {
    'a commit that failed': (sub, { worktree }) => sub.bash(`git -C ${worktree} commit -q -m "fix"`, { ok: false, result: 'nothing to commit, working tree clean' }),
    'a commit in the session\'s own repository': (sub, { shop }) => sub.bash(`git -C ${shop} commit -q -m "fix"`, { result: '' }),
    'a commit in a directory the command line does not spell out': (sub) => sub.bash('cd "$WORKTREE" && git commit -q -m "fix"', { result: '' }),
    'no commit at all': (sub, { worktree }) => sub.bash(`git -C ${worktree} log --oneline -1`, { result: 'abc1234 chore: first commit' }),
  }
  for (const [what, calls] of Object.entries(stays)) {
    const box = sandbox(t)
    const session = orchestrated(box, { brief: 'Build the fix.', calls })
    ended(session.subagentStop())
    ended(session.stop())
    assert.deepEqual(box.receiptFiles(), ['receipts/shop/3.json'], what)
    assert.deepEqual(rolesIn(box, 'receipts/shop/3.json').sort(), ['main', 'subagent'], what)
  }
})

test('a HARNESS-TASK line that opens a session\'s first prompt files the session, and the subagents that worked in its directory, under the task it names', (t) => {
  // The session runs in another repository than the one its line names, so
  // the line names the host too. Ruling of 2026-11-11: the host is part of
  // the key, a line takes it from the checkout the agent is in or commits
  // to, and the `host/owner/repo` form is for the rest.
  const work = { brief: 'Look at the worktree and report.', calls: (sub, { worktree }) => sub.read(join(worktree, 'note.txt')) }
  const box = sandbox(t)
  const session = orchestrated(box, { sessionPrompt: 'HARNESS-TASK github.com/acme/tools#7\nBuild the fix from here.', ...work })

  ended(session.subagentStop())
  ended(session.stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/tools/7.json'], 'nothing is filed under the branch the session happened to be on')
  assert.deepEqual(rolesIn(box, 'receipts/github.com/acme/tools/7.json').sort(), ['main', 'subagent'])
  assert.equal(box.readReceipt('receipts/github.com/acme/tools/7.json').counts.user_prompts, 1)
  assert.equal(box.readReceipt('receipts/github.com/acme/tools/7.json').branch, 'wt/7-fix', 'the checkout the subagent found says the branch for both')

  // Without the host in the line the task is still one file. Ruling of
  // 2026-11-11: one task must not end up in two files. The subagent worked in
  // a checkout, whose remote says the host. The session's own agent did not,
  // and is filed under the one host the harness home holds that repository
  // under, which is where its subagent was filed.
  for (const events of [['subagentStop', 'stop'], ['stop']]) {
    const other = sandbox(t)
    const unnamed = orchestrated(other, { sessionPrompt: 'HARNESS-TASK acme/tools#7\nBuild the fix from here.', ...work })
    for (const event of events) ended(unnamed[event]())
    assert.deepEqual(other.receiptFiles(), ['receipts/github.com/acme/tools/7.json'], `${events.join(' then ')}: one file for the task`)
    assert.deepEqual(rolesIn(other, 'receipts/github.com/acme/tools/7.json').sort(), ['main', 'subagent'], events.join(' then '))
    const filed = other.readReceipt('receipts/github.com/acme/tools/7.json')
    assert.deepEqual([filed.host, filed.branch, filed.counts.user_prompts], ['github.com', 'wt/7-fix', 1], events.join(' then '))
    assert.deepEqual(logged(other), [], events.join(' then '))
  }
})

/**
 * Ruling of 2026-11-11: one task must not end up in two files. When the host
 * of an agent's work cannot be told (a session outside the repository whose
 * line names no host), the harness home is looked at: if exactly one host
 * folder already holds that owner and repository, the work is filed there; if
 * none or more than one does, it is filed without a host. And when a later
 * stop of the same session finds a host for a task it earlier filed without
 * one, the session's part of the host-less receipt is carried into the host's
 * file.
 *
 * `checkoutOf()` is a checkout of a repository on some host, with a worktree
 * on `branch`. `outside()` is a session in the repository `shop`, which has
 * no remote, whose first prompt names a task of `acme/tools` with no host. In
 * its first turn its own agent works alone. `sendSubagent()` is a later
 * turn: it sends a subagent that reads a file in `worktree`, or in the place
 * it is given, or in `shop` itself. `lookIn()` is a turn in which its own
 * agent reads a file in the place it is given.
 */
const FOURTH_SESSION = '44444444-5555-4666-8777-888888888888'
const SECOND_AGENT = 'b2c3d4e5f6071829'

function checkoutOf(box, name, remote, branch = 'wt/7-fix') {
  const checkout = box.repo(name, 'main')
  box.git(checkout, 'remote', 'add', 'origin', remote)
  const worktree = join(box.root, `${name}.worktrees`, branch.replace(/\W+/g, '-'))
  box.git(checkout, 'worktree', 'add', '-q', '-b', branch, worktree)
  return worktree
}

function outside(box, shop, { sessionId = SESSION, line = 'HARNESS-TASK acme/tools#7', worktree = null } = {}) {
  const paths = transcriptPaths(join(box.projects, 'project'), sessionId)
  const main = new Transcript({ sessionId, cwd: shop, branch: 'feat/3-orchestrate' })
  main.prompt(`${line}\nStart on the fix.`).bash('echo planning', { result: 'planning' }).write(paths.main)
  return {
    stop: () => box.hook(stopPayload({ sessionId, transcriptPath: paths.main, cwd: shop })),
    lookIn: (place) => main.prompt('Look at it yourself.').read(join(place, 'note.txt')).write(paths.main),
    sendSubagent({ agentId = AGENT, to = worktree, brief = 'Look at the worktree and report.' } = {}) {
      main.prompt('Now send a builder.').agent({ agentId, agentType: 'general-purpose', prompt: brief }).write(paths.main)
      new Transcript({ sessionId, cwd: shop, branch: 'feat/3-orchestrate', agentId, agentType: 'general-purpose' }).prompt(brief).read(join(to ?? shop, 'note.txt')).say('built').write(paths.subagent(agentId))
      return box.hook(subagentStopPayload({ sessionId, transcriptPath: paths.main, agentTranscriptPath: paths.subagent(agentId), cwd: shop, agentId, agentType: 'general-purpose' }))
    },
  }
}

test('an agent whose HARNESS-TASK line names no host is filed under the one host that already holds that repository, and without a host when more than one does', async (t) => {
  const { renderSummary } = await import('../lib/summary.mjs')
  const box = sandbox(t)
  const shop = box.repo('shop', 'feat/3-orchestrate')
  // Someone worked in a checkout on github.com, so the harness home holds the repository under one host.
  ended(shortSession(box, checkoutOf(box, 'tools-dot-com', 'https://github.com/acme/tools.git'), 'wt/7-fix', { sessionId: OTHER_SESSION }).stop())
  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/tools/7.json'])

  ended(outside(box, shop, { line: 'HARNESS-TASK acme/tools#21' }).stop())
  ended(outside(box, shop, { sessionId: THIRD_SESSION, line: 'HARNESS-TASK Acme/Tools#22' }).stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/tools/21.json', 'receipts/github.com/acme/tools/22.json', 'receipts/github.com/acme/tools/7.json'], 'in any letter case, beside the receipts of the checkout')
  const filed = box.readReceipt('receipts/github.com/acme/tools/21.json')
  assert.deepEqual([filed.issue, filed.host, filed.repo, filed.remote, filed.branch, filed.accepted_commit, filed.session_ids], [21, 'github.com', 'github.com/acme/tools', 'acme/tools', null, null, [SESSION]])
  assert.match(filed.rollback_basis, /no checkout of the repository named by the HARNESS-TASK line was found/, 'the receipt still says no checkout was found')
  assert.match(filed.rollback_basis, /github\.com, the one host/, 'and says why it is under that host')
  assert.match(renderSummary(filed), /^- Repository: github\.com\/acme\/tools$/m)
  assert.ok(!renderSummary(filed).includes('host not known'))

  // The same owner and name turns up on a second host: nothing tells which is meant, and none is guessed.
  ended(shortSession(box, checkoutOf(box, 'tools-enterprise', 'git@github.ibm.com:acme/tools.git', 'fix/9-other'), 'fix/9-other', { sessionId: LOOKER }).stop())
  ended(outside(box, shop, { sessionId: FOURTH_SESSION, line: 'HARNESS-TASK acme/tools#23' }).stop())

  assert.deepEqual(box.receiptFiles(), [
    'receipts/acme/tools/23.json',
    'receipts/github.com/acme/tools/21.json',
    'receipts/github.com/acme/tools/22.json',
    'receipts/github.com/acme/tools/7.json',
    'receipts/github.ibm.com/acme/tools/9.json',
  ])
  const unknown = box.readReceipt('receipts/acme/tools/23.json')
  assert.deepEqual([unknown.host, unknown.repo], [null, 'acme/tools'])
  assert.match(renderSummary(unknown), /^- Repository: acme\/tools, host not known$/m)
  assert.deepEqual(logged(box), [])
})

test('a session first filed without a host is carried into the host\'s file when a later stop of it finds the host, and no second file is left for it', (t) => {
  const box = sandbox(t)
  const shop = box.repo('shop', 'feat/3-orchestrate')
  const worktree = checkoutOf(box, 'tools-checkout', 'https://github.com/acme/tools.git')
  const session = outside(box, shop, { worktree })

  // First turn: the session's own agent works alone. Nothing tells the host.
  ended(session.stop())
  assert.deepEqual(box.receiptFiles(), ['receipts/acme/tools/7.json'])
  assert.equal(box.readReceipt('receipts/acme/tools/7.json').host, null)

  // Second turn: it sends a subagent that works in a checkout, whose remote says the host.
  ended(session.sendSubagent())
  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/tools/7.json'], 'the host-less file is gone when the subagent stops')
  const carried = box.readReceipt('receipts/github.com/acme/tools/7.json')
  assert.deepEqual(carried.agents.map((a) => a.role).sort(), ['main', 'subagent'], "the session's own run came over")
  assert.deepEqual([carried.host, carried.branch, carried.session_ids, carried.counts.sessions, carried.counts.agents, carried.counts.user_prompts, carried.tools], ['github.com', 'wt/7-fix', [SESSION], 1, 2, 1, { Bash: 1, Read: 1 }], 'with its counts, as the first turn left them')

  // The session stops: its own run is written again, whole, into the same file.
  ended(session.stop())
  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/tools/7.json'])
  const final = box.readReceipt('receipts/github.com/acme/tools/7.json')
  assert.deepEqual([final.counts.agents, final.counts.user_prompts, final.branch], [2, 2, 'wt/7-fix'])
  assert.deepEqual(logged(box), [])
})

test('carrying a session over moves only that session: another session in the host-less receipt stays, and its file counts what it still holds', (t) => {
  const box = sandbox(t)
  const shop = box.repo('shop', 'feat/3-orchestrate')
  const worktree = checkoutOf(box, 'tools-checkout', 'https://github.com/acme/tools.git')
  // Another session, also outside the repository, named the same task the same way and ended for good.
  ended(outside(box, shop, { sessionId: OTHER_SESSION }).stop())
  const session = outside(box, shop, { worktree })
  ended(session.stop())
  assert.deepEqual(box.receiptFiles(), ['receipts/acme/tools/7.json'])
  assert.deepEqual(box.readReceipt('receipts/acme/tools/7.json').session_ids, [OTHER_SESSION, SESSION])

  ended(session.sendSubagent())
  ended(session.stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/acme/tools/7.json', 'receipts/github.com/acme/tools/7.json'])
  const moved = box.readReceipt('receipts/github.com/acme/tools/7.json')
  assert.deepEqual([moved.session_ids, moved.counts.agents, moved.agents.map((a) => a.role).sort()], [[SESSION], 2, ['main', 'subagent']])
  const left = box.readReceipt('receipts/acme/tools/7.json')
  assert.deepEqual([left.host, left.session_ids, left.counts.sessions, left.counts.agents, left.counts.tool_calls, left.tools], [null, [OTHER_SESSION], 1, 1, 1, { Bash: 1 }], 'the other session is not this one\'s to move')
  assert.deepEqual(logged(box), [])
})

test('a receipt written before receipts said their host is left byte for byte, even when a session in it later finds the host', (t) => {
  // Ruling of 2026-11-11: old-layout files are left alone. Such a file has no `host` at all.
  const box = sandbox(t)
  const shop = box.repo('shop', 'feat/3-orchestrate')
  const worktree = checkoutOf(box, 'tools-checkout', 'https://github.com/acme/tools.git')
  const session = outside(box, shop, { worktree })
  ended(session.stop())
  const old = join(box.harnessHome, 'receipts/acme/tools/7.json')
  const { host, ...asWrittenBefore } = JSON.parse(readFileSync(old, 'utf8'))
  assert.equal(host, null)
  writeFileSync(old, `${JSON.stringify(asWrittenBefore, null, 2)}\n`)
  const before = readFileSync(old, 'utf8')

  ended(session.sendSubagent())
  ended(session.stop())

  assert.equal(readFileSync(old, 'utf8'), before)
  assert.deepEqual(box.receiptFiles(), ['receipts/acme/tools/7.json', 'receipts/github.com/acme/tools/7.json'])
  assert.deepEqual(rolesIn(box, 'receipts/github.com/acme/tools/7.json').sort(), ['main', 'subagent'], 'the session is filed whole under the host all the same')
})

test('where two hosts hold the repository, a session\'s own agent is filed with the subagent it sent into a checkout, and a host it was first filed under by mistake no longer holds it', (t) => {
  const box = sandbox(t)
  const shop = box.repo('shop', 'feat/3-orchestrate')
  const worktree = checkoutOf(box, 'tools-checkout', 'https://github.com/acme/tools.git')
  // The harness home already holds the same owner and name on another host, for another task.
  ended(shortSession(box, checkoutOf(box, 'tools-enterprise', 'git@github.ibm.com:acme/tools.git', 'fix/9-other'), 'fix/9-other', { sessionId: OTHER_SESSION }).stop())

  // In one turn: the subagent's checkout says github.com, and the session's own agent goes with it.
  const session = outside(box, shop, { worktree })
  ended(session.sendSubagent())
  ended(session.stop())
  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/tools/7.json', 'receipts/github.ibm.com/acme/tools/9.json'])
  assert.deepEqual(rolesIn(box, 'receipts/github.com/acme/tools/7.json').sort(), ['main', 'subagent'])

  // Over two turns. In the first only the other host holds the repository, so
  // the session's own agent is filed there. In the second its subagent works in
  // a checkout on github.com: the session is filed there, and nowhere else.
  const later = sandbox(t)
  const laterShop = later.repo('shop', 'feat/3-orchestrate')
  const laterWorktree = checkoutOf(later, 'tools-checkout', 'https://github.com/acme/tools.git')
  ended(shortSession(later, checkoutOf(later, 'tools-enterprise', 'git@github.ibm.com:acme/tools.git', 'fix/7-other'), 'fix/7-other', { sessionId: OTHER_SESSION }).stop())
  const twoTurns = outside(later, laterShop, { worktree: laterWorktree })
  ended(twoTurns.stop())
  assert.deepEqual(later.receiptFiles(), ['receipts/github.ibm.com/acme/tools/7.json'])
  assert.deepEqual(later.readReceipt('receipts/github.ibm.com/acme/tools/7.json').session_ids, [OTHER_SESSION, SESSION], 'the one host the home held it under')

  ended(twoTurns.sendSubagent())
  ended(twoTurns.stop())
  assert.deepEqual(later.receiptFiles(), ['receipts/github.com/acme/tools/7.json', 'receipts/github.ibm.com/acme/tools/7.json'])
  assert.deepEqual(rolesIn(later, 'receipts/github.com/acme/tools/7.json').sort(), ['main', 'subagent'])
  const elsewhere = later.readReceipt('receipts/github.ibm.com/acme/tools/7.json')
  assert.deepEqual([elsewhere.session_ids, elsewhere.counts.sessions, elsewhere.branch], [[OTHER_SESSION], 1, 'fix/7-other'], 'the other host keeps only the session that worked there')
  assert.deepEqual(logged(later), [])
})

test('a session whose subagents work in checkouts of one owner and name on two hosts is itself filed without a host, and each subagent stays under its own host', async (t) => {
  const { renderSummary } = await import('../lib/summary.mjs')
  const box = sandbox(t)
  const shop = box.repo('shop', 'feat/3-orchestrate')
  const session = outside(box, shop)
  const files = ['receipts/acme/tools/7.json', 'receipts/github.com/acme/tools/7.json', 'receipts/github.ibm.com/acme/tools/7.json']
  const agentsIn = (file) => box.readReceipt(file).agents.map((a) => a.agent_id)

  // The session's own agent stops first and is filed without a host. The first
  // subagent finds one host, and the session is carried there. The second
  // finds another: now nothing tells which of the two the session means.
  ended(session.stop())
  ended(session.sendSubagent({ to: checkoutOf(box, 'tools-checkout', 'https://github.com/acme/tools.git') }))
  assert.deepEqual(box.receiptFiles(), [files[1]])
  ended(session.sendSubagent({ to: checkoutOf(box, 'tools-enterprise', 'git@github.ibm.com:acme/tools.git'), agentId: SECOND_AGENT }))

  for (const stop of ['the first stop after', 'the stop after that']) {
    ended(session.stop())
    assert.deepEqual(box.receiptFiles(), files, stop)
    assert.deepEqual([agentsIn(files[0]), agentsIn(files[1]), agentsIn(files[2])], [[null], [AGENT], [SECOND_AGENT]], `${stop}: each agent is in one file`)
  }
  assert.match(renderSummary(box.readReceipt(files[0])), /^- Repository: acme\/tools, host not known$/m)
  assert.equal(box.readReceipt(files[0]).counts.user_prompts, 3, 'the session is counted once, whole')
  assert.deepEqual(logged(box), [])
})

test("the carry never writes over an entry the host's file already has: the host-less copy stays while the two differ, and goes when they are the same", (t) => {
  // As after a carry that was cut short between its two files: the host's file
  // already has the session's own run, and the host-less file has it still.
  const cutShort = (change) => {
    const box = sandbox(t)
    const session = outside(box, box.repo('shop', 'feat/3-orchestrate'), { worktree: checkoutOf(box, 'tools-checkout', 'https://github.com/acme/tools.git') })
    ended(session.stop())
    const hostless = JSON.parse(readFileSync(join(box.harnessHome, 'receipts/acme/tools/7.json'), 'utf8'))
    mkdirSync(join(box.harnessHome, 'receipts/github.com/acme/tools'), { recursive: true })
    writeFileSync(join(box.harnessHome, 'receipts/github.com/acme/tools/7.json'), `${JSON.stringify({ ...hostless, host: 'github.com', repo: 'github.com/acme/tools', agents: hostless.agents.map(change) }, null, 2)}\n`)
    return { box, session }
  }
  const ownRun = (box, file) => box.readReceipt(file).agents.find((a) => a.role === 'main')

  const same = cutShort((run) => run)
  ended(same.session.sendSubagent())
  assert.deepEqual(same.box.receiptFiles(), ['receipts/github.com/acme/tools/7.json'], 'the same run in both: the host-less copy goes')
  assert.deepEqual(rolesIn(same.box, 'receipts/github.com/acme/tools/7.json').sort(), ['main', 'subagent'])

  const differs = cutShort((run) => ({ ...run, user_prompts: 9 }))
  ended(differs.session.sendSubagent())
  assert.deepEqual(differs.box.receiptFiles(), ['receipts/acme/tools/7.json', 'receipts/github.com/acme/tools/7.json'], 'two accounts of one run: neither is thrown away')
  assert.equal(ownRun(differs.box, 'receipts/github.com/acme/tools/7.json').user_prompts, 9, "the host's file is not written over")
  assert.equal(ownRun(differs.box, 'receipts/acme/tools/7.json').user_prompts, 1)
  // The session's own agent stops: it is filed afresh, whole, and that settles it.
  ended(differs.session.stop())
  assert.deepEqual(differs.box.receiptFiles(), ['receipts/github.com/acme/tools/7.json'])
  assert.equal(ownRun(differs.box, 'receipts/github.com/acme/tools/7.json').user_prompts, 2)
  assert.deepEqual([...logged(same.box), ...logged(differs.box)], [])
})

test('a subagent whose own brief names a repository and no host is filed under the one host that holds it, when it stops and when its session does', (t) => {
  const box = sandbox(t)
  const shop = box.repo('shop', 'feat/3-orchestrate')
  ended(shortSession(box, checkoutOf(box, 'tools-dot-com', 'https://github.com/acme/tools.git'), 'wt/7-fix', { sessionId: OTHER_SESSION }).stop())
  // The session's own prompt names no task: it is filed by its directory.
  const session = outside(box, shop, { line: 'Plan the week.' })

  ended(session.sendSubagent({ to: null, brief: 'HARNESS-TASK acme/tools#31\nRead the note and report.' }))
  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/tools/31.json', 'receipts/github.com/acme/tools/7.json'])
  ended(session.stop())
  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/tools/31.json', 'receipts/github.com/acme/tools/7.json', 'receipts/shop/3.json'])
  const filed = box.readReceipt('receipts/github.com/acme/tools/31.json')
  assert.deepEqual([filed.host, filed.session_ids, filed.agents.map((a) => a.role)], ['github.com', [SESSION], ['subagent']])
  assert.deepEqual(rolesIn(box, 'receipts/shop/3.json'), ['main'])
  assert.deepEqual(logged(box), [])
})

test('a session filed under the one host the harness home held is taken out of that file when its own agent later works in a checkout on another host', (t) => {
  const box = sandbox(t)
  const shop = box.repo('shop', 'feat/3-orchestrate')
  ended(shortSession(box, checkoutOf(box, 'tools-enterprise', 'git@github.ibm.com:acme/tools.git', 'fix/7-other'), 'fix/7-other', { sessionId: OTHER_SESSION }).stop())
  const session = outside(box, shop)

  // First turn: nothing tells the host, and the home holds the repository under one.
  ended(session.stop())
  assert.deepEqual(box.receiptFiles(), ['receipts/github.ibm.com/acme/tools/7.json'])
  assert.deepEqual(box.readReceipt('receipts/github.ibm.com/acme/tools/7.json').session_ids, [OTHER_SESSION, SESSION])

  // Second turn: the session's own agent works in a checkout, and its remote says another host.
  session.lookIn(checkoutOf(box, 'tools-checkout', 'https://github.com/acme/tools.git'))
  ended(session.stop())
  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/tools/7.json', 'receipts/github.ibm.com/acme/tools/7.json'])
  const filed = box.readReceipt('receipts/github.com/acme/tools/7.json')
  assert.deepEqual([filed.session_ids, filed.branch, filed.counts.user_prompts], [[SESSION], 'wt/7-fix', 2], 'a line files a run whole, in one place')
  const elsewhere = box.readReceipt('receipts/github.ibm.com/acme/tools/7.json')
  assert.deepEqual([elsewhere.session_ids, elsewhere.counts.sessions], [[OTHER_SESSION], 1], 'and the host it was first filed under no longer counts it')
  assert.deepEqual(logged(box), [])
})

test('an agent whose own checkout told its host is never taken out of the receipt of the same owner and name on another host', (t) => {
  // What brings a looked-for host into line must not reach work whose host a
  // checkout told. One session, seen first in a checkout on one host and then
  // in a checkout on the other: each receipt keeps what its stop filed.
  const box = sandbox(t)
  ended(shortSession(box, checkoutOf(box, 'tools-enterprise', 'git@github.ibm.com:acme/tools.git', 'fix/7-other'), 'fix/7-other').stop())
  ended(shortSession(box, checkoutOf(box, 'tools-checkout', 'https://github.com/acme/tools.git'), 'wt/7-fix').stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/tools/7.json', 'receipts/github.ibm.com/acme/tools/7.json'])
  for (const file of box.receiptFiles()) assert.deepEqual([box.readReceipt(file).session_ids, rolesIn(box, file).sort()], [[SESSION], ['main', 'subagent']], file)
  assert.deepEqual(logged(box), [])
})

test('the folders that hold a repository, one for each host and one for work filed without a host, are found the same way for receipts and for state', async (t) => {
  // State recorded in a checkout takes the host from the checkout, as here;
  // the lookup is one function for both folders, for when state follows a
  // HARNESS-TASK line. The state is recorded through the tool, as an agent
  // does (ruling 1 of 2026-11-11 removed the command's recording subcommands).
  const { foldersHolding } = await import('../lib/home.mjs')
  const { recordState } = await import('./helpers/state-server.mjs')
  const box = sandbox(t)
  const hosts = (kind, remote) => foldersHolding(box.harnessHome, kind, remote).filter((found) => found.host !== null).map((found) => found.name)

  assert.deepEqual(hosts('receipts', 'acme/tools'), [])
  assert.deepEqual(hosts('state', 'acme/tools'), [])

  const dotCom = checkoutOf(box, 'tools-dot-com', 'https://github.com/acme/tools.git')
  ended(shortSession(box, dotCom, 'wt/7-fix').stop())
  recordState(box, dotCom, 'decision', 'Decided in the checkout on github.com')
  assert.deepEqual(hosts('receipts', 'acme/tools'), ['github.com/acme/tools'])
  assert.deepEqual(hosts('state', 'Acme/Tools'), ['github.com/acme/tools'], 'in any letter case')
  assert.deepEqual(hosts('state', 'acme/other'), [], 'another repository of the same owner is not it')
  assert.deepEqual(hosts('state', 'tools'), [], 'a repository with no owner has no host')

  const enterprise = checkoutOf(box, 'tools-enterprise', 'git@github.ibm.com:acme/tools.git', 'fix/9-other')
  ended(shortSession(box, enterprise, 'fix/9-other', { sessionId: OTHER_SESSION }).stop())
  recordState(box, enterprise, 'decision', 'Decided in the checkout on the other host')
  assert.deepEqual(hosts('receipts', 'acme/tools'), ['github.com/acme/tools', 'github.ibm.com/acme/tools'])
  assert.deepEqual(hosts('state', 'acme/tools'), ['github.com/acme/tools', 'github.ibm.com/acme/tools'])

  // A folder that holds no file of a task holds nothing.
  mkdirSync(join(box.harnessHome, 'receipts', 'gitlab.example', 'acme', 'tools'), { recursive: true })
  assert.deepEqual(hosts('receipts', 'acme/tools'), ['github.com/acme/tools', 'github.ibm.com/acme/tools'])

  // Work filed without a host is in a folder of its own, which names no host.
  ended(outside(box, box.repo('shop', 'feat/3-orchestrate'), { sessionId: THIRD_SESSION }).stop())
  const all = foldersHolding(box.harnessHome, 'receipts', 'acme/tools')
  assert.deepEqual(all.map((found) => [found.host, found.name]), [[null, 'acme/tools'], ['github.com', 'github.com/acme/tools'], ['github.ibm.com', 'github.ibm.com/acme/tools']])
  assert.deepEqual(all.map((found) => found.dir), ['acme/tools', 'github.com/acme/tools', 'github.ibm.com/acme/tools'].map((folder) => join(box.harnessHome, 'receipts', folder)))
  assert.deepEqual(foldersHolding(box.harnessHome, 'state', 'acme/tools').map((found) => found.host), ['github.com', 'github.ibm.com'], 'state recorded in a checkout is filed under its host')
})

test('a subagent that only inherits its session\'s HARNESS-TASK line is filed where its commits landed when that is another repository, and its own line still comes first', (t) => {
  // Ruling of 2026-11-11 on the order that names a subagent's task: its own
  // brief's HARNESS-TASK line, then where its commits landed, then the
  // session's line, then its directory.
  const commit = (sub, { worktree }) => sub.bash(`cd ${worktree} && npm test`, { result: 'all passing' }).bash(`git -C ${worktree} commit -q -m "fix: the total"`, { result: '' })

  const box = sandbox(t)
  const session = orchestrated(box, { sessionPrompt: 'HARNESS-TASK shop#12\nSend a builder to the tools repository.', brief: 'Build the fix in the tools worktree, test first.', calls: commit })
  ended(session.subagentStop())
  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/tools/7.json'], 'filed when the subagent stops, by its commit and not by the line it only inherits')
  ended(session.stop())
  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/tools/7.json', 'receipts/shop/12.json'])
  assert.deepEqual(rolesIn(box, 'receipts/github.com/acme/tools/7.json'), ['subagent'])
  assert.deepEqual(rolesIn(box, 'receipts/shop/12.json'), ['main'], 'the session is filed by its own line, without the subagent')
  assert.equal(box.readReceipt('receipts/github.com/acme/tools/7.json').counts.tests_passed, 1)

  // A line of its own comes before its commits.
  const other = sandbox(t)
  const named = orchestrated(other, { sessionPrompt: 'HARNESS-TASK shop#12\nSend a builder.', brief: 'HARNESS-TASK shop#40\nBuild the fix in the tools worktree.', calls: commit })
  ended(named.subagentStop())
  ended(named.stop())
  assert.deepEqual(other.receiptFiles(), ['receipts/shop/12.json', 'receipts/shop/40.json'])
  assert.deepEqual(rolesIn(other, 'receipts/shop/40.json'), ['subagent'])
  assert.deepEqual(rolesIn(other, 'receipts/shop/12.json'), ['main'])
})

test('a HARNESS-TASK line files work done on a detached HEAD, which nothing else does', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  box.git(repo, 'checkout', '-q', '--detach')
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  new Transcript({ sessionId: SESSION, cwd: repo, branch: 'HEAD' }).prompt('HARNESS-TASK shop#7\nBisect the failure.').bash('git bisect start', { result: '' }).write(paths.main)

  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })))

  assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json'])
  const filed = box.readReceipt('receipts/shop/7.json')
  assert.deepEqual([filed.issue, filed.repo, filed.branch], [7, 'shop', null], 'the receipt says the checkout was on no branch')
  assert.equal(filed.accepted_commit, box.git(repo, 'rev-parse', 'HEAD'))
  assert.deepEqual(logged(box), [], 'and nothing is logged, since the work was filed')
})

test('a first line that starts with HARNESS-TASK but is not in the form is logged and the work is filed as if it were not there, and a line further down is never read', (t) => {
  const briefs = {
    'HARNESS-TASK tools 7\nBuild it.': true,
    'HARNESS-TASK acme/tools#0\nBuild it.': true,
    // Three names are host, owner and name (ruled 2026-11-11); four are no form.
    'HARNESS-TASK a/acme/tools/extra#7\nBuild it.': true,
    'Build it.\nHARNESS-TASK acme/tools#7': false,
    'The form is HARNESS-TASK <owner>/<repo>#<issue>.\nBuild it.': false,
  }
  for (const [brief, isLogged] of Object.entries(briefs)) {
    const box = sandbox(t)
    const session = orchestrated(box, { brief, calls: (sub, { worktree }) => sub.read(join(worktree, 'note.txt')) })
    ended(session.subagentStop())
    assert.deepEqual(box.receiptFiles(), ['receipts/shop/3.json'], brief)
    const log = logged(box)
    assert.equal(log.length, isLogged ? 1 : 0, brief)
    if (isLogged) {
      assert.match(log[0].error, /HARNESS-TASK <owner>\/<repo>#<issue>/, 'the log gives the form')
      assert.ok(log[0].error.includes(brief.split('\n')[0]), 'and the line as it was written')
    }
  }
})

/**
 * Bear's ruling of 2026-11-11 on a session that changes branch: it is split,
 * and each tool call is counted under the branch that was checked out when it
 * ran, read from the branch recorded on each transcript line and from the
 * session's own checkout and switch commands.
 *
 * `twoBranches()` writes a session that works on feat/7-first, changes to
 * fix/9-second in the way `change` says, and works there. Seen live on
 * 2.1.311: the branch on a transcript line is that of the directory the
 * session started in, and it follows a checkout a line or so late.
 */
function twoBranches(box, change, { after = true } = {}) {
  const repo = box.repo('shop', 'feat/7-first')
  const firstTip = box.commit(repo)
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  const main = new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-first' })
  main.prompt('fix the total').read(join(repo, 'note.txt')).bash('npm test', { ok: false, result: '1 failing' })
  change(main, repo)
  if (after) main.prompt('now the other one').read(join(repo, 'note.txt')).read(join(repo, 'work.txt')).bash('npm test', { result: 'all passing' })
  main.say('done').write(paths.main)
  box.git(repo, 'checkout', '-q', '-b', 'fix/9-second', 'main')
  return { repo, paths, firstTip, stop: () => box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })) }
}

test("a session that changes branch is split, and each task's receipt holds only the work done on its branch", (t) => {
  const box = sandbox(t)
  const session = twoBranches(box, (main) => {
    main.bash('git checkout -b fix/9-second main', { result: "Switched to a new branch 'fix/9-second'" })
    main.branch = 'fix/9-second'
  })

  ended(session.stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json', 'receipts/shop/9.json'])
  const first = box.readReceipt('receipts/shop/7.json')
  const second = box.readReceipt('receipts/shop/9.json')
  const some = ({ tool_calls, files_read, test_commands, tests_passed, tests_failed, retries, user_prompts, agents }) => ({ tool_calls, files_read, test_commands, tests_passed, tests_failed, retries, user_prompts, agents })
  assert.deepEqual(some(first.counts), { tool_calls: 3, files_read: 1, test_commands: 1, tests_passed: 0, tests_failed: 1, retries: 0, user_prompts: 1, agents: 1 }, 'the first task has the work done before the change, and the command that made the change')
  assert.deepEqual(some(second.counts), { tool_calls: 3, files_read: 2, test_commands: 1, tests_passed: 1, tests_failed: 0, retries: 1, user_prompts: 1, agents: 1 }, 'the second task has the work done after it; the test run that failed before and was run again is its retry')
  assert.deepEqual([first.tools, second.tools], [{ Bash: 2, Read: 1 }, { Bash: 1, Read: 2 }])

  assert.deepEqual([first.branch, first.accepted_commit, first.uncommitted_files], ['feat/7-first', session.firstTip, null], 'the branch that was left is recorded at its own commit, and its uncommitted files are not counted')
  assert.equal(first.rollback_commit, box.git(session.repo, 'rev-parse', 'main'))
  assert.deepEqual([second.branch, second.accepted_commit, second.uncommitted_files], ['fix/9-second', box.git(session.repo, 'rev-parse', 'HEAD'), 0])
  assert.equal(first.agents[0].handoff, null)
  assert.equal(first.agents[0].transcript, second.agents[0].transcript, 'both entries point at the one transcript')

  // The same stop again changes nothing in the receipt of the branch that was left.
  const before = readFileSync(join(box.harnessHome, 'receipts/shop/7.json'), 'utf8')
  ended(session.stop())
  assert.equal(readFileSync(join(box.harnessHome, 'receipts/shop/7.json'), 'utf8'), before)
  assert.deepEqual(some(box.readReceipt('receipts/shop/9.json').counts), some(second.counts))
})

test('the place of the split is the command that changed branch, however the transcript shows the change', (t) => {
  const changes = {
    'git switch -c, with the new branch on the lines only two lines later': (main, repo) => {
      main.bash('git switch -c fix/9-second main', { result: '' })
      main.prompt('now the other one').read(join(repo, 'note.txt'))
      main.branch = 'fix/9-second'
      main.read(join(repo, 'work.txt')).bash('npm test', { result: 'all passing' })
    },
    'git checkout <name>, which could be a file: the next line carries the new branch': (main, repo) => {
      main.bash('git checkout fix/9-second', { result: '' })
      main.branch = 'fix/9-second'
      main.prompt('now the other one').read(join(repo, 'note.txt')).read(join(repo, 'work.txt')).bash('npm test', { result: 'all passing' })
    },
    "the new branch already on the changing command's own lines": (main, repo) => {
      main.branch = 'fix/9-second'
      main.bash('cd . && git checkout fix/9-second', { result: '' })
      main.prompt('now the other one').read(join(repo, 'note.txt')).read(join(repo, 'work.txt')).bash('npm test', { result: 'all passing' })
    },
  }
  for (const [how, change] of Object.entries(changes)) {
    const box = sandbox(t)
    ended(twoBranches(box, change, { after: false }).stop())
    assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json', 'receipts/shop/9.json'], how)
    assert.deepEqual([box.readReceipt('receipts/shop/7.json').tools, box.readReceipt('receipts/shop/9.json').tools], [{ Bash: 2, Read: 1 }, { Bash: 1, Read: 2 }], how)
    assert.deepEqual([box.readReceipt('receipts/shop/7.json').counts.user_prompts, box.readReceipt('receipts/shop/9.json').counts.user_prompts], [1, 1], how)
  }
})

test('a branch changed outside the session is seen from the branch on the lines alone, and a change that is the last thing done moves no work', (t) => {
  const outside = sandbox(t)
  ended(twoBranches(outside, (main) => {
    main.branch = 'fix/9-second'
  }).stop())
  assert.deepEqual([outside.readReceipt('receipts/shop/7.json').tools, outside.readReceipt('receipts/shop/9.json').tools], [{ Bash: 1, Read: 1 }, { Bash: 1, Read: 2 }])

  const last = sandbox(t)
  ended(twoBranches(last, (main) => main.bash('git checkout fix/9-second', { result: '' }), { after: false }).stop())
  assert.deepEqual(last.receiptFiles(), ['receipts/shop/7.json'], 'nothing was done on the new branch, so it gets no receipt')
  assert.deepEqual(last.readReceipt('receipts/shop/7.json').tools, { Bash: 2, Read: 1 })
  assert.deepEqual(last.readReceipt('receipts/shop/7.json').agents[0].handoff, null)
})

test('a checkout of a file, a change of branch in another repository and one that failed do not split a session', (t) => {
  const notChanges = {
    'git checkout -- <file>': (main) => main.bash('git checkout -- note.txt', { result: '' }),
    'git checkout <commit> -- <file>': (main) => main.bash('git checkout main -- note.txt', { result: '' }),
    'git -C <another repository> checkout -b': (main, repo) => main.bash(`git -C ${join(repo, '..', 'elsewhere')} checkout -b fix/9-second`, { result: '' }),
    'a checkout that failed': (main) => main.bash('git checkout -b fix/9-second', { ok: false, result: "fatal: a branch named 'fix/9-second' already exists" }),
  }
  for (const [what, command] of Object.entries(notChanges)) {
    const box = sandbox(t)
    const elsewhere = box.repo('elsewhere', 'main')
    const repo = box.repo('shop', 'feat/7-first')
    const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
    const main = new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-first' })
    command(main.prompt('fix the total').read(join(repo, 'note.txt')), repo).read(join(repo, 'note.txt')).say('done').write(paths.main)
    ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })))
    assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json'], what)
    assert.equal(box.readReceipt('receipts/shop/7.json').counts.tool_calls, 3, what)
    assert.equal(elsewhere.length > 0, true)
  }
})

test('work on a branch a session came back to, and on two branches named for one issue, is one entry in one receipt', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-first')
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  const main = new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-first' })
  const step = (command, branch, file) => {
    main.bash(command, { result: '' })
    main.branch = branch
    main.read(join(repo, file))
  }
  main.prompt('do all of it').read(join(repo, 'a.txt'))
  step('git switch -c fix/9-a main', 'fix/9-a', 'b.txt')
  step('git switch -c feat/9-b main', 'feat/9-b', 'c.txt')
  step('git switch feat/7-first', 'feat/7-first', 'd.txt')
  main.say('done').write(paths.main)
  for (const branch of ['fix/9-a', 'feat/9-b']) box.git(repo, 'branch', branch, 'main')

  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })))

  assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json', 'receipts/shop/9.json'])
  const first = box.readReceipt('receipts/shop/7.json')
  const second = box.readReceipt('receipts/shop/9.json')
  assert.deepEqual([first.agents.length, second.agents.length], [1, 1])
  assert.deepEqual(first.agents[0].files_read, { 'a.txt': 1, 'd.txt': 1 })
  assert.deepEqual(second.agents[0].files_read, { 'b.txt': 1, 'c.txt': 1 })
  assert.deepEqual([first.tools, second.tools], [{ Bash: 1, Read: 2 }, { Bash: 2, Read: 2 }])
  assert.equal(first.agents[0].handoff === null && first.uncommitted_files === 0, true, 'the branch the session ended on is the one git is asked about')
})

test('a subagent is split the same way: sent after the session changed branch, its work is on the new task only', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-first')
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  const main = new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-first' })
  main.prompt('fix the total').read(join(repo, 'note.txt')).bash('git checkout -b fix/9-second main', { result: '' })
  main.branch = 'fix/9-second'
  main.agent({ agentId: AGENT, agentType: 'general-purpose', prompt: 'build it' }).write(paths.main)
  // Seen live: the first line of a subagent's transcript can still carry the branch the session was on before.
  const sub = new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-first', agentId: AGENT, agentType: 'general-purpose' })
  sub.prompt('build it')
  sub.branch = 'fix/9-second'
  sub.read(join(repo, 'note.txt')).bash('npm test', { result: 'all passing' }).say('built').write(paths.subagent(AGENT))
  box.git(repo, 'checkout', '-q', '-b', 'fix/9-second', 'main')

  ended(box.hook(subagentStopPayload({ sessionId: SESSION, transcriptPath: paths.main, agentTranscriptPath: paths.subagent(AGENT), cwd: repo, agentId: AGENT, agentType: 'general-purpose' })))
  assert.deepEqual(box.receiptFiles(), ['receipts/shop/9.json'], 'when the subagent stops')
  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })))

  assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json', 'receipts/shop/9.json'])
  assert.deepEqual(rolesIn(box, 'receipts/shop/7.json'), ['main'])
  assert.deepEqual(rolesIn(box, 'receipts/shop/9.json').sort(), ['main', 'subagent'])
  assert.deepEqual(box.readReceipt('receipts/shop/9.json').agents.find((a) => a.role === 'subagent').tools, { Bash: 1, Read: 1 })
})

test('the part of a session done on a detached HEAD is not filed, and the part done on a branch is', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-first')
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  const main = new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-first' })
  main.prompt('look at the old commit').read(join(repo, 'note.txt')).bash('git checkout --detach', { result: '' })
  main.branch = 'HEAD'
  main.read(join(repo, 'note.txt')).read(join(repo, 'note.txt')).say('done').write(paths.main)
  box.git(repo, 'checkout', '-q', '--detach')

  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })))

  assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json'])
  assert.deepEqual(box.readReceipt('receipts/shop/7.json').tools, { Bash: 1, Read: 1 })
  const log = logged(box)
  assert.equal(log.length, 1)
  assert.match(log[0].error, /HEAD is on no branch/)
})

test('a session filed by a HARNESS-TASK line is filed whole, whatever branches it changes to', (t) => {
  const box = sandbox(t)
  const session = twoBranches(box, (main) => {
    main.bash('git checkout -b fix/9-second main', { result: '' })
    main.branch = 'fix/9-second'
  })
  const text = readFileSync(session.paths.main, 'utf8').replace('fix the total', 'HARNESS-TASK shop#21\\nfix the total')
  writeFileSync(session.paths.main, text)

  ended(session.stop())

  assert.deepEqual(box.receiptFiles(), ['receipts/shop/21.json'])
  assert.equal(box.readReceipt('receipts/shop/21.json').counts.tool_calls, 6)
})

test('a subagent that only answered, sent right after the session changed branch, is still filed, under the branch it ended on', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-first')
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  const main = new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-first' })
  main.prompt('ask the reviewer').bash('git checkout -b fix/9-second main', { result: '' })
  main.branch = 'fix/9-second'
  main.agent({ agentId: AGENT, agentType: 'general-purpose', prompt: 'is the plan sound?' }).write(paths.main)
  // Seen live: the first line of a subagent's transcript can still carry the branch the session was on before.
  const sub = new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-first', agentId: AGENT, agentType: 'general-purpose' })
  sub.prompt('is the plan sound?')
  sub.branch = 'fix/9-second'
  sub.say('it is').write(paths.subagent(AGENT))
  box.git(repo, 'checkout', '-q', '-b', 'fix/9-second', 'main')

  ended(box.hook(subagentStopPayload({ sessionId: SESSION, transcriptPath: paths.main, agentTranscriptPath: paths.subagent(AGENT), cwd: repo, agentId: AGENT, agentType: 'general-purpose', lastMessage: 'it is\n\nHARNESS-HANDOFF qa_fixes=na review_findings=0 rule_violations=na' })))

  assert.deepEqual(box.receiptFiles(), ['receipts/shop/9.json'], 'an agent that called no tool is an agent of the task all the same')
  const filed = box.readReceipt('receipts/shop/9.json')
  assert.deepEqual(filed.agents.map((a) => [a.role, a.tools]), [['subagent', {}]])
  assert.equal(filed.counts.review_findings, 0, 'and what it reported is counted')
})

/**
 * Bear's ruling of 2026-11-11 on a tool call the permission prompt refused:
 * it is counted as a tool call and as a correction, but never as a file read,
 * and its path never decides which checkout an agent worked in. A refused
 * call did not run, so the agent neither read that file nor worked there.
 */
test('a file a person refused to let the agent read is not listed among the files read, though the refused call is still counted as a tool call and as a correction', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-receipt-probe' })
    .prompt('look around')
    .read(join(repo, 'note.txt'))
    .rejectedTool('Read', { file_path: join(repo, 'secrets.env') })
    .prompt('not that one; carry on')
    .read(join(repo, 'note.txt'))
    .write(paths.main)

  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })))

  const receipt = box.readReceipt('receipts/shop/7.json')
  const main = receipt.agents.find((a) => a.role === 'main')
  assert.deepEqual(main.files_read, { 'note.txt': 2 }, 'the file the person refused was never read, so it is not among the files read')
  assert.equal(receipt.counts.files_read, 1)
  assert.deepEqual(main.tools, { Read: 3 }, 'the refused call is still a call the agent made')
  assert.equal(receipt.counts.tool_calls, 3)
  assert.deepEqual(main.user_corrections, { interrupts: 1, rejected_tool_calls: 1, total: 1 }, 'and the refusal is still a correction')
  assert.equal(receipt.counts.user_corrections, 1)
  assert.ok(!JSON.stringify(receipt).includes('secrets.env'), 'the refused path is nowhere in the receipt')
})

test('a tool call a person refused never decides which checkout an agent worked in: a file it was not let open there, or a commit it was not let make there, does not file its work in that checkout', (t) => {
  const edit = (worktree) => ({ file_path: join(worktree, 'note.txt'), old_string: 'first', new_string: 'second' })

  // A subagent named for acme/tools, with no host. All it did in the checkout was refused.
  for (const [what, refusedCall] of [
    ['a refused Read', (sub, worktree) => sub.rejectedTool('Read', { file_path: join(worktree, 'note.txt') })],
    ['a refused Edit', (sub, worktree) => sub.rejectedTool('Edit', edit(worktree))],
    ['a refused NotebookEdit', (sub, worktree) => sub.rejectedTool('NotebookEdit', { notebook_path: join(worktree, 'probe.ipynb'), new_source: 'x' })],
    ['a refused Grep', (sub, worktree) => sub.rejectedTool('Grep', { pattern: 'first', path: worktree })],
    ['a refused cd', (sub, worktree) => sub.rejectedTool('Bash', { command: `cd ${worktree} && git status --short`, description: 'look' })],
  ]) {
    const box = sandbox(t)
    const session = orchestrated(box, { brief: 'HARNESS-TASK acme/tools#7\nBuild the fix.', calls: (sub, { worktree }) => refusedCall(sub.bash('echo thinking', { result: 'thinking' }), worktree) })
    ended(session.subagentStop())

    assert.deepEqual(box.receiptFiles(), ['receipts/acme/tools/7.json'], `${what}: no checkout was worked in, so nothing tells the host`)
    const filed = box.readReceipt('receipts/acme/tools/7.json')
    assert.deepEqual([filed.host, filed.branch, filed.accepted_commit], [null, null, null], what)
    assert.match(filed.rollback_basis, /no checkout of the repository named by the HARNESS-TASK line was found/, what)
    assert.deepEqual([filed.counts.tool_calls, filed.counts.user_corrections, filed.counts.files_read], [2, 1, 0], `${what}: the refused call is still a tool call and a correction`)
  }

  // The same call, let through, does say where the agent worked.
  const allowed = sandbox(t)
  const let_ = orchestrated(allowed, { brief: 'HARNESS-TASK acme/tools#7\nBuild the fix.', calls: (sub, { worktree }) => sub.bash('echo thinking', { result: 'thinking' }).read(join(worktree, 'note.txt')) })
  ended(let_.subagentStop())
  assert.deepEqual(allowed.receiptFiles(), ['receipts/github.com/acme/tools/7.json'], 'a Read that ran tells the checkout, and its remote the host')
  assert.equal(allowed.readReceipt('receipts/github.com/acme/tools/7.json').branch, 'wt/7-fix')

  // A subagent with no line: a commit in another repository that the person refused moves it nowhere.
  const stays = sandbox(t)
  const unmoved = orchestrated(stays, { brief: 'Build the fix.', calls: (sub, { worktree }) => sub.rejectedTool('Bash', { command: `git -C ${worktree} commit -q -m "fix: the total"`, description: 'commit' }) })
  ended(unmoved.subagentStop())
  ended(unmoved.stop())
  assert.deepEqual(stays.receiptFiles(), ['receipts/shop/3.json'], 'a commit that was refused landed nowhere')
  assert.deepEqual(rolesIn(stays, 'receipts/shop/3.json').sort(), ['main', 'subagent'])

  // The session's own agent, named for acme/tools from another repository: a refused Read does not find the host for it.
  const own = sandbox(t)
  const shop = own.repo('shop', 'feat/3-orchestrate')
  const worktree = checkoutOf(own, 'tools-checkout', 'https://github.com/acme/tools.git')
  const paths = transcriptPaths(join(own.projects, 'project'), SESSION)
  new Transcript({ sessionId: SESSION, cwd: shop, branch: 'feat/3-orchestrate' })
    .prompt('HARNESS-TASK acme/tools#7\nStart on the fix.')
    .rejectedTool('Read', { file_path: join(worktree, 'note.txt') })
    .prompt('not from here')
    .bash('echo planning', { result: 'planning' })
    .write(paths.main)
  ended(own.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: shop })))
  assert.deepEqual(own.receiptFiles(), ['receipts/acme/tools/7.json'], "the session's own agent worked in no checkout either")
  assert.equal(own.readReceipt('receipts/acme/tools/7.json').host, null)
  assert.deepEqual([...logged(own), ...logged(stays), ...logged(allowed)], [])
})

test('a session whose subagents found two hosts for its task is filed without a host, and the one host the harness home already holds is not guessed for it', (t) => {
  // The check that the session's agents agree on a host comes before the
  // harness home is looked at. Without it, a home that holds the repository
  // under one host only would be taken as the answer although the session's
  // own agents show two.
  const box = sandbox(t)
  const shop = box.repo('shop', 'feat/3-orchestrate')
  ended(shortSession(box, checkoutOf(box, 'tools-other', 'https://github.com/acme/tools.git', 'fix/9-other'), 'fix/9-other', { sessionId: OTHER_SESSION }).stop())
  assert.deepEqual(box.receiptFiles(), ['receipts/github.com/acme/tools/9.json'], 'the harness home holds the repository under one host, for another task')

  const places = [[AGENT, checkoutOf(box, 'tools-checkout', 'https://github.com/acme/tools.git')], [SECOND_AGENT, checkoutOf(box, 'tools-enterprise', 'git@github.ibm.com:acme/tools.git')]]
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  const main = new Transcript({ sessionId: SESSION, cwd: shop, branch: 'feat/3-orchestrate' })
  main.prompt('HARNESS-TASK acme/tools#7\nSend two builders.')
  for (const [agentId, place] of places) {
    main.agent({ agentId, agentType: 'general-purpose', prompt: 'Look at the worktree and report.' })
    new Transcript({ sessionId: SESSION, cwd: shop, branch: 'feat/3-orchestrate', agentId, agentType: 'general-purpose' }).prompt('Look at the worktree and report.').read(join(place, 'note.txt')).say('built').write(paths.subagent(agentId))
  }
  main.write(paths.main)

  // Only the session's stop is seen: its three agents are filed in one hook run, before any of them is on disk.
  for (const stop of ['the first stop', 'the stop after that']) {
    ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: shop })))

    const files = ['receipts/acme/tools/7.json', 'receipts/github.com/acme/tools/7.json', 'receipts/github.com/acme/tools/9.json', 'receipts/github.ibm.com/acme/tools/7.json']
    assert.deepEqual(box.receiptFiles(), files, stop)
    const agentsIn = (file) => box.readReceipt(file).agents.map((a) => a.agent_id)
    assert.deepEqual([agentsIn(files[0]), agentsIn(files[1]), agentsIn(files[3])], [[null], [AGENT], [SECOND_AGENT]], `${stop}: the session's own agent is under no host, and each subagent under its own`)
    assert.equal(box.readReceipt(files[0]).host, null, stop)
  }
  assert.deepEqual(logged(box), [])
})

test('a subagent whose HARNESS-TASK line names a branch no repository can have does not cost its session its receipt: the line is logged and ignored, and the work is filed by its directory', async (t) => {
  // The branch of a line is filed under its name. A name git lets no branch
  // have cannot be the branch of any work: a lone surrogate is not text at
  // all, and filing under it stopped every receipt of the session from being
  // written; an escape character went to the terminal of whoever printed the
  // receipt.
  const { parseTaskLine } = await import('../lib/task.mjs')
  for (const branch of ['x\ud800y', 'x\u001b[2Jy', '..']) {
    const box = sandbox(t)
    const session = orchestrated(box, { brief: `HARNESS-TASK acme/tools@${branch}\nBuild the fix.`, calls: (sub) => sub.bash('echo thinking', { result: 'thinking' }) })

    ended(session.subagentStop())
    ended(session.stop())

    assert.deepEqual(box.receiptFiles(), ['receipts/shop/3.json'], `${JSON.stringify(branch)}: the session still has its receipt, and nothing is filed under such a name`)
    assert.deepEqual(rolesIn(box, 'receipts/shop/3.json').sort(), ['main', 'subagent'], `${JSON.stringify(branch)}: the subagent is filed as if the line were not there`)
    const log = logged(box)
    assert.equal(log.length, 2, 'one line for the stop of the subagent and one for the stop of the session')
    for (const entry of log) assert.match(entry.error, /starts with HARNESS-TASK and is not in the form/, 'the log says the line was ignored, and why')
  }

  const notABranch = ['x\ud800y', 'x\u001b[2Jy', 'x\u007fy', '..', 'a..b', '/abs', 'a//b', 'a/', 'x.lock', 'a/x.lock/b', '.hidden', 'a/.b', 'x.', 'x~1', 'x^', 'x:y', 'x?', 'x*y', 'x[1]', 'x\\y', 'x@{1}', '@', 'HEAD']
  for (const branch of notABranch) {
    const line = `HARNESS-TASK acme/tools@${branch}`
    assert.deepEqual(Object.keys(parseTaskLine(line)), ['malformed'], `${JSON.stringify(branch)} is the name of no branch, so the line is not in the form`)
  }
  for (const branch of ['chore/tidy-docs', 'fix/12-flaky', 'feat/F013-x', 'release/2026-11', 'v1.2', 'a.b/c-d_e', 'me@work', 'größe', '$(x)', 'x{1}']) {
    assert.deepEqual(parseTaskLine(`HARNESS-TASK acme/tools@${branch}`), { repo: 'acme/tools', branch }, `${branch} is a name a branch can have`)
  }
})

test('a test command a person refused to let run is no test run, and running it once it is allowed is no retry: the receipt counts only tests that ran', (t) => {
  // Ruling of 2026-11-11: a refused tool call is a tool call and a correction.
  // It never ran, so it has no result of its own: the error a transcript
  // records for it is the refusal, not a failing test.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  // As Claude Code 2.1.311 writes a call that its settings refuse with nobody to ask (seen live, headless): no interrupt follows.
  const bySettings = { ok: false, result: '', toolUseResult: 'Error: This command requires approval', extra: { toolDenialKind: 'user-rejected', permissionDecision: { decision: 'reject', source: 'config', reasonCode: 'bashMiss:no-rule-match' } } }
  new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-receipt-probe' })
    .prompt('run the tests')
    .rejectedTool('Bash', { command: 'npm test', description: 'run the tests' })
    .prompt('go on, run them')
    .bash('npm test', { result: 'all passing' })
    .bash('node --test 2>&1 | tail -3', bySettings)
    .bash('node --test', bySettings)
    .write(paths.main)

  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })))

  const receipt = box.readReceipt('receipts/shop/7.json')
  const main = receipt.agents.find((a) => a.role === 'main')
  assert.deepEqual(main.test_commands, [{ command: 'npm test', runner: 'npm test', result: 'passed' }], 'the one test run is the one that ran')
  assert.deepEqual([receipt.counts.test_commands, receipt.counts.tests_passed, receipt.counts.tests_failed, receipt.counts.tests_unknown], [1, 1, 0, 0], 'no refused command is a failed test run, or one with an unknown result')
  assert.deepEqual(main.retries, [], 'the command that ran was not tried twice: the first was refused')
  assert.equal(receipt.counts.retries, 0)
  assert.deepEqual(main.tools, { Bash: 4 }, 'all four are calls the agent made')
  // Settled at the default, 2026-11-11: a call refused by settings, not by a person, is not a user correction.
  assert.deepEqual(main.user_corrections, { interrupts: 1, rejected_tool_calls: 1, total: 1 }, 'and only the refusal by the person is a correction: nobody refused the two the settings refused')
  assert.equal(receipt.counts.user_corrections, 1)
  const summary = box.command(repo, ['--offline']).stdout
  assert.match(summary, /^- Tests: 1 run, 1 passed/m, summary)
})

test('a person comparing two runs counts only what a person corrected: a tool call refused by the permission settings, with nobody asked, is not a user correction', (t) => {
  // Settled at the default, 2026-11-11. In a headless run nobody is asked, and
  // every call the settings refuse was counted as if a person had refused it,
  // so two runs of one task differed by how they were permitted, not by how
  // often a person stepped in.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  // As Claude Code 2.1.311 writes a call that its settings refuse with nobody to ask (seen live, headless).
  const bySettings = { ok: false, result: '', toolUseResult: 'Error: This command requires approval', extra: { toolDenialKind: 'user-rejected', permissionDecision: { decision: 'reject', source: 'config', reasonCode: 'bashMiss:no-rule-match' } } }
  // Only what was seen in a real transcript is told apart. A refusal marked like a person's whose
  // source is anything else is counted as a person's: how a hook's refusal is written was not seen.
  const byAnother = { ok: false, result: '', toolUseResult: 'Error: refused', extra: { toolDenialKind: 'user-rejected', permissionDecision: { decision: 'reject', source: 'something-not-seen' } } }
  new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-receipt-probe' })
    .prompt('tidy the notes')
    .bash('rm -rf notes', bySettings)
    .bash('git push --force', bySettings)
    .read(join(repo, 'note.txt'))
    .say('Done.')
    .prompt('and the rest')
    .bash('rm -rf rest', byAnother)
    .say('Done.')
    .write(paths.main)

  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })))

  const receipt = box.readReceipt('receipts/shop/7.json')
  const main = receipt.agents.find((a) => a.role === 'main')
  assert.deepEqual(main.user_corrections, { interrupts: 0, rejected_tool_calls: 1, total: 1 }, 'the two the settings refused are no corrections; the one whose source was never seen is still counted')
  assert.equal(receipt.counts.user_corrections, 1)
  assert.deepEqual(main.tools, { Bash: 3, Read: 1 }, 'the refused calls are still calls the agent made')
  assert.deepEqual(main.retries, [], 'and a refused call is no attempt')
  assert.match(box.command(repo, ['--offline']).stdout, /^- User prompts: 2, user corrections: 1$/m)
})

test('a person reading a receipt can tell how each agent came to be filed in it: by its own HARNESS-TASK line, its commits, its session\'s line or its directory, and under a host taken from the harness home', async (t) => {
  const { renderSummary } = await import('../lib/summary.mjs')
  // Settled at the default, 2026-11-11. QA showed that a subagent whose brief
  // names another repository is added to that repository's receipt with
  // nothing marking it: work an agent only claims by a line could not be told
  // from work seen in a checkout.
  const filedIn = (box, receipt) => Object.fromEntries(box.readReceipt(receipt).agents.map((a) => [a.role, [a.filed_by, a.host_from, a.checkout]]))

  // Its own line, for the subagent; its directory, for the session that sent it.
  let box = sandbox(t)
  let session = orchestrated(box, { brief: 'HARNESS-TASK acme/tools#7\n\nBuild the fix in the worktree.', calls: (sub, { worktree }) => sub.read(join(worktree, 'note.txt')) })
  ended(session.subagentStop())
  assert.deepEqual(filedIn(box, 'receipts/github.com/acme/tools/7.json'), { subagent: ['own_line', null, 'found'] }, "when the subagent stops: its own brief's line")
  ended(session.stop())
  assert.deepEqual(filedIn(box, 'receipts/github.com/acme/tools/7.json'), { subagent: ['own_line', null, 'found'] }, "and when its session stops")
  assert.deepEqual(filedIn(box, 'receipts/shop/3.json'), { main: ['directory', null, null] }, 'the session is filed by the directory it worked in')
  const shown = box.command(session.worktree, ['--offline'])
  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /^- Filed by: own HARNESS-TASK line ×1$/m, 'the receipt view says so')
  assert.equal(shown.stdout.match(/^- Filed by: /gm).length, 1, 'once')
  assert.match(renderSummary(box.readReceipt('receipts/github.com/acme/tools/7.json')), /^- Filed by: own HARNESS-TASK line ×1$/m, 'it is a line of the summary, so it is posted with it')

  // Its own line, naming a repository it worked in no checkout of: the work is claimed, not seen.
  box = sandbox(t)
  session = orchestrated(box, { brief: 'HARNESS-TASK acme/elsewhere#9\n\nBuild the fix.', calls: (sub, { worktree }) => sub.read(join(worktree, 'note.txt')) })
  ended(session.subagentStop())
  ended(session.stop())
  assert.deepEqual(filedIn(box, 'receipts/acme/elsewhere/9.json'), { subagent: ['own_line', null, 'not_found'] }, 'the entry says no checkout of that repository was found for it')
  assert.match(renderSummary(box.readReceipt('receipts/acme/elsewhere/9.json')), /^- Filed by: own HARNESS-TASK line ×1 \(1 claimed, no checkout seen\)$/m, 'and the view says the work is claimed')
  assert.match(box.command(session.shop, ['--offline']).stdout, /^- Filed by: directory ×1$/m)

  // Its commits.
  box = sandbox(t)
  session = orchestrated(box, { brief: 'Build the fix in the tools worktree.', calls: (sub, { worktree }) => sub.bash(`git -C ${worktree} commit -q -m "fix: the total"`, { result: '' }) })
  ended(session.subagentStop())
  ended(session.stop())
  assert.deepEqual(filedIn(box, 'receipts/github.com/acme/tools/7.json'), { subagent: ['commits', null, null] }, 'where its commits landed')
  assert.match(box.command(session.worktree, ['--offline']).stdout, /^- Filed by: commits ×1$/m)

  // Its session's line, for a subagent with none of its own; that line is the session's own.
  box = sandbox(t)
  session = orchestrated(box, { sessionPrompt: 'HARNESS-TASK github.com/acme/tools#7\nBuild the fix from here.', brief: 'Look at the worktree and report.', calls: (sub, { worktree }) => sub.read(join(worktree, 'note.txt')) })
  ended(session.subagentStop())
  ended(session.stop())
  assert.deepEqual(filedIn(box, 'receipts/github.com/acme/tools/7.json'), { main: ['own_line', null, 'not_found'], subagent: ['session_line', null, 'found'] }, 'the session named the repository from elsewhere; its subagent was seen in a checkout of it')
  assert.match(box.command(session.worktree, ['--offline']).stdout, /^- Filed by: own HARNESS-TASK line ×1 \(1 claimed, no checkout seen\), session's HARNESS-TASK line ×1$/m)

  // Its directory, with no line and no commit elsewhere.
  box = sandbox(t)
  session = orchestrated(box, { brief: 'Build the fix.', calls: (sub, { worktree }) => sub.bash(`git -C ${worktree} log --oneline -1`, { result: 'abc1234 chore: first commit' }) })
  ended(session.subagentStop())
  ended(session.stop())
  assert.deepEqual(filedIn(box, 'receipts/shop/3.json'), { main: ['directory', null, null], subagent: ['directory', null, null] })
  assert.match(box.command(session.shop, ['--offline']).stdout, /^- Filed by: directory ×2$/m)

  // A line that names no host, from an agent in no checkout: filed under the one host the harness home holds the repository under.
  box = sandbox(t)
  const shop = box.repo('shop', 'feat/3-orchestrate')
  const worktree = checkoutOf(box, 'tools-dot-com', 'https://github.com/acme/tools.git')
  ended(shortSession(box, worktree, 'wt/7-fix', { sessionId: OTHER_SESSION }).stop())
  ended(outside(box, shop, { line: 'HARNESS-TASK acme/tools#7' }).stop())
  const byWhom = Object.fromEntries(box.readReceipt('receipts/github.com/acme/tools/7.json').agents.map((a) => [a.session_id, [a.filed_by, a.host_from, a.checkout]]))
  assert.deepEqual(byWhom, { [OTHER_SESSION]: ['directory', null, null], [SESSION]: ['own_line', 'harness_home', 'not_found'] }, 'the agent seen in the checkout is told from the one that only named the repository')
  assert.match(box.command(worktree, ['--offline']).stdout, /^- Filed by: own HARNESS-TASK line ×1 \(1 claimed, no checkout seen\), directory ×2; host taken from the harness home ×1$/m)
})

test('a person comparing two runs counts only the tests that ran and the calls a person refused: a command refused by a hook of this plugin, or by a deny rule of the settings, did not run', (t) => {
  // Seen live on Claude Code 2.1.311, headless, 2026-11-11: this plugin's rules
  // hook refused `git add -A`, a project deny rule refused `rm -rf notes`, and
  // both were written with `toolDenialKind: "permission-rule"`, not as a
  // person's refusal. Nobody refused them, and neither ran: read as calls that
  // ran and failed, a refused test command was a failed test run, and the same
  // command sent again, or run once it was allowed, was a retry.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-receipt-probe' })
    .prompt('stage the work and run the tests')
    .deniedBash('git add -A && npm test', { by: 'hook' })
    .deniedBash('git add -A && npm test', { by: 'hook' })
    .deniedBash('npm test', { by: 'rule' })
    .bash('npm test', { result: 'all passing' })
    .say('Done.')
    .write(paths.main)

  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })))

  const receipt = box.readReceipt('receipts/shop/7.json')
  const main = receipt.agents.find((a) => a.role === 'main')
  assert.deepEqual(main.test_commands, [{ command: 'npm test', runner: 'npm test', result: 'passed' }], 'the one test run is the one that ran')
  assert.deepEqual([receipt.counts.test_commands, receipt.counts.tests_passed, receipt.counts.tests_failed, receipt.counts.tests_unknown], [1, 1, 0, 0], 'no refused command is a failed test run, or one with an unknown result')
  assert.deepEqual(main.retries, [], 'a refused command is no attempt: sent again, or run once it is allowed, it is no retry')
  assert.equal(receipt.counts.retries, 0)
  assert.deepEqual(main.tools, { Bash: 4 }, 'all four are calls the agent made')
  assert.deepEqual(main.user_corrections, { interrupts: 0, rejected_tool_calls: 0, total: 0 }, 'and nobody corrected the agent: a hook and a rule refused, not a person')
  assert.equal(receipt.counts.user_corrections, 0)
  const summary = box.command(repo, ['--offline']).stdout
  assert.match(summary, /^- Tests: 1 run, 1 passed, 0 failed \(npm test\)$/m, summary)
  assert.match(summary, /^- Retries: 0$/m, summary)
  assert.match(summary, /^- User prompts: 1, user corrections: 0$/m, summary)
})

test('a person reading a receipt in which two agents were filed by their own HARNESS-TASK lines can tell the one seen in a checkout from the one that only named the repository', (t) => {
  // Both entries are filed the same way, so only `checkout` tells them apart:
  // the session named the repository from another one, its subagent worked in
  // a checkout of it.
  const box = sandbox(t)
  const session = orchestrated(box, {
    sessionPrompt: 'HARNESS-TASK github.com/acme/tools#7\nBuild the fix from here.',
    brief: 'HARNESS-TASK acme/tools#7\n\nBuild the fix in the worktree.',
    calls: (sub, { worktree }) => sub.read(join(worktree, 'note.txt')),
  })
  ended(session.subagentStop())
  ended(session.stop())

  const filed = Object.fromEntries(box.readReceipt('receipts/github.com/acme/tools/7.json').agents.map((a) => [a.role, [a.filed_by, a.host_from, a.checkout]]))
  assert.deepEqual(filed, { main: ['own_line', null, 'not_found'], subagent: ['own_line', null, 'found'] }, 'each entry says whether a checkout was found for it')

  const shown = box.command(session.worktree, ['--offline'])
  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /^- Filed by: own HARNESS-TASK line ×2 \(1 claimed, no checkout seen\)$/m, 'the view counts the claimed one apart from the one that was seen')

  const asJson = box.command(session.worktree, ['--json'])
  assert.equal(asJson.status, 0, asJson.stderr)
  assert.deepEqual(Object.fromEntries(JSON.parse(asJson.stdout).agents.map((a) => [a.role, a.checkout])), { main: 'not_found', subagent: 'found' }, 'and --json says which of the two it is')
})
