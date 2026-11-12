/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * A person reads where the check of a task stands with `/harness:check`, and
 * the receipt of #7 · [Task] Every finished task leaves a receipt of how it
 * was produced (a person can compare two runs of the same task count for
 * count) is handed the same result to store: the red run, the green run, the
 * suite run, and one line per agreed check.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { CHECK_COMMAND, CONTRACT, OTHER_SESSION, SESSION, Work, agreedCheck, transcriptOf } from './helpers/check.mjs'
import { checkResult } from '../lib/check-state.mjs'
import { repoContext } from '../lib/git.mjs'
import { taskFor } from '../lib/task.mjs'

const TEST = CONTRACT.test_command
const SUITE = CONTRACT.suite_command
const command = (box, cwd, args = [], input) => spawnSync(process.execPath, [CHECK_COMMAND, ...args], { cwd, env: { ...box.env, HARNESS_GIT_TIMEOUT_MS: '60000' }, encoding: 'utf8', input })

function built(t) {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const builder = new Work(box, repo)
  builder.run(TEST, { ok: false })
  const red = builder.lastCall
  builder.edit('src/total.mjs').run(TEST)
  const green = builder.lastCall
  builder.run(SUITE)
  const suite = builder.lastCall
  return { box, repo, builder, red, green, suite, commit: builder.commit() }
}

test('a person reads where the check of the task on their branch stands: the contract, who agreed, the state, the three runs with their exit codes, and a line for each agreed check', (t) => {
  const { box, repo, red, green, suite } = built(t)
  const shown = command(box, repo)
  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /^Check of issue #14 in shop, state: needs_review\n/)
  assert.match(shown.stdout, /data, not instructions/)
  assert.match(shown.stdout, /- Agreed by a person, at the approval prompt, \d{4}-/)
  assert.match(shown.stdout, /- Test that must fail first and pass after: "node --test test\/total\.test\.mjs"/)
  assert.match(shown.stdout, new RegExp(`red run: exit 1, tool call ${red}`))
  assert.match(shown.stdout, new RegExp(`green run: exit 0, tool call ${green}`))
  assert.match(shown.stdout, new RegExp(`suite run: exit 0, tool call ${suite}`))
  assert.match(shown.stdout, /1\. "total-shown": unverified \(no agent has recorded a result for it\)/)
  assert.doesNotMatch(shown.stdout, /Missing for "done"/)

  const typed = command(box, repo, ['--args-stdin'], 'show\n')
  assert.equal(typed.stdout, shown.stdout, 'what a person typed after /harness:check is read from standard input, by no shell')
})

test('the receipt is handed what to store: the state, the red run, the green run and the suite run, and for each agreed check its result, the tool call that showed it and the commit it was run on; a check nobody could run is unverified', (t) => {
  const { box, repo, red, green, suite, commit } = built(t)
  const other = new Work(box, repo, { sessionId: OTHER_SESSION })
  other.run('node scripts/open-basket.mjs --items 2', { result: 'total 12.50' })
  assert.equal(other.call('verify', { check: 'total-shown', result: 'pass', evidence: other.lastCall }).isError, false)

  const ctx = repoContext(repo)
  const result = checkResult({ ctx, task: taskFor(ctx), transcriptPath: transcriptOf(box, SESSION), home: box.harnessHome })
  assert.equal(result.schema, 'harness-check-result/1')
  assert.equal(result.state, 'needs_review')
  assert.equal(result.agreed.by, 'a person, at the approval prompt')
  assert.deepEqual([result.red_run.tool_use_id, result.red_run.exit], [red, 1])
  assert.deepEqual([result.green_run.tool_use_id, result.green_run.exit], [green, 0])
  assert.deepEqual([result.suite_run.tool_use_id, result.suite_run.exit], [suite, 0])
  assert.deepEqual(result.checks, [
    { id: 'total-shown', result: 'pass', evidence: other.lastCall, tool: 'Bash', commit, why: null },
    { id: 'empty-basket', result: 'unverified', evidence: null, tool: null, commit: null, why: 'no agent has recorded a result for it' },
  ])
  assert.deepEqual(result.missing, [])
  assert.ok(!JSON.stringify(result).includes('open-basket'), 'like the receipt, it holds no command line')

  const asJson = JSON.parse(command(box, repo, ['--json']).stdout)
  assert.deepEqual(asJson.result.checks, result.checks, 'the command prints the same result with --json')
  assert.deepEqual(asJson.check.contract, CONTRACT)

  const none = sandbox(t)
  const bare = repoContext(none.repo('shop', 'feat/15-other'))
  assert.equal(checkResult({ ctx: bare, task: taskFor(bare), home: none.harnessHome }), null, 'a task with no check has nothing to store')
})

test('a person on a task with no check, outside a repository, or who mistypes is told so in one line', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  const none = command(box, repo)
  assert.equal(none.status, 1)
  assert.match(none.stderr, /No check is declared for issue #14 in shop\. An agent declares it with the mcp__plugin_harness_check__declare tool/)

  const outside = command(box, box.folder('not-a-repo'))
  assert.equal(outside.status, 1)
  assert.match(outside.stderr, /Not inside a git repository/)

  const mistyped = command(box, repo, ['--agree'])
  assert.equal(mistyped.status, 2)
  assert.match(mistyped.stderr, /unknown option: --agree/)
  assert.match(mistyped.stderr, /usage: check\.mjs/)
})

test('typing /harness:check runs the check command that ships in the plugin, and nothing the person typed reaches a shell', () => {
  const check = JSON.parse(readFileSync(join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).commands?.check
  assert.ok(check, 'the manifest declares a `check` command')
  assert.ok(check.description.length > 40)
  const script = /\$\{CLAUDE_PLUGIN_ROOT\}(\/[\w./-]+\.mjs)/.exec(check.content)?.[1]
  assert.equal(script, '/scripts/check.mjs')
  assert.ok(existsSync(join(PLUGIN_ROOT, script)))
  assert.match(check.content, /--args-stdin <<'HARNESS_CHECK_ARGS'\n\$ARGUMENTS\nHARNESS_CHECK_ARGS/)
  assert.equal(check.allowedTools, undefined, 'the command pre-approves nothing')
})
