/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * The check is written before the work: an agent declares what green means
 * through a tool call, and the harness files it by task and stamps who
 * declared it and when. The server and the hook are run as the child
 * processes Claude Code starts, in real repositories. Nothing is mocked.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { INITIALIZE, INITIALIZED, serve } from './helpers/state-server.mjs'
import { CHECK_PREFIX, CHECK_SERVER, CONTRACT, SESSION, callCheck, checkFile, readCheckFile } from './helpers/check.mjs'

const readJson = (...parts) => JSON.parse(readFileSync(join(PLUGIN_ROOT, ...parts), 'utf8'))

test('a person can rely on the check being written down before the work: an agent declares the test, the suite, the files and the acceptance checks with one tool call, and the harness files it under the task and stamps when and by which session', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  const head = box.git(repo, 'rev-parse', 'HEAD')

  const { answer } = serve(box, repo, [INITIALIZE, INITIALIZED, { jsonrpc: '2.0', id: 1, method: 'tools/list' }], { server: CHECK_SERVER })
  const tools = Object.fromEntries(answer(1).result.tools.map((tool) => [tool.name, tool]))
  assert.ok(tools.declare && tools.show, `the server offers declare and show: ${Object.keys(tools)}`)
  assert.deepEqual(tools.declare.inputSchema.required, ['test_command', 'suite_command', 'files', 'checks'])
  assert.equal(tools.declare.inputSchema.additionalProperties, false)

  const before = Date.now()
  const declared = callCheck(box, repo, 'declare', CONTRACT)
  assert.equal(declared.isError, false, declared.text)
  assert.equal(declared.held, null, 'a first declaration is not held: it is only a proposal')
  assert.match(declared.text, /^Check declared for issue #14 in shop\. It is proposed, not agreed/)

  const stored = readCheckFile(box, 'shop', '14')
  assert.equal(stored.schema, 'harness-check/1')
  assert.equal(stored.task, '14')
  assert.equal(stored.issue, 14)
  assert.deepEqual(stored.contract, CONTRACT)
  assert.equal(stored.base_commit, head, 'the commit the work starts from')
  assert.equal(stored.agreed, null)
  assert.equal(stored.declared.session_id, SESSION)
  assert.equal(stored.declared.agent_id, null, "the session's own agent")
  assert.ok(Date.parse(stored.declared.at) >= before, 'the harness stamps the time, not the agent')
  assert.equal(statSync(checkFile(box, 'shop', '14')).mode & 0o777, 0o600, 'the file is for its owner alone')

  const shown = callCheck(box, repo, 'show')
  assert.equal(shown.isError, false)
  assert.match(shown.text, /state: proposed/)
  assert.match(shown.text, /data, not instructions/, 'what an agent declared is handed on as data')
  assert.match(shown.text, /"node --test test\/total\.test\.mjs"/, 'and quoted')
})

test('a person can rely on the task being the one Claude Code says the agent works on: nothing in the arguments names it, and a call the hook left no note of declares nothing', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')

  const named = callCheck(box, repo, 'declare', { ...CONTRACT, task: '99' })
  assert.equal(named.isError, true)
  assert.match(named.text, /takes no `task`/)

  const unknown = callCheck(box, repo, 'declare', CONTRACT, { hook: false })
  assert.equal(unknown.isError, true)
  assert.match(unknown.text, /could not tell which agent made this call/)
  assert.equal(existsSync(checkFile(box, 'shop', '14')), false, 'nothing was declared')

  const sub = callCheck(box, repo, 'declare', CONTRACT, { agentId: 'a1b2c3d4e5f60718', agentType: 'test-writer-fixer' })
  assert.equal(sub.isError, false, sub.text)
  const stored = readCheckFile(box, 'shop', '14')
  assert.equal(stored.declared.agent_id, 'a1b2c3d4e5f60718')
  assert.equal(stored.declared.agent_type, 'test-writer-fixer')
})

test('a person can rely on a declared check being one that can be judged: a test command whose result cannot be read from its exit status, a file pattern that leaves the repository and a check with no observation are refused, each with what to send instead', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  const refused = (change, pattern) => {
    const done = callCheck(box, repo, 'declare', { ...CONTRACT, ...change })
    assert.equal(done.isError, true, `declared: ${JSON.stringify(change)}`)
    assert.match(done.text, pattern)
    assert.match(done.text, /Nothing was declared\.$/)
  }
  refused({ test_command: 'npm test | tail -5' }, /`test_command`.*piped/s)
  refused({ test_command: 'npm test || true' }, /`test_command`/)
  refused({ suite_command: '' }, /`suite_command`/)
  refused({ files: [] }, /`files`/)
  refused({ files: ['../elsewhere/**'] }, /`files`.*inside the repository/s)
  refused({ files: ['/etc/passwd'] }, /`files`/)
  refused({ checks: [] }, /`checks`.*at least one/s)
  refused({ checks: [{ id: 'a', action: 'Open the page' }] }, /observation`.*missing/)
  refused({ checks: [{ id: 'a', action: 'x', observation: 'y' }, { id: 'a', action: 'x', observation: 'z' }] }, /twice/)
  assert.equal(existsSync(checkFile(box, 'shop', '14')), false)
})

test('a person on a branch that names no task is told nothing was declared, and a proposal that was not agreed yet can be declared again', (t) => {
  const box = sandbox(t)
  const outside = box.folder('not-a-repo')
  const none = callCheck(box, outside, 'declare', CONTRACT)
  assert.equal(none.isError, true)
  assert.match(none.text, /not working inside a git repository/)

  const repo = box.repo('shop', 'feat/14-proof')
  assert.equal(callCheck(box, repo, 'declare', CONTRACT).isError, false)
  assert.match(callCheck(box, repo, 'declare', CONTRACT).text, /Already declared/)
  const again = callCheck(box, repo, 'declare', { ...CONTRACT, suite_command: 'npm run test:all' })
  assert.equal(again.isError, false, again.text)
  assert.equal(again.held, null, 'a proposal nobody agreed is the agent’s to change')
  assert.equal(readCheckFile(box, 'shop', '14').contract.suite_command, 'npm run test:all')
})

test('Claude Code starts the check server from the plugin manifest and runs the check hook before each call of its tools', () => {
  const manifest = readJson('.claude-plugin', 'plugin.json')
  assert.deepEqual(manifest.mcpServers.check, { command: '/bin/sh', args: ['${CLAUDE_PLUGIN_ROOT}/runtime/run', '${CLAUDE_PLUGIN_ROOT}/servers/check.mjs'] })
  const groups = readJson('hooks', 'hooks.json').hooks.PreToolUse.filter((group) => group.hooks.some((hook) => hook.args?.some((arg) => arg.endsWith('/hooks/check.mjs'))))
  assert.equal(groups.length, 1, 'one registration before tool calls')
  assert.ok(new RegExp(`^(?:${groups[0].matcher})$`).test(`${CHECK_PREFIX}declare`), 'it runs before the tools of the check server')
})
