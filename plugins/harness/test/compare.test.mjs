/**
 * Comparing two receipts count for count.
 *
 * Bear's ruling of 2026-11-11: `/harness:receipt --compare` prints two
 * receipts count for count, for the same task run twice under two harness
 * homes, and shows the differences plainly. That is what the baseline
 * comparison of a rule change needs: one run under the rules before the
 * change, one under the rules after it.
 *
 * Every test runs the real command against receipts the real hook wrote from
 * transcripts, in a real repository. Nothing is mocked.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox, stopPayload } from './helpers/sandbox.mjs'
import { ended, SESSION } from './helpers/sessions.mjs'
import { Transcript, transcriptPaths } from './helpers/transcript.mjs'

const OTHER_SESSION = '22222222-3333-4444-8555-666666666666'
const THIRD_SESSION = '33333333-4444-4555-8666-777777777777'
const ISSUE = { title: '[Task] Every finished task leaves a receipt of how it was produced', body: '## Use case\n\nAfter a task finishes, a person can compare two runs of the same task count for count.\n' }

/**
 * The same task run twice in one repository, each run recorded under a
 * harness home of its own and under its own version of the rules. The second
 * run reads one more file, has a test run fail and runs it again, and its
 * agent reports two QA fixes.
 */
function twoRuns(t, branch = 'feat/7-receipt-probe') {
  const box = sandbox(t)
  const repo = box.repo('shop', branch)
  const homes = { before: join(box.home, 'harness-before'), after: join(box.home, 'harness-after') }
  const run = (home, sessionId, rules, lastMessage, work) => {
    box.writeRules(rules)
    const paths = transcriptPaths(join(box.projects, 'project'), sessionId)
    work(new Transcript({ sessionId, cwd: repo, branch }).prompt('build the feature')).write(paths.main)
    ended(box.hook(stopPayload({ sessionId, transcriptPath: paths.main, cwd: repo, lastMessage }), { HARNESS_HOME: home }))
  }
  run(homes.before, SESSION, '# the rules before the change\n', 'finished', (s) => s.read(join(repo, 'note.txt')).bash('npm test', { result: 'all passing' }))
  run(homes.after, OTHER_SESSION, '# the rules after the change\n', 'finished\n\nHARNESS-HANDOFF qa_fixes=2 review_findings=0 rule_violations=na', (s) =>
    s.read(join(repo, 'note.txt')).read(join(repo, 'work.txt')).bash('npm test', { ok: false, result: '1 failing' }).bash('npm test', { result: 'all passing' }),
  )
  return { box, repo, homes }
}

/** The row of the comparison for one count, as its four cells. */
const row = (text, name) => {
  const line = text.split('\n').find((l) => l.split(/\s{2,}/)[0] === name)
  return line ? line.split(/\s{2,}/).slice(1) : null
}

test('a person can compare the same task run twice under two harness homes, count for count', (t) => {
  const { box, repo, homes } = twoRuns(t)

  const compared = box.command(repo, ['--compare', homes.before, homes.after, '--offline'])

  assert.equal(compared.status, 0, compared.stderr)
  const text = compared.stdout
  assert.match(text, /^Comparing two runs of #7\n/)
  assert.ok(text.includes(`A: ${homes.before}\n`) && text.includes(`B: ${homes.after}\n`), 'each run is named by its harness home')
  assert.match(text, /\nRules: different in A and B\n/, 'the two runs were made under two versions of the rules')
  assert.match(text, /\nAccepted commit: the same in A and B\n/)

  assert.deepEqual(row(text, 'sessions'), ['1', '1', 'same'])
  assert.deepEqual(row(text, 'tool_calls'), ['2', '4', '+2'])
  assert.deepEqual(row(text, 'files_read'), ['1', '2', '+1'])
  assert.deepEqual(row(text, 'test_commands'), ['1', '2', '+1'])
  assert.deepEqual(row(text, 'tests_passed'), ['1', '1', 'same'])
  assert.deepEqual(row(text, 'tests_failed'), ['0', '1', '+1'])
  assert.deepEqual(row(text, 'retries'), ['0', '1', '+1'])
  assert.deepEqual(row(text, 'user_prompts'), ['1', '1', 'same'])
  assert.deepEqual(row(text, 'qa_fixes'), ['-', '2', 'not reported in A'])
  assert.deepEqual(row(text, 'review_findings'), ['-', '0', 'not reported in A'])
  assert.deepEqual(row(text, 'rule_violations'), ['-', '-', 'not reported in either'])
  assert.deepEqual(row(text, 'Bash'), ['1', '2', '+1'], 'and the tools by name')
  assert.deepEqual(row(text, 'Read'), ['1', '2', '+1'])
  assert.match(text, /\n7 of 16 counts differ\.\n$/)

  // Every count of a receipt has a row, in the receipt's own order.
  const counts = Object.keys(JSON.parse(readFileSync(join(homes.before, 'receipts/shop/7.json'), 'utf8')).counts)
  assert.equal(counts.length, 16)
  const rows = text.split('\n').map((l) => l.split(/\s{2,}/)[0])
  assert.deepEqual(rows.filter((name) => counts.includes(name)), counts)

  // The other way round, the same differences with the other sign.
  const reversed = box.command(repo, ['--compare', homes.after, homes.before, '--offline']).stdout
  assert.deepEqual(row(reversed, 'tool_calls'), ['4', '2', '-2'])
  assert.deepEqual(row(reversed, 'qa_fixes'), ['2', '-', 'not reported in B'])

  assert.deepEqual(box.ghCalls(), [], 'comparing asks GitHub nothing with --offline, and never posts')
})

test('two runs that came out the same say so in one line', (t) => {
  const { box, repo, homes } = twoRuns(t)

  const compared = box.command(repo, ['--compare', homes.before, homes.before.replace('harness-before', './harness-before'), '--offline'])

  assert.equal(compared.status, 2, 'the same harness home twice is a mistake, not a comparison')
  assert.match(compared.stderr, /the same/)

  const copy = join(box.home, 'kept-copy.json')
  copyFileSync(join(homes.before, 'receipts/shop/7.json'), copy)
  const same = box.command(repo, ['--compare', homes.before, copy, '--offline'])
  assert.equal(same.status, 0, same.stderr)
  assert.match(same.stdout, /\nRules: the same in A and B\n/)
  assert.match(same.stdout, /\n0 of 16 counts differ: the two runs came out the same count for count\.\n$/)
})

test('a person can compare a named task from another branch, with its title, and two receipt files from anywhere', (t) => {
  const { box, repo, homes } = twoRuns(t)
  box.fakeGh({ issue: ISSUE })
  box.git(repo, 'checkout', '-q', '-b', 'chore/unrelated')

  const named = box.command(repo, ['#7', '--compare', homes.before, homes.after])
  assert.equal(named.status, 0, named.stderr)
  assert.match(named.stdout, /^Comparing two runs of #7 · \[Task\] Every finished task leaves a receipt of how it was produced\nAfter a task finishes, a person can compare two runs of the same task count for count\.\n/)
  assert.deepEqual(row(named.stdout, 'tool_calls'), ['2', '4', '+2'])
  assert.deepEqual(box.ghCalls().map((c) => c.args.slice(0, 3)), [['issue', 'view', '7']], 'GitHub was asked for the title and nothing was posted')

  const unnamed = box.command(repo, ['--compare', homes.before, homes.after, '--offline'])
  assert.equal(unnamed.status, 1, 'the branch the person is on has no receipt in either home')
  assert.match(unnamed.stderr, /^No receipt for the branch chore\/unrelated in shop under /)

  // Two receipt files, from a folder that is no repository.
  const files = [join(homes.before, 'receipts/shop/7.json'), join(homes.after, 'receipts/shop/7.json')]
  const anywhere = box.command(box.folder('not-a-repository'), ['--compare', ...files, '--offline'])
  assert.equal(anywhere.status, 0, anywhere.stderr)
  assert.deepEqual(row(anywhere.stdout, 'tool_calls'), ['2', '4', '+2'])
})

test('a person who types /harness:receipt --compare with two homes under ~ gets the comparison', (t) => {
  const { box, repo } = twoRuns(t)
  const { content } = JSON.parse(readFileSync(join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).commands.receipt
  const lines = content.split('\n')
  const start = lines.findIndex((line) => line.startsWith('/bin/sh '))
  const blank = lines.findIndex((line, i) => i > start && line.trim() === '')
  const commandLine = lines.slice(start, blank === -1 ? undefined : blank).join('\n').replaceAll('${CLAUDE_PLUGIN_ROOT}', PLUGIN_ROOT).replaceAll('$ARGUMENTS', '--compare ~/harness-before ~/harness-after --offline')

  const typed = spawnSync('/bin/sh', ['-c', commandLine], { cwd: repo, env: box.env, encoding: 'utf8' })

  assert.equal(typed.status, 0, typed.stderr)
  assert.deepEqual(row(typed.stdout, 'tool_calls'), ['2', '4', '+2'])
})

test('a comparison that cannot be made says why: a home with no receipt for the task, a missing argument, or an option that does not go with it', (t) => {
  const { box, repo, homes } = twoRuns(t)
  const empty = join(box.home, 'harness-empty')

  const missing = box.command(repo, ['--compare', homes.before, empty, '--offline'])
  assert.equal(missing.status, 1)
  assert.ok(missing.stderr.startsWith(`No receipt for #7 in shop under ${empty}`), missing.stderr)
  assert.ok(missing.stderr.includes(join(empty, 'receipts/shop/7.json')), 'it says where it looked')
  assert.equal(missing.stdout, '', 'and prints no half comparison')

  for (const args of [['--compare'], ['--compare', homes.before], ['--compare', homes.before, '--offline'], ['--compare', homes.before, homes.after, '--post'], ['--compare', homes.before, homes.after, '--json']]) {
    const refused = box.command(repo, args)
    assert.equal(refused.status, 2, args.join(' '))
    assert.match(refused.stderr, /--compare/, args.join(' '))
    assert.match(refused.stderr, /usage:/, args.join(' '))
  }

  const other = twoRuns(t, 'feat/9-another-task')
  const mixed = box.command(repo, ['--compare', join(homes.before, 'receipts/shop/7.json'), join(other.homes.after, 'receipts/shop/9.json'), '--offline'])
  assert.equal(mixed.status, 0, mixed.stderr)
  assert.match(mixed.stdout, /\nA is the receipt of #7 in shop and B is the receipt of #9 in shop: these are not two runs of one task\.\n/)
})

test('two runs of a feature are compared under its feature number', (t) => {
  // Ruling of 2026-11-11: `feat/F013-openapi-spec` names a Feature, filed as `F013.json`.
  const { box, repo, homes } = twoRuns(t, 'feat/F013-openapi-spec')

  const compared = box.command(repo, ['--compare', homes.before, homes.after, '--offline'])
  assert.equal(compared.status, 0, compared.stderr)
  assert.match(compared.stdout, /^Comparing two runs of feature F013\n/)
  assert.deepEqual(row(compared.stdout, 'tool_calls'), ['2', '4', '+2'])

  const missing = box.command(repo, ['F999', '--compare', homes.before, homes.after, '--offline'])
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /^No receipt for feature F999 in shop under /)

  const other = twoRuns(t, 'feat/7-receipt-probe')
  const mixed = box.command(repo, ['--compare', join(homes.before, 'receipts/shop/F013.json'), join(other.homes.after, 'receipts/shop/7.json'), '--offline'])
  assert.equal(mixed.status, 0, mixed.stderr)
  assert.match(mixed.stdout, /\nA is the receipt of feature F013 in shop and B is the receipt of #7 in shop: these are not two runs of one task\.\n/)
})

test('the same owner and name on two GitHub hosts are not compared as one task, and a receipt that does not say its host is not told apart by it', (t) => {
  // Ruling of 2026-11-11: the host is part of the key.
  const box = sandbox(t)
  const branch = 'feat/7-receipt-probe'
  const homes = { dotCom: join(box.home, 'harness-dot-com'), enterprise: join(box.home, 'harness-enterprise'), noHost: join(box.home, 'harness-no-host') }
  const stop = (home, sessionId, repo, onBranch, prompt) => {
    const paths = transcriptPaths(join(box.projects, 'project'), sessionId)
    new Transcript({ sessionId, cwd: repo, branch: onBranch }).prompt(prompt).bash('npm test', { result: 'all passing' }).write(paths.main)
    ended(box.hook(stopPayload({ sessionId, transcriptPath: paths.main, cwd: repo, lastMessage: 'finished' }), { HARNESS_HOME: home }))
  }
  const dotCom = box.repo('checkout-one', branch)
  const enterprise = box.repo('checkout-two', branch)
  const elsewhere = box.repo('elsewhere', 'main')
  box.git(dotCom, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git')
  box.git(enterprise, 'remote', 'add', 'origin', 'git@github.ibm.com:acme/shop.git')
  stop(homes.dotCom, SESSION, dotCom, branch, 'build the feature')
  stop(homes.enterprise, OTHER_SESSION, enterprise, branch, 'build the feature')
  // A session elsewhere, sent to the task by a line that names no host: nothing tells the host.
  stop(homes.noHost, THIRD_SESSION, elsewhere, 'main', 'HARNESS-TASK acme/shop#7\nbuild the feature')

  const files = {
    dotCom: join(homes.dotCom, 'receipts/github.com/acme/shop/7.json'),
    enterprise: join(homes.enterprise, 'receipts/github.ibm.com/acme/shop/7.json'),
    noHost: join(homes.noHost, 'receipts/acme/shop/7.json'),
  }

  const twoHosts = box.command(dotCom, ['--compare', files.dotCom, files.enterprise, '--offline'])
  assert.equal(twoHosts.status, 0, twoHosts.stderr)
  assert.match(twoHosts.stdout, /\nA is the receipt of #7 in github\.com\/acme\/shop and B is the receipt of #7 in github\.ibm\.com\/acme\/shop: these are not two runs of one task\.\n/)
  assert.match(twoHosts.stdout, /\n {3}github\.com\/acme\/shop, branch feat\/7-receipt-probe, /, 'each side is shown with its host')
  assert.match(twoHosts.stdout, /\n {3}github\.ibm\.com\/acme\/shop, branch feat\/7-receipt-probe, /)

  const oneUnknown = box.command(dotCom, ['--compare', files.dotCom, files.noHost, '--offline'])
  assert.equal(oneUnknown.status, 0, oneUnknown.stderr)
  assert.ok(!/not two runs of one task/.test(oneUnknown.stdout), 'nothing says the two are on different hosts, so they are not called two tasks')
  assert.match(oneUnknown.stdout, /\n {3}acme\/shop, host not known, /, 'and the receipt that does not say its host is shown as such')

  // Under a harness home, the task is looked for under the host of the repository the command is run in.
  const underHomes = box.command(dotCom, ['--compare', homes.dotCom, homes.enterprise, '--offline'])
  assert.equal(underHomes.status, 1)
  assert.match(underHomes.stderr, /^No receipt for #7 in github\.com\/acme\/shop under /)
  assert.ok(underHomes.stderr.includes(join(homes.enterprise, 'receipts', 'github.com', 'acme', 'shop', '7.json')), 'and the person is told where it was looked for')
})

test('a receipt file that holds no receipt at all is said to be damaged, by name, when it is compared or shown, instead of a program error', (t) => {
  // A file cut short, or emptied by a tool that writes `null` for nothing,
  // parses as JSON and is not a receipt. Two files name their receipts by
  // themselves, so there is no task and no repository to speak of: the reason
  // has to come from the file alone.
  const { box, repo, homes } = twoRuns(t)
  const good = join(homes.before, 'receipts/shop/7.json')
  // A folder that is in no repository: two files need none.
  const outside = join(box.home, 'not-a-repository')
  mkdirSync(outside)

  for (const text of ['null', 'false', '0', '""', '[]', '{}']) {
    const bad = join(box.home, 'not-a-receipt.json')
    writeFileSync(bad, `${text}\n`)
    for (const [where, args] of [['second', ['--compare', good, bad, '--offline']], ['first', ['--compare', bad, good, '--offline']]]) {
      const run = box.command(outside, args)
      assert.equal(run.status, 1, `${text} as the ${where} file: ${run.stderr}`)
      assert.equal(run.stdout, '', `${text} as the ${where} file: no half comparison is printed`)
      assert.ok(run.stderr.startsWith(`The receipt at ${bad} is damaged`), `${text} as the ${where} file: the reason names the file: ${run.stderr}`)
      assert.doesNotMatch(run.stderr, /TypeError|\n\s+at |file:\/\//, `${text} as the ${where} file: a sentence, not the program's own error`)
    }
  }

  // The same file where a task's receipt is kept: it is there, so "no receipt yet" would send a person looking for nothing.
  const kept = join(homes.after, 'receipts/shop/7.json')
  writeFileSync(kept, 'null\n')
  for (const args of [['7', '--offline'], ['7', '--compare', homes.before, homes.after, '--offline']]) {
    const run = box.command(repo, args, { HARNESS_HOME: homes.after })
    assert.equal(run.status, 1, args.join(' '))
    assert.ok(run.stderr.startsWith(`The receipt at ${kept} is damaged`), `${args.join(' ')}: ${run.stderr}`)
    assert.equal(run.stdout, '')
  }
})

test('a person comparing two runs whose checkouts spell the repository Acme/Shop and acme/shop is shown two runs of one task', (t) => {
  // Settled at the default, 2026-11-11: GitHub treats the two spellings as one
  // repository, so they are one task. The host still tells two tasks apart.
  const box = sandbox(t)
  const branch = 'feat/7-receipt-probe'
  const homes = { mixed: join(box.home, 'harness-mixed'), lower: join(box.home, 'harness-lower'), enterprise: join(box.home, 'harness-enterprise') }
  const stop = (home, sessionId, repo) => {
    const paths = transcriptPaths(join(box.projects, 'project'), sessionId)
    new Transcript({ sessionId, cwd: repo, branch }).prompt('build the feature').bash('npm test', { result: 'all passing' }).write(paths.main)
    ended(box.hook(stopPayload({ sessionId, transcriptPath: paths.main, cwd: repo, lastMessage: 'finished' }), { HARNESS_HOME: home }))
  }
  const mixed = box.repo('checkout-mixed', branch)
  const lower = box.repo('checkout-lower', branch)
  const enterprise = box.repo('checkout-enterprise', branch)
  box.git(mixed, 'remote', 'add', 'origin', 'https://github.com/Acme/Shop.git')
  box.git(lower, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git')
  box.git(enterprise, 'remote', 'add', 'origin', 'git@github.ibm.com:ACME/SHOP.git')
  stop(homes.mixed, SESSION, mixed)
  stop(homes.lower, OTHER_SESSION, lower)
  stop(homes.enterprise, THIRD_SESSION, enterprise)
  assert.equal(JSON.parse(readFileSync(join(homes.mixed, 'receipts/github.com/acme/shop/7.json'), 'utf8')).remote, 'Acme/Shop', 'the receipt keeps the name as the remote spells it')

  const oneTask = box.command(lower, ['--compare', homes.mixed, homes.lower, '--offline'])
  assert.equal(oneTask.status, 0, oneTask.stderr)
  assert.ok(!/not two runs of one task/.test(oneTask.stdout), oneTask.stdout)
  assert.match(oneTask.stdout, /^0 of \d+ counts differ: the two runs came out the same count for count\.$/m)

  const twoHosts = box.command(lower, ['--compare', join(homes.mixed, 'receipts/github.com/acme/shop/7.json'), join(homes.enterprise, 'receipts/github.ibm.com/acme/shop/7.json'), '--offline'])
  assert.equal(twoHosts.status, 0, twoHosts.stderr)
  assert.match(twoHosts.stdout, /these are not two runs of one task\.\n/, 'the same owner and name on another host is still another task')
})
