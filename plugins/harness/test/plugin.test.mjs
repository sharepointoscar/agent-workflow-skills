/**
 * The plugin's wiring: what Claude Code is told to run, and that it exists.
 *
 * Later tasks add their own hooks to `hooks/hooks.json`. The second test walks
 * every registered handler, so a hook registered against a script that was
 * never added, renamed or mistyped fails here rather than silently never
 * running.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT } from './helpers/sandbox.mjs'

const readJson = (...parts) => JSON.parse(readFileSync(join(PLUGIN_ROOT, ...parts), 'utf8'))

/** Every command handler in hooks.json, with the event it is registered for. */
function handlers() {
  const { hooks } = readJson('hooks', 'hooks.json')
  const out = []
  for (const [event, groups] of Object.entries(hooks)) {
    for (const group of groups) {
      for (const handler of group.hooks) out.push({ event, matcher: group.matcher ?? null, ...handler })
    }
  }
  return out
}

/** The plugin files a handler names, with the plugin root variable resolved. */
const scriptsOf = (handler) =>
  [handler.command, ...(handler.args ?? [])]
    .filter((part) => part.includes('${CLAUDE_PLUGIN_ROOT}'))
    .map((part) => part.replace('${CLAUDE_PLUGIN_ROOT}', PLUGIN_ROOT).replace(/^"|"$/g, ''))

test('Claude Code runs the receipt hook when a session stops and when a subagent stops', () => {
  for (const event of ['Stop', 'SubagentStop']) {
    const receipt = handlers().filter((h) => h.event === event && scriptsOf(h).some((s) => s.endsWith('/hooks/receipt.mjs')))
    assert.equal(receipt.length, 1, `exactly one receipt hook on ${event}`)
    assert.equal(receipt[0].type, 'command')
    assert.deepEqual([receipt[0].command, receipt[0].args[0]], ['/bin/sh', '${CLAUDE_PLUGIN_ROOT}/runtime/run'], 'started by /bin/sh through runtime/run, so the node installed beside it runs the script, and the path stays one argument that no shell re-reads')
    assert.notEqual(receipt[0].async, true, 'the receipt must be written before a headless session exits, and async hooks are cancelled when it does')
    assert.equal(receipt[0].matcher, null, 'no matcher: it runs for every stop and every agent type')
  }
})

test('every hook the plugin registers points at a script that exists', () => {
  const all = handlers()
  assert.ok(all.length > 0)
  for (const handler of all) {
    const scripts = scriptsOf(handler)
    assert.ok(scripts.length > 0, `the ${handler.event} hook names a script under the plugin root`)
    for (const script of scripts) assert.ok(existsSync(script), `${handler.event} hook script is missing: ${script}`)
  }
})

test('the plugin manifest names the harness plugin', () => {
  const manifest = readJson('.claude-plugin', 'plugin.json')
  assert.equal(manifest.name, 'harness')
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/)
  assert.ok(manifest.description.length > 0)
})

test('typing /harness:receipt runs the receipt command that ships in the plugin', () => {
  const { commands } = readJson('.claude-plugin', 'plugin.json')
  const receipt = commands?.receipt
  assert.ok(receipt, 'the manifest declares a `receipt` command, which Claude Code offers as /harness:receipt')
  assert.ok(receipt.description.length > 0)

  const script = /\$\{CLAUDE_PLUGIN_ROOT\}(\/[\w./-]+\.mjs)/.exec(receipt.content)?.[1]
  assert.equal(script, '/scripts/show-receipt.mjs')
  assert.ok(existsSync(join(PLUGIN_ROOT, script)), 'the script the command runs exists')
  assert.match(receipt.content, /\$ARGUMENTS/, 'what the person typed after the command reaches the script')
  assert.equal(receipt.allowedTools, undefined, 'the command pre-approves nothing: running it is asked for like any other Bash call')
})

test('a person can install the harness plugin from this marketplace', () => {
  const marketplace = JSON.parse(readFileSync(join(PLUGIN_ROOT, '..', '..', '.claude-plugin', 'marketplace.json'), 'utf8'))
  const entries = marketplace.plugins.filter((plugin) => plugin.name === 'harness')
  assert.equal(entries.length, 1, 'the marketplace lists the harness plugin once')
  assert.equal(entries[0].source, './plugins/harness')
  assert.equal(readJson('.claude-plugin', 'plugin.json').name, entries[0].name, 'the entry and the manifest agree on the name')

  // scripts/vendor-collection.mjs rewrites the list with the hand-written
  // plugins first and the generated ones after; the harness is hand-written.
  const generated = (plugin) => plugin.name.startsWith('agents-') || plugin.name.startsWith('skills-')
  const firstGenerated = marketplace.plugins.findIndex(generated)
  assert.ok(firstGenerated === -1 || marketplace.plugins.indexOf(entries[0]) < firstGenerated, 'listed with the hand-written plugins')
})

test('the README gives an agent the exact handoff line the receipt reads, and a person the commands that exist', async () => {
  const { HANDOFF_FORMAT } = await import('../lib/handoff.mjs')
  const readme = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8')
  const start = readme.indexOf('\n## The harness plugin\n')
  assert.notEqual(start, -1, 'the README has a section for the harness plugin')
  const next = readme.indexOf('\n## ', start + 1)
  const section = readme.slice(start, next === -1 ? undefined : next)

  assert.ok(section.includes(HANDOFF_FORMAT), 'the handoff line is documented exactly as the code defines it')
  for (const needle of ['/harness:receipt', '--post', 'HARNESS_HOME', 'HARNESS_GIT_TIMEOUT_MS', 'harness@claude-skills', 'node --test plugins/harness/test/*.test.mjs', 'hooks/hooks.json']) {
    assert.ok(section.includes(needle), `the section mentions ${needle}`)
  }
})
