/**
 * #7 · [Task] Every finished task leaves a receipt of how it was produced.
 *
 * The command a person runs to read a receipt. It is run here as the child
 * process the slash command starts, in a real repository, against a receipt
 * the real hook wrote. GitHub is a stand-in on PATH that records what it was
 * asked.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { PLUGIN_ROOT, sandbox, stopPayload } from './helpers/sandbox.mjs'
import { ended, SESSION, shortSession } from './helpers/sessions.mjs'
import { MODEL, Transcript, transcriptPaths } from './helpers/transcript.mjs'
import { join } from 'node:path'

const ISSUE = {
  title: '[Task] Every finished task leaves a receipt of how it was produced',
  body: 'Parent: #6\n\n## Use case\n\nAfter a task finishes, a person can open one record that says how the result was produced.\nIt covers the model, the agents and the tools.\n\n## Scope\n\n- A script builds the receipt.\n',
}

/** A repository on `branch` whose short session has stopped, so a receipt exists. */
function withReceipt(t, branch = 'feat/7-receipt-probe') {
  const box = sandbox(t)
  const repo = box.repo('shop', branch)
  box.writeRules('# rules under test\n')
  const session = shortSession(box, repo, branch)
  session.main.bash('npm test', { ok: false, result: '1 failing' }).bash('npm test', { result: 'all passing' })
  ended(session.subagentStop())
  session.finish()
  ended(session.stop())
  return { box, repo }
}

test('a person can print the receipt of the task they are on as a short summary that names the issue by number, title and use case', (t) => {
  const { box, repo } = withReceipt(t)
  box.fakeGh({ issue: ISSUE })

  const shown = box.command(repo)

  assert.equal(shown.status, 0, shown.stderr)
  const out = shown.stdout
  assert.match(out, /#7 · \[Task\] Every finished task leaves a receipt of how it was produced/)
  assert.match(out, /After a task finishes, a person can open one record that says how the result was produced\. It covers the model, the agents and the tools\./)
  assert.doesNotMatch(out, /A script builds the receipt/, 'only the use case is quoted, not the rest of the issue')
  assert.match(out, /shop/)
  assert.match(out, /feat\/7-receipt-probe/)
  assert.ok(out.includes(MODEL), 'names the model')
  assert.match(out, /general-purpose/, 'names the subagent type')
  assert.match(out, /Agent 1, Bash 4/, 'names the tools with their counts')
  assert.match(out, /2 runs, 1 passed, 1 failed \(npm test\)/)
  assert.match(out, /Retries: 1/)
  assert.match(out, /~\/\.claude\/CLAUDE\.md/)
  assert.match(out, /roll back to [0-9a-f]{7} \(merge-base with main\)/)
  assert.ok(out.split('\n').length <= 20, 'short: it fits on one screen')
  assert.ok(!out.includes(box.root), 'no path from this machine appears in a summary that may be posted')

  assert.deepEqual(box.ghCalls().map((c) => c.args.slice(0, 3)), [['issue', 'view', '7']], 'GitHub was asked for the issue and nothing else')
})

test('when GitHub cannot be asked the summary still prints and says the title could not be read', (t) => {
  const { box, repo } = withReceipt(t)
  box.fakeGh({ issue: null })

  const shown = box.command(repo)

  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /Change receipt for #7/)
  assert.match(shown.stdout, /title could not be read/)
  assert.match(shown.stdout, /Agent 1, Bash 4/)
})

test('with --offline the summary prints without asking GitHub anything', (t) => {
  const { box, repo } = withReceipt(t)
  box.fakeGh({ issue: ISSUE })

  const shown = box.command(repo, ['--offline'])

  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /Change receipt for #7/)
  assert.deepEqual(box.ghCalls(), [])
})

test('a person can ask for another task\'s receipt by its issue number while on a different branch', (t) => {
  const { box, repo } = withReceipt(t)
  box.git(repo, 'checkout', '-q', '-b', 'chore/unrelated')

  const byNumber = box.command(repo, ['7', '--offline'])
  assert.equal(byNumber.status, 0, byNumber.stderr)
  assert.match(byNumber.stdout, /Change receipt for #7/)

  const here = box.command(repo, ['--offline'])
  assert.equal(here.status, 1)
  assert.match(here.stderr, /No receipt yet for chore\/unrelated/)
})

test('with --json a person gets the receipt itself, to compare two runs with', (t) => {
  const { box, repo } = withReceipt(t)

  const shown = box.command(repo, ['--json'])

  assert.equal(shown.status, 0, shown.stderr)
  assert.deepEqual(JSON.parse(shown.stdout), box.readReceipt('receipts/shop/7.json'))
})

test('a person is told plainly when the task has no receipt yet, or when they are not in a repository', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-nothing-yet')

  const none = box.command(repo, ['--offline'])
  assert.equal(none.status, 1)
  assert.equal(none.stdout, '')
  assert.match(none.stderr, /No receipt yet for #9 in shop/)

  const outside = box.command(box.folder('not-a-repo'), ['--offline'])
  assert.equal(outside.status, 1)
  assert.match(outside.stderr, /not inside a git repository/i)
})

test('a receipt whose work ran no tests and loaded no rules file says so instead of showing empty counts', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/7-receipt-probe' }).prompt('hello').bash('echo hi', { result: 'hi' }).write(paths.main)
  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: repo })))

  const shown = box.command(repo, ['--offline'])

  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /Tests: none run/)
  assert.match(shown.stdout, /~\/\.claude\/CLAUDE\.md was not found/)
  assert.match(shown.stdout, /no subagents/)
})

test('when git does not answer the command says so in one line instead of printing a stack trace', (t) => {
  const { box, repo } = withReceipt(t)
  box.slowGit(1500)

  const shown = box.command(repo, ['--offline'], { HARNESS_GIT_TIMEOUT_MS: '300' })

  assert.equal(shown.status, 1)
  assert.equal(shown.stdout, '')
  assert.match(shown.stderr, /^git rev-parse did not answer within 300 ms\n$/)
})

const commentsIn = (box) => box.ghCalls().filter((call) => call.args[0] === 'issue' && call.args[1] === 'comment')

test('writing a receipt never asks GitHub anything, and printing one never posts it', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/7-receipt-probe')
  box.fakeGh({ issue: ISSUE })
  const session = shortSession(box, repo, 'feat/7-receipt-probe')

  ended(session.subagentStop())
  session.finish()
  ended(session.stop())
  assert.deepEqual(box.ghCalls(), [], 'the hook does not talk to GitHub')

  assert.equal(box.command(repo).status, 0)
  assert.equal(box.command(repo, ['7']).status, 0)
  assert.deepEqual(commentsIn(box), [], 'nothing is posted unless the person asks')
})

test('a person who asks with --post gets the summary posted as one comment on the task\'s issue', (t) => {
  const { box, repo } = withReceipt(t)
  box.fakeGh({ issue: ISSUE })

  const posted = box.command(repo, ['--post'])

  assert.equal(posted.status, 0, posted.stderr)
  const comments = commentsIn(box)
  assert.equal(comments.length, 1)
  assert.deepEqual(comments[0].args, ['issue', 'comment', '7', '--body-file', '-'])
  assert.match(comments[0].stdin, /^Change receipt for #7 · \[Task\] Every finished task leaves a receipt of how it was produced\n/)
  assert.match(comments[0].stdin, /- Tools: 5 calls \(Agent 1, Bash 4\)/)
  const printed = posted.stdout.slice(0, posted.stdout.indexOf('\nPosted as a comment'))
  assert.equal(comments[0].stdin, `${printed}\n<!-- harness:receipt -->\n`, 'what is posted is exactly what is printed, and the line that marks the comment as the harness\'s')
  assert.match(posted.stdout, /Posted as a comment on #7: https:\/\/github\.com\/example\/shop\/issues\/7#issuecomment-1\n$/)
  assert.equal(comments[0].cwd, repo, 'gh runs in the repository, so it posts to that repository\'s issue')
})

test('--post on a branch that names no issue refuses, and posts nothing', (t) => {
  const { box, repo } = withReceipt(t, 'chore/tidy-docs')
  box.fakeGh({ issue: ISSUE })

  const posted = box.command(repo, ['--post'])

  assert.equal(posted.status, 1)
  assert.match(posted.stderr, /has no issue number, so there is no issue to post it to/)
  assert.deepEqual(box.ghCalls(), [])
})

test('a person can ask for the receipt of a feature by its feature number, and is told a feature has no issue to post to', (t) => {
  // Ruling of 2026-11-11: `feat/F013-openapi-spec` names a Feature, filed as `F013.json`.
  const { box, repo } = withReceipt(t, 'feat/F013-openapi-spec')
  box.git(repo, 'checkout', '-q', 'main')
  box.fakeGh({ issue: ISSUE })

  const byNumber = box.command(repo, ['F013', '--offline'])
  assert.equal(byNumber.status, 0, byNumber.stderr)
  assert.match(byNumber.stdout, /^Change receipt for feature F013\n/)

  const missing = box.command(repo, ['F999', '--offline'])
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /^No receipt yet for feature F999 in shop\. /)

  const posted = box.command(repo, ['F013', '--post'])
  assert.equal(posted.status, 1)
  assert.match(posted.stderr, /the feature number F013, which has no issue number, so there is no issue to post it to/)
  assert.deepEqual(box.ghCalls(), [], 'GitHub is not asked anything about a feature number')
})

test('when GitHub refuses the comment the person is told it was not posted', (t) => {
  const { box, repo } = withReceipt(t)
  box.fakeGh({ issue: ISSUE, failComment: true })

  const posted = box.command(repo, ['--post'])

  assert.equal(posted.status, 1)
  assert.match(posted.stdout, /^Change receipt for #7/, 'the summary is still printed')
  assert.match(posted.stderr, /Not posted: gh could not comment on #7/)
  assert.match(posted.stderr, /HTTP 403/, 'with gh\'s own reason')
})

test('--post cannot be combined with --offline or --json, and nothing is posted when it is', (t) => {
  const { box, repo } = withReceipt(t)
  box.fakeGh({ issue: ISSUE })

  for (const other of ['--offline', '--json']) {
    const refused = box.command(repo, ['--post', other])
    assert.equal(refused.status, 2, other)
    assert.match(refused.stderr, /--post cannot be combined with/)
  }
  assert.deepEqual(box.ghCalls(), [])
})

test('a long use case is quoted up to the end of a sentence, never cut in the middle of a word', (t) => {
  const { box, repo } = withReceipt(t)
  const first = 'After a task finishes, a person can open one record that says how the result was produced: which issue it served, what context and rules were loaded, which model, agents and tools were used, and the test counts.'
  const second = 'Two runs of the same task can then be compared count for count, which is what makes a change to the rules something that can be measured rather than argued about.'
  box.fakeGh({ issue: { title: ISSUE.title, body: `## Use case\n\n${first} ${second}\n\n## Scope\n` } })

  const shown = box.command(repo)

  assert.equal(shown.status, 0, shown.stderr)
  assert.equal(shown.stdout.split('\n')[1], first, 'the whole first sentence, and the second left out because both would not fit')
})

test('with --offline the summary says the title was not looked up, not that it could not be read', (t) => {
  const { box, repo } = withReceipt(t)

  const shown = box.command(repo, ['--offline'])

  assert.equal(shown.stdout.split('\n')[1], "The issue's title was not looked up (--offline).")
})

test('a use case whose first sentence is long is still quoted whole', (t) => {
  const { box, repo } = withReceipt(t)
  const first = 'After a task finishes, a person can open one record that says how the result was produced: which issue it served, what context and rules were loaded, which model, agents and tools were used, the test counts, how many things QA fixed, how many review findings, the retries, the accepted commit and the commit to roll back to.'
  assert.ok(first.length > 300)
  box.fakeGh({ issue: { title: ISSUE.title, body: `## Use case\n\n${first} Two runs can then be compared.\n` } })

  const shown = box.command(repo)

  assert.equal(shown.stdout.split('\n')[1], first)
})

/**
 * What typing `/harness:receipt <typed>` runs. Claude Code puts the plugin's
 * folder and what the person typed into the command's text, and the agent runs
 * the command line it is given (seen live on 2.1.311: the line was run as
 * written). So this is that line, run by a real shell.
 */
function typeReceiptCommand(box, cwd, typed) {
  const { content } = JSON.parse(readFileSync(join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).commands.receipt
  const lines = content.split('\n')
  const start = lines.findIndex((line) => line.startsWith('/bin/sh '))
  const blank = lines.findIndex((line, i) => i > start && line.trim() === '')
  const commandLine = lines.slice(start, blank === -1 ? undefined : blank).join('\n').replaceAll('${CLAUDE_PLUGIN_ROOT}', PLUGIN_ROOT).replaceAll('$ARGUMENTS', typed)
  return spawnSync('/bin/sh', ['-c', commandLine], { cwd, env: box.env, encoding: 'utf8' })
}

test('a person on another branch who types /harness:receipt #7 gets the receipt of issue 7, although # starts a comment in a shell', (t) => {
  const { box, repo } = withReceipt(t)
  box.git(repo, 'checkout', '-q', '-b', 'chore/unrelated')

  const shown = typeReceiptCommand(box, repo, '#7 --offline')

  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /^Change receipt for #7\n/)

  const bare = typeReceiptCommand(box, repo, '--offline')
  assert.equal(bare.status, 1, 'with no task named, the branch the person is on is still what is shown')
  assert.match(bare.stderr, /No receipt yet for chore\/unrelated/)
})

test('a person who asks to post #7 from the branch of another task posts the receipt of issue 7 to issue 7, never the one they are on', (t) => {
  const { box, repo } = withReceipt(t)
  box.fakeGh({ issue: ISSUE })
  // A second task, with a receipt of its own, is what the person is on.
  box.git(repo, 'checkout', '-q', '-b', 'feat/9-another-task')
  const other = '22222222-3333-4444-8555-666666666666'
  const paths = transcriptPaths(join(box.projects, 'project'), other)
  new Transcript({ sessionId: other, cwd: repo, branch: 'feat/9-another-task' }).prompt('the other task').bash('echo other', { result: 'other' }).write(paths.main)
  ended(box.hook(stopPayload({ sessionId: other, transcriptPath: paths.main, cwd: repo })))
  assert.deepEqual(box.receiptFiles(), ['receipts/shop/7.json', 'receipts/shop/9.json'])

  // The first posts the comment and the second replaces it: either way one write, to issue 7.
  const writesIn = () => box.ghCalls().filter((call) => call.args[0] === 'api' || (call.args[0] === 'issue' && call.args[1] === 'comment'))
  for (const typed of ['--post #7', '#7 --post']) {
    const before = writesIn().length
    const posted = typeReceiptCommand(box, repo, typed)

    assert.equal(posted.status, 0, `${typed}: ${posted.stderr}`)
    const writes = writesIn().slice(before)
    assert.equal(writes.length, 1, `${typed}: one comment is posted or replaced`)
    const [where, body] = writes[0].args[0] === 'api' ? [writes[0].args[3], JSON.parse(writes[0].stdin).body] : [writes[0].args[2], writes[0].stdin]
    assert.ok(['7', 'repos/{owner}/{repo}/issues/comments/1'].includes(where), `${typed}: it goes to issue 7, or to the comment already posted there`)
    assert.match(body, /^Change receipt for #7 · /, `${typed}: and it is the receipt of issue 7`)
  }
  assert.equal(box.ghComments().length, 1, 'issue 7 holds one receipt comment')
  assert.match(box.ghComments()[0].url, /\/issues\/7#issuecomment-1$/)
})

test('what a person types after /harness:receipt is read as text and never run by the shell', (t) => {
  const { box, repo } = withReceipt(t)

  const substituted = typeReceiptCommand(box, repo, 'chore/$(touch${IFS}RAN-ONE) --offline')
  assert.equal(substituted.status, 1)
  assert.ok(substituted.stderr.includes('No receipt yet for chore/$(touch${IFS}RAN-ONE)'), `the name is looked up as typed: ${substituted.stderr}`)

  const chained = typeReceiptCommand(box, repo, '7 --offline; touch RAN-TWO')
  assert.equal(chained.status, 2, 'more words than the command takes is a usage error, not a second command')

  const quoted = typeReceiptCommand(box, repo, "it's `touch RAN-THREE` --offline")
  assert.equal(quoted.status, 2)

  for (const file of ['RAN-ONE', 'RAN-TWO', 'RAN-THREE']) assert.equal(existsSync(join(repo, file)), false, `${file} was not created`)
})

/**
 * Bear's ruling of 2026-11-11 on posting: a second --post replaces the
 * harness's earlier receipt comment on that issue instead of adding one, and
 * only ever touches a comment the harness wrote itself, recognised by a marker.
 */
const MARKER = '<!-- harness:receipt -->'
const editsIn = (box) => box.ghCalls().filter((call) => call.args[0] === 'api')

test('a person who posts a receipt a second time finds one comment on the issue, holding the later receipt', (t) => {
  const { box, repo } = withReceipt(t)
  box.fakeGh({ issue: ISSUE })

  const first = box.command(repo, ['--post'])
  assert.equal(first.status, 0, first.stderr)
  assert.equal(box.ghComments().length, 1)
  const summary = first.stdout.slice(0, first.stdout.indexOf('\nPosted as a comment'))
  assert.equal(box.ghComments()[0].body, `${summary}\n${MARKER}\n`, 'what is posted is what is printed, and a last line that marks it as the harness\'s')
  assert.ok(!first.stdout.includes(MARKER), 'the marker is not printed to the person')

  // More work on the task, then the receipt is posted again.
  const later = '33333333-4444-4555-8666-777777777777'
  const paths = transcriptPaths(join(box.projects, 'project'), later)
  new Transcript({ sessionId: later, cwd: repo, branch: 'feat/7-receipt-probe' }).prompt('one more thing').bash('npm run lint', { result: 'clean' }).write(paths.main)
  ended(box.hook(stopPayload({ sessionId: later, transcriptPath: paths.main, cwd: repo })))
  const second = box.command(repo, ['--post'])

  assert.equal(second.status, 0, second.stderr)
  assert.equal(box.ghComments().length, 1, 'still one comment')
  assert.match(box.ghComments()[0].body, /- Sessions: 2, /, 'and it is the later receipt')
  assert.ok(box.ghComments()[0].body.endsWith(`\n${MARKER}\n`))
  assert.equal(commentsIn(box).length, 1, 'no second comment was added')
  assert.deepEqual(editsIn(box).map((call) => call.args), [['api', '--method', 'PATCH', 'repos/{owner}/{repo}/issues/comments/1', '--input', '-']])
  assert.equal(editsIn(box)[0].cwd, repo, 'gh runs in the repository, so it edits that repository\'s comment')
  assert.match(second.stdout, /\nReplaced the receipt comment on #7: https:\/\/github\.com\/example\/shop\/issues\/7#issuecomment-1\n$/)
})

test('posting a receipt never touches a comment the harness did not write: one by a person, one by somebody else, one that only quotes the marker', (t) => {
  const { box, repo } = withReceipt(t)
  const others = [
    { id: 'IC_1', url: 'https://github.com/example/shop/issues/7#issuecomment-1', body: 'My own notes on this issue.', viewerDidAuthor: true, author: { login: 'the-viewer' } },
    { id: 'IC_2', url: 'https://github.com/example/shop/issues/7#issuecomment-2', body: `Somebody else's receipt\n${MARKER}\n`, viewerDidAuthor: false, author: { login: 'somebody-else' } },
    { id: 'IC_3', url: 'https://github.com/example/shop/issues/7#issuecomment-3', body: `> Change receipt for #7\n> ${MARKER}\n\nI read the receipt above and it looks right.`, viewerDidAuthor: true, author: { login: 'the-viewer' } },
    { id: 'IC_4', url: 'https://github.com/example/shop/issues/7#issuecomment-4', body: `The marker is ${MARKER} and it goes last.`, viewerDidAuthor: true, author: { login: 'the-viewer' } },
  ]
  box.fakeGh({ issue: ISSUE, comments: others })

  const posted = box.command(repo, ['--post'])

  assert.equal(posted.status, 0, posted.stderr)
  assert.deepEqual(box.ghComments().slice(0, 4), others, 'the four comments are as they were')
  assert.equal(box.ghComments().length, 5, 'and the receipt is a comment of its own')
  assert.deepEqual(editsIn(box), [])
  assert.match(posted.stdout, /\nPosted as a comment on #7: /)
})

test('of several receipt comments the harness left on an issue, the latest is the one replaced', (t) => {
  const { box, repo } = withReceipt(t)
  const mine = (number) => ({ id: `IC_${number}`, url: `https://github.com/example/shop/issues/7#issuecomment-${number}`, body: `Change receipt for #7, as posted earlier (${number})\n${MARKER}\n`, viewerDidAuthor: true, author: { login: 'the-viewer' } })
  box.fakeGh({ issue: ISSUE, comments: [mine(11), mine(12)] })

  assert.equal(box.command(repo, ['--post']).status, 0)

  assert.equal(box.ghComments().length, 2)
  assert.deepEqual(box.ghComments()[0], mine(11), 'the older one is left as it was')
  assert.match(box.ghComments()[1].body, /^Change receipt for #7 · \[Task\] Every finished task/)
  assert.deepEqual(editsIn(box).map((call) => call.args[3]), ['repos/{owner}/{repo}/issues/comments/12'])
})

test('when the comments on the issue cannot be read, or the earlier comment cannot be replaced, nothing is posted and the person is told', (t) => {
  const unread = withReceipt(t)
  unread.box.fakeGh({ issue: ISSUE, failComments: true })
  const first = unread.box.command(unread.repo, ['--post'])
  assert.equal(first.status, 1)
  assert.match(first.stdout, /^Change receipt for #7/, 'the summary is still printed')
  assert.match(first.stderr, /Not posted: .*comments on #7 could not be read/)
  assert.deepEqual([commentsIn(unread.box), editsIn(unread.box), unread.box.ghComments()], [[], [], []], 'a comment is not added blind, or a second receipt comment could pile up')

  const unedited = withReceipt(t)
  const earlier = { id: 'IC_1', url: 'https://github.com/example/shop/issues/7#issuecomment-1', body: `an earlier receipt\n${MARKER}\n`, viewerDidAuthor: true, author: { login: 'the-viewer' } }
  unedited.box.fakeGh({ issue: ISSUE, comments: [earlier], failEdit: true })
  const second = unedited.box.command(unedited.repo, ['--post'])
  assert.equal(second.status, 1)
  assert.match(second.stderr, /Not posted: gh could not replace the receipt comment on #7/)
  assert.match(second.stderr, /HTTP 404/, "with gh's own reason")
  assert.deepEqual(unedited.box.ghComments(), [earlier], 'and no second comment is added in its place')
})

test('the README tells a person where a receipt is kept, the line that names a task, the mark on a posted receipt and how to compare two runs', () => {
  const readme = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8')
  const start = readme.indexOf('## The harness plugin')
  const section = readme.slice(start, readme.indexOf('\n## ', start + 1))
  for (const needle of [
    // Rulings of 2026-11-11: the host is part of the key, a line may name it,
    // `wt/` is a work prefix, a feature number is filed as a feature, and a
    // subagent's commits come before the line it inherits from its session.
    '~/.claude/harness/receipts/<host>/<owner>/<repo>/<task>.json',
    'HARNESS-TASK <owner>/<repo>#<issue>',
    'HARNESS-TASK <owner>/<repo>@<branch>',
    'HARNESS-TASK <repo>#<issue>',
    'HARNESS-TASK <host>/<owner>/<repo>#<issue>',
    'host not known',
    // Ruling of 2026-11-11: one task must not end up in two files.
    'exactly one host folder',
    'One task is one file',
    "carried into the host's file",
    '`wt/`',
    '`F013.json`',
    'command position',
    '<!-- harness:receipt -->',
    '/harness:receipt --compare',
    'tests_unknown',
    'release/2026-11',
    'detached HEAD',
  ]) {
    assert.ok(section.includes(needle), `the section mentions ${needle}`)
  }
  assert.ok(!section.includes('detached-<'), 'and no longer says a detached HEAD is filed under its commit')
  assert.ok(!section.includes('asking twice posts twice'), 'or that posting twice leaves two comments')
  assert.ok(!section.includes('wt/7-receipt'), 'or that a wt/ branch is filed under its name')
  assert.ok(!section.includes('filed without a host even when its subagents'), 'or that a session and the subagent it sent into a checkout are filed apart')
  const order = ['The `HARNESS-TASK` line that opens its own prompt or brief', 'its last `git commit` landed in', 'the line that opens the\n   session\'s first prompt', 'The directory it worked in'].map((step) => section.indexOf(step))
  assert.ok(order.every((at) => at !== -1) && order.every((at, i) => i === 0 || at > order[i - 1]), `the order that names a subagent's task is the ruled one: ${order}`)
})

test('the README tells a person that a tool call they refused is still a tool call and a correction, but is no file read and no sign of where the agent worked', () => {
  // Ruling of 2026-11-11 on a tool call the permission prompt refused.
  const readme = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8')
  const start = readme.indexOf('## The harness plugin')
  const section = readme.slice(start, readme.indexOf('\n## ', start + 1)).replace(/\s+/g, ' ')
  for (const needle of [
    'including the ones that failed or were refused',
    'A Read the person refused at the permission prompt never ran, so its file is not among the files read',
    'A tool call the person refused at the permission prompt is no sign of where an agent worked',
    'refused a tool call',
  ]) {
    assert.ok(section.includes(needle), `the section says: ${needle}`)
  }
})

test('a person who asks for a task\'s receipt from its checkout is told where work on it was filed without a host, instead of only that there is no receipt', (t) => {
  // A session started outside the repository, whose HARNESS-TASK line names
  // no host, is filed by owner and name alone. Nothing says which host that
  // is, so it is not shown as the checkout's receipt. It is there all the
  // same, and "no receipt yet" alone sends a person away from work that was
  // recorded.
  const box = sandbox(t)
  const checkout = box.repo('tools-checkout', 'wt/7-fix')
  box.git(checkout, 'remote', 'add', 'origin', 'https://github.com/acme/tools.git')
  const shop = box.repo('shop', 'feat/3-orchestrate')
  const paths = transcriptPaths(join(box.projects, 'project'), SESSION)
  new Transcript({ sessionId: SESSION, cwd: shop, branch: 'feat/3-orchestrate' }).prompt('HARNESS-TASK Acme/Tools#7\nPlan the fix.').bash('echo planning', { result: 'planning' }).write(paths.main)
  ended(box.hook(stopPayload({ sessionId: SESSION, transcriptPath: paths.main, cwd: shop })))
  // Settled at the default, 2026-11-11: owner and name are filed in lower case, however the line spells them.
  assert.deepEqual(box.receiptFiles(), ['receipts/acme/tools/7.json'])
  const filed = join(box.harnessHome, 'receipts', 'acme', 'tools', '7.json')
  const before = readFileSync(filed, 'utf8')

  for (const args of [['7', '--offline'], ['--offline'], ['7', '--json'], ['7', '--post']]) {
    const asked = box.command(checkout, args)
    assert.equal(asked.status, 1, args.join(' '))
    assert.equal(asked.stdout, '', `${args.join(' ')}: it is not printed as this repository's receipt`)
    assert.match(asked.stderr, /^No receipt yet for #7 in github\.com\/acme\/tools\. /, args.join(' '))
    assert.ok(asked.stderr.includes(join(box.harnessHome, 'receipts', 'github.com', 'acme', 'tools', '7.json')), 'it still says where it looked')
    assert.ok(asked.stderr.includes(`filed without a host at ${filed}`), `${args.join(' ')}: and where the work filed without a host is: ${asked.stderr}`)
    assert.ok(asked.stderr.includes('HARNESS-TASK github.com/acme/tools#7'), `${args.join(' ')}: and the line that files such work here: ${asked.stderr}`)
  }
  assert.deepEqual(box.ghCalls(), [], 'nothing was posted, and GitHub was not asked')
  assert.equal(readFileSync(filed, 'utf8'), before, 'the file is read by nobody and left as it is')

  // Another task, and a repository nothing is filed for without a host: nothing more is said.
  assert.doesNotMatch(box.command(checkout, ['9', '--offline']).stderr, /without a host/)
  const other = box.repo('other-checkout', 'wt/7-fix')
  box.git(other, 'remote', 'add', 'origin', 'https://github.com/globex/tools.git')
  assert.doesNotMatch(box.command(other, ['7', '--offline']).stderr, /without a host/)

  // Comparing two harness homes says the same of the home that has only that.
  const empty = join(box.home, 'harness-empty')
  const compared = box.command(checkout, ['7', '--compare', box.harnessHome, empty, '--offline'])
  assert.equal(compared.status, 1)
  assert.ok(compared.stderr.startsWith(`No receipt for #7 in github.com/acme/tools under ${box.harnessHome}`), compared.stderr)
  assert.ok(compared.stderr.includes(`filed without a host at ${filed}`), compared.stderr)
})

test('the README tells a person which branch a task line may name, what "no receipt" says of work filed without a host, that a file holding no receipt is called damaged, what a lock that cannot be removed says, and what a refused test command counts as', () => {
  const readme = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8')
  const start = readme.indexOf('## The harness plugin')
  const section = readme.slice(start, readme.indexOf('\n## ', start + 1)).replace(/\s+/g, ' ')
  for (const needle of [
    // A HARNESS-TASK line.
    'The branch of a line is a name git lets a branch have',
    // Work filed without a host, asked for from the checkout.
    '`/harness:receipt` in a checkout does not show it as that repository\'s receipt, and says where it is',
    // A file that is there and is not a receipt.
    'A file that is there and holds no receipt, `null` for one, is called damaged, by its path',
    // A lock that is over and cannot be removed.
    'A lock that is over and cannot be removed is not waited for either',
    // A refused command is no test run and no attempt, and who refuses in a headless session.
    'A test command the person refused at the permission prompt never ran, so it is no test run of any result',
    'A refused call is no attempt, so the same call made once it is allowed is no retry',
    'In a headless session nobody is asked',
  ]) {
    assert.ok(section.includes(needle), `the section says: ${needle}`)
  }
})
