/**
 * #18 · The harness itself cannot be switched off without sudo: a person can
 * rely on the harness being there, because an agent running under their
 * account cannot disable the plugin, edit its code or remove its hooks.
 *
 * What Claude Code is told to start, for every hook, every tool server and
 * every command of the plugin: `/bin/sh`, then `runtime/run`, then the
 * script. `/bin/sh` is the system's own and named by its full path;
 * `runtime/run` starts the root-owned Node.js a `sudo` install puts beside it
 * (`test/runtime-run.test.mjs`). So nothing that starts the harness is found
 * through the account's PATH, where an agent can put a `node` of its own.
 *
 * Other tasks add hooks of their own; this test walks every one, so a hook
 * registered to start `node` directly fails here.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT } from './helpers/sandbox.mjs'

const ROOT = '${CLAUDE_PLUGIN_ROOT}'
const SHELL = '/bin/sh'
const RUN = `${ROOT}/runtime/run`
const readJson = (...parts) => JSON.parse(readFileSync(join(PLUGIN_ROOT, ...parts), 'utf8'))
const inPlugin = (arg) => join(PLUGIN_ROOT, arg.slice(ROOT.length))

/** Every handler `hooks/hooks.json` registers, with the event and matcher it is under. */
function handlers() {
  const out = []
  for (const [event, groups] of Object.entries(readJson('hooks', 'hooks.json').hooks)) {
    for (const group of groups) for (const handler of group.hooks) out.push({ event, matcher: group.matcher ?? null, ...handler })
  }
  return out
}

test('every hook Claude Code runs for the harness is started by /bin/sh through runtime/run, so no node on the account\'s PATH runs it', () => {
  const all = handlers()
  assert.ok(all.length > 0)
  for (const handler of all) {
    const name = `${handler.event}${handler.matcher ? ` (${handler.matcher})` : ''}: ${handler.args?.at(-1)}`
    assert.equal(handler.type, 'command', name)
    assert.equal(handler.command, SHELL, `${name}: started by the system's /bin/sh, named by its full path`)
    assert.equal(handler.args?.length, 2, `${name}: runtime/run and the script, nothing else`)
    assert.equal(handler.args[0], RUN, `${name}: runtime/run comes first`)
    assert.match(handler.args[1], /^\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/[\w-]+\.mjs$/, `${name}: then the hook's script, as one argument`)
    assert.ok(existsSync(inPlugin(handler.args[1])), `${name}: the script exists`)
  }
  assert.ok(existsSync(inPlugin(RUN)), 'runtime/run ships in the plugin')
})

test('every tool server of the harness is started by /bin/sh through runtime/run', () => {
  const servers = Object.entries(readJson('.claude-plugin', 'plugin.json').mcpServers ?? {})
  assert.ok(servers.length > 0)
  for (const [name, server] of servers) {
    assert.deepEqual(server, { command: SHELL, args: [RUN, `${ROOT}/servers/${name}.mjs`] }, `the ${name} server`)
    assert.ok(existsSync(inPlugin(`${ROOT}/servers/${name}.mjs`)), `the ${name} server's script exists`)
  }
})

test('every command of the harness hands the agent a line that starts /bin/sh through runtime/run, and no line that starts node', () => {
  const commands = Object.entries(readJson('.claude-plugin', 'plugin.json').commands ?? {})
  assert.ok(commands.length > 0)
  for (const [name, command] of commands) {
    const lines = command.content.split('\n')
    const run = lines.filter((line) => line.includes(ROOT))
    assert.equal(run.length, 1, `/harness:${name}: one command line names the plugin folder`)
    assert.match(
      run[0],
      /^\/bin\/sh "\$\{CLAUDE_PLUGIN_ROOT\}\/runtime\/run" "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/[\w-]+\.mjs" --args-stdin <<'HARNESS_[A-Z]+_ARGS'$/,
      `/harness:${name}: /bin/sh, runtime/run and the script, each path quoted, what was given read from stdin`,
    )
    assert.ok(existsSync(inPlugin(/"(\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/[\w-]+\.mjs)"/.exec(run[0])[1])), `/harness:${name}: the script exists`)
    assert.ok(!lines.some((line) => /^\s*node\s/.test(line)), `/harness:${name}: no line starts node`)
  }
})
