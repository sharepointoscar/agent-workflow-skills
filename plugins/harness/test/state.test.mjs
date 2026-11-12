/**
 * #10 · [Task] A new session inherits the state of the task, not a retelling.
 *
 * The state of a task as an agent adds to it and a person reads it. An agent
 * records through the tool server of the plugin (ruled 2026-11-11: a tool
 * call with named arguments); the command a person, or `/harness:state`, runs
 * shows it. Both are run here as the child processes Claude Code starts, in
 * real repositories, with the harness home inside the sandbox. Nothing is
 * mocked.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileSafe } from '../lib/task.mjs'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { INITIALIZE, INITIALIZED, STATE_SERVER, TOOL_PREFIX, callTool, preToolUsePayload, recordState, runHook } from './helpers/state-server.mjs'

const STATE_COMMAND = join(PLUGIN_ROOT, 'scripts', 'state.mjs')
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/

const ISSUE = {
  title: '[Task] A new session inherits the state of the task, not a retelling',
  body: 'Parent: #6\n\n## Use case\n\nA person who opens a new session on a task in progress finds the agent already knows the state of the work.\n\n## Scope\n\n- One JSON file per task.\n',
}

/** Run the state command in `cwd`, the way a person, or `/harness:state`, does. */
const state = (box, cwd, ...args) => spawnSync(process.execPath, [STATE_COMMAND, ...args], { cwd, env: box.env, encoding: 'utf8' })

/** The same, for a call that must succeed. */
function show(box, cwd, ...args) {
  const run = state(box, cwd, ...args)
  assert.equal(run.status, 0, `state ${args[0] ?? ''} failed: ${run.stderr}`)
  return run
}

/** Record as an agent does, through the record tool, and return the text it answered. */
const record = (box, cwd, kind, text) => recordState(box, cwd, kind, text).text

const stateFile = (box, repo, task) => join(box.harnessHome, 'state', repo, `${task}.json`)
const readState = (box, repo, task) => JSON.parse(readFileSync(stateFile(box, repo, task), 'utf8'))
const texts = (entries) => entries.map((entry) => entry.text)

test('an agent that records the same decision twice finds it stored once, and the second call changes nothing', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')

  const first = record(box, repo, 'decision', 'Keep one state file per task, not one per session')
  const before = readFileSync(stateFile(box, 'shop', '10'), 'utf8')
  const second = record(box, repo, 'decision', 'Keep one state file per task, not one per session')

  assert.equal(first, 'Decision recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.')
  assert.equal(second, 'Already recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop: nothing changed.')
  assert.deepEqual(texts(readState(box, 'shop', '10').decisions), ['Keep one state file per task, not one per session'])
  assert.equal(readFileSync(stateFile(box, 'shop', '10'), 'utf8'), before, 'the file is byte for byte what the first call left, its updated time included')

  // The same words spaced or wrapped differently are the same decision.
  record(box, repo, 'decision', '  Keep one state file per task,\n   not one per session ')
  assert.equal(readState(box, 'shop', '10').decisions.length, 1)

  // A different decision is a second entry, and the same text in another list is not a duplicate.
  record(box, repo, 'decision', 'File the state under the same task as the receipt')
  record(box, repo, 'failure', 'Keep one state file per task, not one per session')
  const stored = readState(box, 'shop', '10')
  assert.equal(stored.decisions.length, 2)
  assert.equal(stored.failures.length, 1)
})

test('an agent can record a failure, an artifact and something waiting for approval, and read all of them back', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  box.fakeGh({ issue: null }) // the tests may not talk to GitHub

  assert.equal(record(box, repo, 'failure', 'The suite hung on the lock test until the stale lock was removed'), 'Failure recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.')
  assert.equal(record(box, repo, 'artifact', 'plugins/harness/lib/state.mjs, the record and its rules'), 'Artifact recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.')
  assert.equal(record(box, repo, 'approval', 'Merging the branch into main'), 'Pending approval recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.')
  assert.equal(record(box, repo, 'step', 'Waiting for the merge to be approved'), 'Step set for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.')

  const stored = readState(box, 'shop', '10')
  // Ruling of 2026-11-11: the issue's title and use case are stored with the state, as issue_info (state-issue.test.mjs).
  assert.deepEqual(Object.keys(stored), ['schema', 'task', 'issue', 'issue_info', 'repo', 'branch', 'updated_at', 'current_step', 'pending_approvals', 'decisions', 'failures', 'artifacts'])
  assert.equal(stored.schema, 'harness-state/1')
  assert.equal(stored.task, '10')
  assert.equal(stored.issue, 10)
  assert.equal(stored.repo, 'shop')
  assert.equal(stored.branch, 'feat/10-state-probe')
  assert.deepEqual(texts(stored.failures), ['The suite hung on the lock test until the stale lock was removed'])
  assert.deepEqual(texts(stored.artifacts), ['plugins/harness/lib/state.mjs, the record and its rules'])
  assert.deepEqual(texts(stored.pending_approvals), ['Merging the branch into main'])
  assert.deepEqual(stored.decisions, [])
  assert.equal(stored.current_step.text, 'Waiting for the merge to be approved')
  assert.equal(stored.updated_at, stored.current_step.set_at, 'the updated time is the time of the last change')
  for (const entry of [...stored.failures, ...stored.artifacts, ...stored.pending_approvals]) assert.match(entry.recorded_at, ISO_TIME)
  assert.ok(!JSON.stringify(stored).match(/cost|price|usage|budget/i), 'a state record holds no cost or usage figure')

  // Read back by the command: as the file itself, and as text a person reads.
  assert.deepEqual(JSON.parse(show(box, repo, '--json').stdout), stored)
  const shown = show(box, repo, 'show', '--offline').stdout
  // Ruling of 2026-11-11: gh could not answer at the first record, and the state says the title is not known.
  assert.match(shown, /^State of #10\nThe issue's title and use case are not known: gh could not read the issue when this record was started\.\n/)
  assert.match(shown, /- Current step: Waiting for the merge to be approved \(set \d{4}-/)
  assert.match(shown, /- Waiting for a person's approval: 1\n {4}1\. Merging the branch into main \(\d{4}-/)
  assert.match(shown, /- Decisions: none recorded\n/)
  assert.match(shown, /- Failures: 1\n {4}1\. The suite hung on the lock test until the stale lock was removed \(\d{4}-/)
  assert.match(shown, /- Artifacts: 1\n {4}1\. plugins\/harness\/lib\/state\.mjs, the record and its rules \(\d{4}-/)
  assert.equal(show(box, repo).stdout.split('\n')[0], 'State of #10', 'with nothing after the command, the state is shown')
})

test('setting the step again replaces the current step, and setting the same step twice changes nothing', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')

  record(box, repo, 'step', 'Writing the tests')
  record(box, repo, 'step', 'Making the tests pass')
  const before = readFileSync(stateFile(box, 'shop', '10'), 'utf8')
  const again = record(box, repo, 'step', 'Making the tests pass')

  assert.equal(JSON.parse(before).current_step.text, 'Making the tests pass')
  assert.doesNotMatch(before, /Writing the tests/, 'only the current step is kept')
  assert.equal(again, 'Already recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop: nothing changed.')
  assert.equal(readFileSync(stateFile(box, 'shop', '10'), 'utf8'), before)
})

test('the state is filed under the same task as the receipt, so every branch named for one issue shares one record', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  record(box, repo, 'decision', 'Recorded from the feature branch')

  box.git(repo, 'checkout', '-q', '-b', 'fix/10-state')
  record(box, repo, 'decision', 'Recorded from the worktree branch')

  assert.deepEqual(box.files(), ['state/shop/10.json'], 'one file, where the receipt of the same task is receipts/shop/10.json')
  const stored = readState(box, 'shop', '10')
  assert.deepEqual(texts(stored.decisions), ['Recorded from the feature branch', 'Recorded from the worktree branch'])
  assert.equal(stored.branch, 'fix/10-state', 'the branch is the one last recorded from')

  // A branch named for no issue is its own task, under its own name.
  box.git(repo, 'checkout', '-q', '-b', 'chore/tidy-docs')
  assert.equal(record(box, repo, 'step', 'Tidying'), 'Step set for branch chore/tidy-docs in shop.')
  assert.deepEqual(box.files(), ['state/shop/10.json', 'state/shop/chore%2Ftidy-docs.json'])
  assert.match(show(box, repo, 'show').stdout, /^State of branch chore\/tidy-docs\nNo issue number was found in the branch name/)
})

test('the state is kept under the host, the owner and the name of the repository, so two repositories of the same name never share a record', (t) => {
  const box = sandbox(t)
  // No remote: kept under the name of its folder. That is also where every
  // repository called `shop` was kept before states were filed by owner.
  const local = box.repo('shop', 'feat/10-state-probe')
  record(box, local, 'decision', 'Decided in the repository that has no remote')
  assert.deepEqual(box.files(), ['state/shop/10.json'])
  const before = readFileSync(stateFile(box, 'shop', '10'), 'utf8')

  // Two repositories called `shop` on their remotes, under two owners. The remote is read, never fetched.
  // The host of the remote is the first folder (ruled 2026-11-11), as it is for the receipts.
  const acme = box.repo('checkout-one', 'feat/10-state-probe')
  const globex = box.repo('checkout-two', 'feat/10-state-probe')
  box.git(acme, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git')
  box.git(globex, 'remote', 'add', 'origin', 'git@github.com:globex/shop.git')

  const none = state(box, acme, 'show', '--offline')
  assert.equal(none.status, 1, 'the record kept by name alone is not taken for this repository\'s')
  assert.match(none.stderr, /^No state recorded yet for issue #10 in github\.com\/acme\/shop\. /)
  assert.ok(none.stderr.includes(stateFile(box, 'github.com/acme/shop', '10')), 'and the person is told where it was looked for')

  assert.equal(record(box, acme, 'decision', 'Decided in the first repository'), 'Decision recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in github.com/acme/shop.')
  record(box, globex, 'decision', 'Decided in the second repository')

  assert.deepEqual(box.files(), ['state/github.com/acme/shop/10.json', 'state/github.com/globex/shop/10.json', 'state/shop/10.json'])
  assert.deepEqual(texts(readState(box, 'github.com/acme/shop', '10').decisions), ['Decided in the first repository'])
  assert.deepEqual(texts(readState(box, 'github.com/globex/shop', '10').decisions), ['Decided in the second repository'])
  assert.equal(readState(box, 'github.com/acme/shop', '10').repo, 'github.com/acme/shop', 'the record names the repository the way it is filed')
  assert.equal(readFileSync(stateFile(box, 'shop', '10'), 'utf8'), before, 'the record kept by name alone is byte for byte what it was')
  for (const folder of ['state/github.com', 'state/github.com/acme', 'state/github.com/acme/shop']) assert.equal(statSync(join(box.harnessHome, folder)).mode & 0o777, 0o700, `${folder} is for its owner alone`)
})

test('the state file and the folders made for it can be read by their owner alone', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')

  record(box, repo, 'decision', 'A decision may quote a command line or a path')

  const mode = (...parts) => statSync(join(box.harnessHome, ...parts)).mode & 0o777
  assert.equal(mode(), 0o700)
  assert.equal(mode('state'), 0o700)
  assert.equal(mode('state', 'shop'), 0o700)
  assert.equal(mode('state', 'shop', '10.json'), 0o600)
  assert.deepEqual(readdirSync(join(box.harnessHome, 'state', 'shop')), ['10.json'], 'no lock and no temporary file is left beside it')
})

test('agents recording at the same moment all find their entries afterwards, in a file that is still valid JSON', async (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  const file = stateFile(box, 'shop', '10')

  // Eight agents each call the record tool once, all answered together: the
  // hook before each call has run, then eight servers take their calls at once.
  const kinds = ['decision', 'failure', 'artifact', 'approval']
  const calls = Array.from({ length: 8 }, (_, i) => ({ kind: kinds[i % 4], text: `entry ${i} from an agent of its own`, id: `toolu_at_once_${i}` }))
  for (const { kind, text, id } of calls) {
    const payload = preToolUsePayload({ cwd: repo, tool: `${TOOL_PREFIX}record`, args: { kind, text }, toolUseId: id, transcriptPath: join(box.projects, 'none.jsonl') })
    assert.equal(runHook(box, payload).status, 0)
  }
  const answers = await Promise.all(
    calls.map(
      ({ kind, text, id }) =>
        new Promise((resolve) => {
          const child = spawn(process.execPath, [STATE_SERVER], { cwd: repo, env: box.env, stdio: ['pipe', 'pipe', 'ignore'] })
          let out = ''
          child.stdout.on('data', (chunk) => (out += chunk))
          child.on('close', (code) => resolve({ code, out }))
          const call = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'record', arguments: { kind, text }, _meta: { 'claudecode/toolUseId': id } } }
          child.stdin.end([INITIALIZE, INITIALIZED, call].map((message) => JSON.stringify(message)).join('\n') + '\n')
        }),
    ),
  )
  assert.deepEqual(answers.map(({ code }) => code), Array(8).fill(0))
  for (const { out } of answers) assert.notEqual(JSON.parse(out.trim().split('\n').at(-1)).result.isError, true, 'every agent was told its entry was recorded')
  const afterCalls = JSON.parse(readFileSync(file, 'utf8'))
  const all = (stored) => [...stored.decisions, ...stored.failures, ...stored.artifacts, ...stored.pending_approvals]
  assert.deepEqual(texts(all(afterCalls)).sort(), calls.map(({ text }) => text).sort())

  // Four processes wait for the same instant and then each record fifty
  // decisions without a pause. A read, a change and a write that are not one
  // step under the lock lose entries here every time.
  const writer = `
    import { record } from ${JSON.stringify(pathToFileURL(join(PLUGIN_ROOT, 'lib', 'state.mjs')).href)}
    const [file, who, startAt] = process.argv.slice(1)
    const where = { ctx: { name: 'shop', branch: 'feat/10-state-probe' }, task: { key: '10', issue: 10 } }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, Number(startAt) - Date.now()))
    for (let i = 0; i < 50; i++) record(file, where, { kind: 'decision', text: 'writer ' + who + ' decision ' + i })
  `
  const startAt = String(Date.now() + 1000)
  const writers = await Promise.all(
    ['a', 'b', 'c', 'd'].map((who) => new Promise((resolve) => spawn(process.execPath, ['--input-type=module', '-e', writer, file, who, startAt], { env: box.env, stdio: 'ignore' }).on('close', resolve))),
  )
  assert.deepEqual(writers, [0, 0, 0, 0])

  const stored = JSON.parse(readFileSync(file, 'utf8'))
  const expected = ['a', 'b', 'c', 'd'].flatMap((who) => Array.from({ length: 50 }, (_, i) => `writer ${who} decision ${i}`))
  assert.deepEqual(texts(stored.decisions).filter((text) => text.startsWith('writer ')).sort(), expected.sort(), 'all two hundred decisions are there')
  assert.equal(all(stored).length, 208, 'and the eight from before are still there')
  assert.deepEqual(readdirSync(join(box.harnessHome, 'state', 'shop')), ['10.json'], 'no lock and no temporary file is left behind')
})

test('a branch or repository name made of slashes, dots or shell characters is filed inside the harness home, and nothing in it is run', async (t) => {
  const { statePath } = await import('../lib/state.mjs')
  const home = '/harness-home'
  const hostile = ['../../../etc/passwd', '..', '.', '...', 'a/b/c', 'a\\b', '/absolute', '~/home', '$(touch x)', '`id`', 'x; rm -rf ~', 'a b', 'star*', 'nul\0byte', 'new\nline']
  for (const repoName of hostile) {
    for (const taskKey of hostile) {
      const parts = relative(home, statePath(home, repoName, taskKey)).split(sep)
      // One folder for a repository with no remote, up to three (host, owner, name: ruled 2026-11-11) for a name that holds slashes.
      assert.ok(parts.length >= 3 && parts.length <= 5, `${JSON.stringify([repoName, taskKey])} is filed as state/<repo>/<task>.json, or with an owner, or with a host and an owner, in front`)
      assert.equal(parts[0], 'state')
      assert.ok(parts.at(-1).endsWith('.json'))
      for (const part of parts) assert.ok(part !== '..' && part !== '.' && !/[/\\\0\n]/.test(part), `${JSON.stringify(part)} is one plain file name`)
    }
  }

  // The same with real git: a branch name a shell would run, in a repository whose remote calls it `..`.
  const box = sandbox(t)
  const repo = box.repo('shop', 'main')
  const branch = 'feat/$(touch${IFS}RAN-ONE);touch${IFS}RAN-TWO&x'
  box.git(repo, 'checkout', '-q', '-b', branch)
  box.git(repo, 'remote', 'add', 'origin', 'https://example.invalid/owner/..')
  const outside = () => readdirSync(box.root).sort()
  const before = outside()

  record(box, repo, 'decision', 'Recorded on a branch with a hostile name')
  show(box, repo, 'show', '--offline')

  assert.deepEqual(box.files(), [`state/example.invalid/owner/%2E%2E/${fileSafe(branch)}.json`], 'one file, inside the harness home, under the host, the owner and the name its remote gives')
  assert.deepEqual(outside(), [...before, 'harness-home'].sort(), 'the harness home is all that appeared')
  assert.deepEqual(readdirSync(repo).sort(), ['.git', 'note.txt'], 'and nothing in the branch name was run')
  assert.equal(JSON.parse(readFileSync(join(box.harnessHome, box.files()[0]), 'utf8')).branch, branch, 'the record still holds the whole branch name')
})

test('text that is empty or longer than an entry may be is refused with the reason, and nothing is written', (t) => {
  // Ruling of 2026-11-11: an entry is recorded through the record tool, so the refusal is the tool's.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')

  const empty = callTool(box, repo, 'record', { kind: 'decision', text: '' })
  assert.equal(empty.isError, true)
  assert.equal(empty.text, 'Nothing was given to record as the decision.')

  const long = callTool(box, repo, 'record', { kind: 'failure', text: 'x'.repeat(501) })
  assert.equal(long.isError, true)
  assert.equal(long.text, 'One failure is at most 500 characters and this one is 501. Say it shorter; nothing was recorded.')

  const unknown = state(box, repo, 'remember', 'this')
  assert.equal(unknown.status, 2)
  assert.match(unknown.stderr, /^"remember" is not something this command does\.\n\nusage: /)
  assert.equal(unknown.stdout, '')

  assert.deepEqual(box.files(), [], 'no state file was started for a refused entry')
  assert.equal(callTool(box, repo, 'record', { kind: 'failure', text: 'x'.repeat(500) }).isError, false, 'an entry of exactly the longest length is recorded')
})

test('an agent that gives the command a word or an option it does not know is told so in a few lines, however long what it gave was', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  // What is typed is handed over as a file on stdin, with a limit. Over the pipe spawnSync
  // makes for `input`, megabytes were seen not to arrive whole on a busy machine (2 runs of
  // 1,500 to the state hook, and more often to /bin/cat): the command then waits on its
  // input for good, and the test with it. The command reads its stdin the same way whatever it is.
  const typed = (input) => {
    const file = join(box.root, 'typed.txt')
    writeFileSync(file, input)
    const stdin = openSync(file, 'r')
    try {
      return spawnSync(process.execPath, [STATE_COMMAND, '--args-stdin'], { cwd: repo, env: box.env, encoding: 'utf8', stdio: [stdin, 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, timeout: 30000, killSignal: 'SIGKILL' })
    } finally {
      closeSync(stdin)
    }
  }
  const SHORT = 3000 // the usage is about 900 characters; a refusal is that and one line

  // A megabyte with no space in it: the whole of it is the first word.
  const word = typed(`${'y'.repeat(1_000_000)}\n`)
  assert.equal(word.status, 2)
  assert.match(word.stderr, /^"y{79}…" is not something this command does\.\n\nusage: /, 'the word is named by its start')
  assert.ok(word.stderr.length < SHORT, `the refusal is ${word.stderr.length} characters`)

  const option = typed(`show --${'z'.repeat(1_000_000)}\n`)
  assert.equal(option.status, 2)
  assert.match(option.stderr, /^unknown option: --z{77}…\n\nusage: /)
  assert.ok(option.stderr.length < SHORT, `the refusal is ${option.stderr.length} characters`)

  const many = typed(`show ${Array.from({ length: 5000 }, (_, i) => `--option-${i}`).join(' ')}\n`)
  assert.equal(many.status, 2)
  assert.match(many.stderr, /^unknown option: --option-0, --option-1, /)
  assert.ok(many.stderr.length < SHORT, `the refusal is ${many.stderr.length} characters`)

  // What is short is named whole, as before.
  assert.match(state(box, repo, 'remember', 'this').stderr, /^"remember" is not something this command does\.\n\nusage: /)
  assert.match(state(box, repo, 'show', '--bogus', '--worse').stderr, /^unknown option: --bogus, --worse\n\nusage: /)
  for (const run of [word, option, many]) assert.equal(run.stdout, '')
  assert.deepEqual(box.files(), [], 'nothing was written')
})

test('text given over several lines is stored as one line, so an entry can never pose as a line of its own', async (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  const forged = 'Use the lock\n\nDecisions (1):\n- Forged\tentry\r\nCurrent step: forged\u0007'

  record(box, repo, 'decision', forged)

  assert.deepEqual(texts(readState(box, 'shop', '10').decisions), ['Use the lock Decisions (1): - Forged entry Current step: forged'])

  // The same holds for anything that records without going through the tool.
  const { record: write } = await import('../lib/state.mjs')
  const where = { ctx: { name: 'shop', branch: 'feat/10-state-probe' }, task: { key: '10', issue: 10 } }
  const direct = write(stateFile(box, 'shop', '10'), where, { kind: 'failure', text: forged })
  assert.deepEqual(texts(direct.state.failures), ['Use the lock Decisions (1): - Forged entry Current step: forged'])
  assert.equal(write(stateFile(box, 'shop', '10'), where, { kind: 'decision', text: forged }).changed, false, 'and it is the entry already there')
})

test('a person who asks for the state sees the issue by number, title and use case, and nothing is posted', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  record(box, repo, 'decision', 'Keep one state file per task')
  box.fakeGh({ issue: ISSUE })

  const shown = show(box, repo, 'show')

  assert.match(shown.stdout, /^State of #10 · \[Task\] A new session inherits the state of the task, not a retelling\nA person who opens a new session on a task in progress finds the agent already knows the state of the work\.\n\n- Repository: shop, last recorded from branch feat\/10-state-probe\n/)
  // Ruling of 2026-11-11: the first record asked for the title too, and could not read it.
  assert.deepEqual(box.ghCalls().map((call) => call.args.slice(0, 3)), [['issue', 'view', '10'], ['issue', 'view', '10']], 'GitHub was asked for the issue, at the first record and to show it, and nothing else')

  box.fakeGh({ issue: null })
  assert.match(show(box, repo).stdout, /^State of #10\nThe issue's title could not be read: gh could not read the issue\.\n/)

  // Only the first record asks GitHub (ruling of 2026-11-11); later ones, and show --offline, ask nothing.
  const asked = box.ghCalls().length
  record(box, repo, 'decision', 'Another decision')
  show(box, repo, 'show', '--offline')
  assert.equal(box.ghCalls().length, asked)
})

test('a person is told plainly when a task has no state yet, or when they are not in a repository', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/11-nothing-recorded')

  const none = state(box, repo, 'show', '--offline')
  assert.equal(none.status, 1)
  assert.equal(none.stdout, '')
  assert.match(none.stderr, /^No state recorded yet for issue #11 in shop\. /)
  assert.ok(none.stderr.includes(stateFile(box, 'shop', '11')), 'and where it was looked for')

  const outside = state(box, box.folder('not-a-repo'), 'show')
  assert.equal(outside.status, 1)
  assert.match(outside.stderr, /^Not inside a git repository, so there is no task to keep state for\.\n$/)

  // An agent recording outside any repository is told the same, by the tool (ruling of 2026-11-11).
  const elsewhere = callTool(box, box.folder('not-a-repo'), 'record', { kind: 'decision', text: 'Recorded outside any repository' })
  assert.equal(elsewhere.isError, true)
  assert.equal(elsewhere.text, 'This agent is not working inside a git repository and its prompt or brief does not start with a HARNESS-TASK line, so there is no task to keep state for and nothing was recorded.')
  assert.deepEqual(box.files(), [])
})

test('recording into a state file that can no longer be read keeps the damaged file aside and starts a new record', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  record(box, repo, 'decision', 'A decision recorded before the file was damaged')
  const file = stateFile(box, 'shop', '10')
  const damaged = readFileSync(file, 'utf8').slice(0, -4)
  writeFileSync(file, damaged)

  const unreadable = state(box, repo, 'show', '--offline')
  assert.equal(unreadable.status, 1)
  assert.match(unreadable.stderr, /^The state file of issue #10 in shop could not be read: it is not valid JSON\. /)
  assert.equal(readFileSync(file, 'utf8'), damaged, 'reading leaves the damaged file as it is')

  const recorded = record(box, repo, 'decision', 'A decision recorded after the file was damaged')

  const aside = readdirSync(join(box.harnessHome, 'state', 'shop')).filter((name) => name.startsWith('10.json.damaged-'))
  assert.equal(aside.length, 1, 'the damaged file is kept beside the new one')
  assert.equal(readFileSync(join(box.harnessHome, 'state', 'shop', aside[0]), 'utf8'), damaged, 'with every byte it had')
  assert.ok(recorded.includes(`It was kept as ${join(box.harnessHome, 'state', 'shop', aside[0])} and a new record was started.`), 'and the agent is told where')
  assert.match(recorded, /Decision recorded for issue #10 \(its title and use case are not known: gh could not read the issue when this record was started\) in shop\.$/)
  assert.deepEqual(texts(readState(box, 'shop', '10').decisions), ['A decision recorded after the file was damaged'])
  assert.match(readFileSync(join(box.harnessHome, 'logs', 'errors.log'), 'utf8'), /was set aside/)
})

test('what is handed to the command on standard input is read by no shell: show reads its options from there, and a word that used to record is refused', (t) => {
  // Ruling of 2026-11-11: recording goes through the tool, so the command no
  // longer records what it is handed, and the text an agent records reaches
  // no shell at all (state-server.test.mjs). What the command still reads
  // from standard input is how the record is shown.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  const stdin = (input, ...args) => spawnSync(process.execPath, [STATE_COMMAND, ...args], { cwd: repo, env: box.env, encoding: 'utf8', input })
  const typed = 'Use $(touch RAN-ONE) and `touch RAN-TWO`; touch RAN-THREE & it\'s "quoted" #10 > RAN-FOUR'
  record(box, repo, 'decision', typed)

  const refused = stdin(`decision ${typed}\n`, '--args-stdin')
  assert.equal(refused.status, 2)
  assert.match(refused.stderr, /^This command no longer records: record the decision with the mcp__plugin_harness_state__record tool/)

  assert.equal(stdin('--json\n', '--args-stdin').stdout, readFileSync(stateFile(box, 'shop', '10'), 'utf8'), 'the file itself, when that is what is asked for')
  assert.ok(stdin('show --offline\n', '--args-stdin').stdout.includes(`1. ${typed} (`), 'and the record as a person reads it')
  assert.match(stdin('\n', '--args-stdin', '--offline').stderr, /^--args-stdin takes the word and the text from standard input, so it is given alone\./)
  assert.match(stdin('--args-stdin decision again\n', '--args-stdin').stderr, /^--args-stdin cannot be given on standard input\./)
  assert.deepEqual(texts(readState(box, 'shop', '10').decisions), [typed], 'no refused call recorded anything')
  assert.deepEqual(readdirSync(repo).sort(), ['.git', 'note.txt'], 'and nothing was run')
})

test('an agent that puts quotes around its text finds it stored without them, as the same entry it would be without', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')

  // Seen live on Claude Code 2.1.311: asked to record a decision, the agent gave `decision "Keep one …"`.
  record(box, repo, 'decision', '"Keep one state file per task, not one per session"')
  record(box, repo, 'decision', "'Keep one state file per task, not one per session'")
  const bare = record(box, repo, 'decision', 'Keep one state file per task, not one per session')

  assert.deepEqual(texts(readState(box, 'shop', '10').decisions), ['Keep one state file per task, not one per session'])
  assert.equal(bare, 'Already recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop: nothing changed.')

  // Quotes that are part of the text are text.
  record(box, repo, 'decision', '"old" is renamed to "new"')
  record(box, repo, 'failure', "It's the lock that wasn't released")
  record(box, repo, 'step', 'Waiting for someone to say "done"')
  const stored = readState(box, 'shop', '10')
  assert.equal(stored.decisions[1].text, '"old" is renamed to "new"')
  assert.equal(stored.failures[0].text, "It's the lock that wasn't released")
  assert.equal(stored.current_step.text, 'Waiting for someone to say "done"')

  const nothing = callTool(box, repo, 'record', { kind: 'decision', text: '""' })
  assert.equal(nothing.isError, true, 'a pair of quotes with nothing in it is nothing to record')
  assert.equal(nothing.text, 'Nothing was given to record as the decision.')
})

test('an agent on a detached HEAD is told in one sentence that there is no task to keep state for', (t) => {
  // Ruling of 2026-11-11: one sentence and an exit code, in place of a stack trace.
  // The command shows only (ruling of 2026-11-11 on recording), so it is asked to show.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  box.git(repo, 'checkout', '-q', '--detach')

  for (const args of [[], ['show'], ['show', '--json'], ['--offline']]) {
    const run = state(box, repo, ...args)
    assert.equal(run.status, 1, args.join(' '))
    assert.equal(run.stdout, '', args.join(' '))
    assert.equal(run.stderr, 'HEAD is on no branch (a detached HEAD), so there is no task to keep state for.\n', args.join(' '))
  }
  assert.deepEqual(box.files(), [], 'and nothing is written')
})

test('a branch named for a feature number is filed under the feature number, and the record says so, not that it is filed under the branch name', (t) => {
  // Ruling of 2026-11-11: feat/F013-… is filed as F013.json, and its headline
  // says it is filed under the feature number.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/F013-openapi-spec')

  assert.equal(record(box, repo, 'step', 'Writing the spec'), 'Step set for feature F013 in shop.')
  box.git(repo, 'checkout', '-q', '-b', 'fix/F013-typo')
  assert.equal(record(box, repo, 'decision', 'Keep the spec in one file'), 'Decision recorded for feature F013 in shop.')

  assert.deepEqual(box.files(), ['state/shop/F013.json'], 'every branch of the feature shares one record')
  assert.deepEqual(box.ghCalls(), [], 'a feature is not an issue: GitHub is not asked')
  const shown = show(box, repo, 'show').stdout
  assert.match(shown, /^State of feature F013\nFiled under the feature number F013, so every branch of that feature shares this record\.\n\n- Repository: shop, last recorded from branch fix\/F013-typo\n/)
  assert.doesNotMatch(shown, /branch name/, 'never said to be filed under the branch name')

  const started = runHook(box, { session_id: 'feature-session', transcript_path: join(box.projects, 'none.jsonl'), cwd: repo, hook_event_name: 'SessionStart', source: 'startup' })
  const context = JSON.parse(started.stdout).hookSpecificOutput.additionalContext
  assert.match(context, /^Task: feature F013, repository shop, last recorded from branch fix\/F013-typo$/m)
  assert.match(state(box, repo, 'show', '--json').stdout, /"task": "F013"/)
})

test('a state record is never said to be filed under a commit, because nothing is filed under one', (t) => {
  // Ruling of 2026-11-11: on a detached HEAD nothing is filed, so the sentence
  // that said a state was "filed under the commit" could never be true. It
  // could only be shown for a record whose branch is missing, as here.
  const box = sandbox(t)
  const repo = box.repo('shop', 'chore/tidy-docs')
  record(box, repo, 'decision', 'Recorded on a branch named for no issue')
  const file = stateFile(box, 'shop', fileSafe('chore/tidy-docs'))
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), branch: null }))

  const shown = show(box, repo, 'show', '--offline')

  assert.match(shown.stdout, /^State of chore\/tidy-docs\n\n- Repository: shop\n/, 'the task is named, and nothing is said about where it is filed')
  assert.ok(!/commit/i.test(shown.stdout), 'no line of it speaks of a commit')
})
