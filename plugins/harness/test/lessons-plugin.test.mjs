/**
 * #15 · [Task] Each lesson becomes a constraint on the layer that owns it —
 * when something goes wrong, a person records the lesson once, and the
 * system turns it into a constraint on the layer that owns it, so the same
 * class of failure is stopped by the system next time.
 *
 * The plugin ships it: the lessons server, the hook that runs before every
 * call of its tools and before every edit and command, and the README a
 * person reads to use it.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { INITIALIZE, INITIALIZED, serve } from './helpers/state-server.mjs'
import { LESSONS_PREFIX, LESSONS_SERVER } from './helpers/lessons.mjs'

const manifest = () => JSON.parse(readFileSync(join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8'))
const hooks = () => JSON.parse(readFileSync(join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks

test('the plugin ships the lessons: their server, and a hook that runs before every lessons tool call, edit and command, which Claude Code waits for', (t) => {
  assert.deepEqual(manifest().mcpServers?.lessons, { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/servers/lessons.mjs'] })

  const groups = hooks().PreToolUse.filter((group) => group.hooks.some((hook) => hook.args?.some((arg) => arg.endsWith('/hooks/lessons.mjs'))))
  assert.equal(groups.length, 1, 'one registration before tool calls')
  const runsBefore = (tool) => new RegExp(`^(?:${groups[0].matcher})$`).test(tool)
  for (const tool of ['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', `${LESSONS_PREFIX}record`, `${LESSONS_PREFIX}list`, `${LESSONS_PREFIX}baseline`]) assert.ok(runsBefore(tool), `it runs before ${tool}`)
  for (const tool of ['Read', 'mcp__plugin_harness_check__declare']) assert.ok(!runsBefore(tool), `it does not run before ${tool}`)
  const [hook] = groups[0].hooks
  assert.equal(hook.command, 'node', 'run through node directly, with the script as an argument')
  assert.notEqual(hook.async, true, 'a hook that is not waited for cannot refuse a write')
  assert.ok(hook.timeout >= 10 && hook.timeout <= 30)

  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  const { answer } = serve(box, repo, [INITIALIZE, INITIALIZED, { jsonrpc: '2.0', id: 2, method: 'tools/list' }], { server: LESSONS_SERVER })
  assert.deepEqual(answer(2)?.result?.tools?.map((tool) => tool.name), ['record', 'list', 'baseline'], 'the server as Claude Code starts it lists its three tools')
})

test('the README tells a person how lessons become constraints: the layers, the tools, guidance only, the baseline, and the folder no agent writes', () => {
  const readme = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8')
  const start = readme.indexOf('\n### Lessons\n')
  assert.notEqual(start, -1, 'the README has a section on lessons')
  const next = readme.indexOf('\n### ', start + 1)
  const section = readme.slice(start, next === -1 ? undefined : next)
  for (const needle of ['harness: tools and permissions', 'harness: memory', 'loop: required check', 'graph: split or gate rule', `${LESSONS_PREFIX}record`, `${LESSONS_PREFIX}list`, `${LESSONS_PREFIX}baseline`, 'guidance only', 'awaiting baseline', 'lessons/lessons.json', 'uncommitted-files']) {
    assert.ok(section.includes(needle), `the section mentions ${needle}`)
  }
  // Only the lesson's own artifact stops its reproduction (ruling 3 of #15).
  for (const needle of ['a refusal by another rule does not count', 'has no pass that counts', 'held by the gate of its own label', "not working in that task's checkout"]) {
    assert.ok(section.includes(needle), `the section says ${needle}`)
  }
  // The task graph names the lesson behind what refused (ruling 1 of #15), and a fault in naming one never stops a refusal.
  for (const needle of ['A pass the task graph refuses for want of the `verified` or `second-opinion` gate of the task', 'a declaration refused because two of its tasks can own one file', 'Any fault in naming the lessons never stops a refusal', 'An edit refused because a running task owns its file names no lesson']) {
    assert.ok(section.includes(needle), `the section says ${needle}`)
  }
  assert.ok(!section.includes('does not name it yet'), 'and no longer says the task graph names no lesson')
})
