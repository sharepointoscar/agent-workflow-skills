/**
 * #13 · [Task] The work has a recorded shape: passed tasks are frozen and
 * only failed tasks rerun — a person opens one file that shows every task,
 * what depends on what and what can start at once: `/harness:graph` prints
 * it, and the plugin ships the graph server, its hook and that command.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { GRAPH_COMMAND, GRAPH_PREFIX, callGraph, graphCommand, graphFile, node } from './helpers/graph.mjs'

const manifest = () => JSON.parse(readFileSync(join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8'))
const hooks = () => JSON.parse(readFileSync(join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks

test('a person can see the task graph of the work on their branch with /harness:graph: every task, its state, and what can start now', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  const none = graphCommand(box, repo)
  assert.equal(none.status, 1, none.stdout)
  assert.match(none.stderr, /No task graph is declared for issue #6 in shop/)

  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(13, 'total'), node(14, 'basket'), node(15, 'checkout', { depends_on: [13, 14] })] }).isError, false)
  const shown = graphCommand(box, repo)
  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /^Task graph of issue #6 in shop: 3 tasks/)
  assert.match(shown.stdout, /Can start now, all of them at once:\n {2}#13 · "The total is shown"\n {2}#14 · "The basket is shown"\n/)
  assert.match(shown.stdout, /#15 · "The checkout is shown" waits for #13 · "The total is shown" and #14 · "The basket is shown"/)

  const typed = spawnSync(process.execPath, [GRAPH_COMMAND, '--args-stdin'], { cwd: repo, env: box.env, encoding: 'utf8', input: '--json\n' })
  assert.equal(typed.status, 0, typed.stderr)
  assert.deepEqual(JSON.parse(typed.stdout), JSON.parse(readFileSync(graphFile(box, 'shop', '6'), 'utf8')), '--json prints the graph file as it is kept')

  const mistyped = graphCommand(box, repo, ['--reopen'])
  assert.equal(mistyped.status, 2)
  assert.match(mistyped.stderr, /unknown option: --reopen/)
  assert.match(mistyped.stderr, /usage: graph\.mjs/)
})

test('the plugin ships the graph: its server, a hook that runs before every edit, command and graph tool call, and /harness:graph, which pre-approves nothing', () => {
  const server = manifest().mcpServers?.graph
  assert.deepEqual(server, { command: '/bin/sh', args: ['${CLAUDE_PLUGIN_ROOT}/runtime/run', '${CLAUDE_PLUGIN_ROOT}/servers/graph.mjs'] })

  const groups = hooks().PreToolUse.filter((group) => group.hooks.some((hook) => hook.args?.some((arg) => arg.endsWith('/hooks/graph.mjs'))))
  assert.equal(groups.length, 1, 'one registration before tool calls')
  const runsBefore = (tool) => new RegExp(`^(?:${groups[0].matcher})$`).test(tool)
  for (const tool of ['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', `${GRAPH_PREFIX}declare`, `${GRAPH_PREFIX}reopen`, `${GRAPH_PREFIX}close`]) assert.ok(runsBefore(tool), `it runs before ${tool}`)
  for (const tool of ['Read', 'mcp__plugin_harness_check__declare']) assert.ok(!runsBefore(tool), `it does not run before ${tool}`)
  const hook = groups[0].hooks[0]
  assert.ok(hook.timeout <= 30)
  assert.equal(hook.onFailure, undefined, 'a hook that breaks lets the call go ahead: a graph tool call then finds no ticket and does nothing')

  const command = manifest().commands?.graph
  assert.ok(command, 'the manifest declares a `graph` command')
  assert.ok(command.description.length > 40)
  const script = /\$\{CLAUDE_PLUGIN_ROOT\}(\/[\w./-]+\.mjs)/.exec(command.content)?.[1]
  assert.equal(script, '/scripts/graph.mjs')
  assert.ok(existsSync(join(PLUGIN_ROOT, script)))
  assert.match(command.content, /--args-stdin <<'HARNESS_GRAPH_ARGS'\n\$ARGUMENTS\nHARNESS_GRAPH_ARGS/)
  assert.equal(command.allowedTools, undefined, 'the command pre-approves nothing')
})
