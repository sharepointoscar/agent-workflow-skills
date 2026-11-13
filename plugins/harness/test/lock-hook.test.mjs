/**
 * #18 · The harness itself cannot be switched off without sudo: a person can
 * rely on the harness being there, because an agent running under their
 * account cannot disable the plugin, edit its code or remove its hooks.
 *
 * What a person is told when a session starts and the harness is not locked:
 * one line, from the state hook, naming the first path an agent could
 * change. The check itself is `test/lock.test.mjs`; here is the hook as
 * Claude Code runs it, as a child process with the payload on stdin.
 *
 * The line is the hook's `systemMessage`. Claude Code's hooks reference
 * (https://code.claude.com/docs/en/hooks.md) says: "To surface a message to
 * the user on any platform, return `systemMessage` in JSON output. Some
 * events discard it or deliver it elsewhere, and each event's section says
 * so." Its `SessionStart` section discards nothing, and names `systemMessage`
 * as the way to tell the person something before the first request. The
 * context the hook hands the model, `additionalContext`, "doesn't appear as a
 * chat message in the interface", so the line is not put there.
 *
 * The hook is started as `test/lock-stand-in.mjs` writes it: the managed
 * setting is looked for in the sandbox, and only the paths a test names are
 * reported as this account's.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, realpathSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { STATE_HOOK, TOOL_PREFIX, recordState } from './helpers/state-server.mjs'
import { lockedHook, settingOf, unlockedHook, writeSetting } from './lock-stand-in.mjs'
import { codeOf } from './root-owned.mjs'

const SESSION = '55555555-6666-4777-8888-999999999999'
const UNTIL = ' Until it is locked, an agent running as you can switch the harness off or change it; "Locking the harness" in the README gives the sudo commands that lock it.'
const CODE = realpathSync(PLUGIN_ROOT)
const NODE = realpathSync(process.execPath)

/** Run the hook `hook` for one event, the way Claude Code does, and return what it printed, parsed, or `null`. */
function started(box, hook, cwd, { event = 'SessionStart', source = 'startup', fields = {} } = {}) {
  const payload = {
    session_id: SESSION,
    transcript_path: join(box.projects, 'project', `${SESSION}.jsonl`),
    cwd,
    hook_event_name: event,
    ...(event === 'SessionStart' ? { source, model: 'claude-test-model-1' } : {}),
    ...fields,
  }
  const run = spawnSync(process.execPath, [hook], { input: JSON.stringify(payload), env: box.env, encoding: 'utf8', cwd: existsSync(cwd) ? cwd : box.root })
  assert.equal(run.status, 0, `the session starts whatever the hook finds; stderr: ${run.stderr}`)
  assert.equal(run.stderr, '', 'the hook writes nothing to stderr')
  return run.stdout === '' ? null : JSON.parse(run.stdout)
}

/** A repository on a task with one recorded decision, so a session started in it is handed its state. */
function taskWithState(box) {
  const repo = box.repo('shop', 'feat/18-lock-probe')
  recordState(box, repo, 'decision', 'Keep the harness in a root-owned folder')
  return repo
}

test('a session that starts with the harness locked is told nothing about the lock, in a repository or outside one', (t) => {
  const box = sandbox(t)
  const repo = taskWithState(box)
  // The hook every other test starts, and the one that reads the managed setting in the sandbox, with one written there.
  writeSetting(box)
  for (const hook of [lockedHook(), unlockedHook('none')]) {
    const inside = started(box, hook, repo)
    assert.deepEqual(Object.keys(inside), ['hookSpecificOutput'], 'only the state of the task')
    assert.match(inside.hookSpecificOutput.additionalContext, /Keep the harness in a root-owned folder/)
    assert.equal(started(box, hook, box.folder('not-a-repository')), null, 'and nothing at all where there is no task')
  }
  assert.equal(STATE_HOOK, lockedHook(), 'every other test starts the hook of a locked harness')
})

test('a session that starts with no managed setting is told, in one line of its own, that nothing root-owned keeps the harness on, even outside any repository', (t) => {
  const box = sandbox(t)
  const told = started(box, unlockedHook('none'), box.folder('not-a-repository'))
  assert.deepEqual(told, { systemMessage: `The harness is not locked: nothing root-owned keeps it switched on, because ${settingOf(box)} is not there.${UNTIL}` })
})

test('a session whose harness code the account can change is told which path, and still gets the state of its task', (t) => {
  const box = sandbox(t)
  const repo = taskWithState(box)
  writeSetting(box)
  const told = started(box, unlockedHook('code', [join(CODE, 'lib')]), repo)
  assert.deepEqual(Object.keys(told), ['systemMessage', 'hookSpecificOutput'])
  assert.equal(told.systemMessage, `The harness is not locked: its code in ${CODE} can be changed without sudo, because ${join(CODE, 'lib')} is owned by uid ${lstatSync(join(CODE, 'lib')).uid}, not by root.${UNTIL}`)
  assert.match(told.hookSpecificOutput.additionalContext, /Keep the harness in a root-owned folder/, 'the line is said to the person; the state still goes to the model')
  assert.ok(!told.hookSpecificOutput.additionalContext.includes('not locked'), 'and the line is not put into the context')
})

test('a session whose Node.js the account can change is told it is the Node.js', (t) => {
  const box = sandbox(t)
  writeSetting(box)
  const told = started(box, unlockedHook('node', [NODE]), box.folder('not-a-repository'))
  assert.deepEqual(told, { systemMessage: `The harness is not locked: the Node.js that runs it, ${NODE}, can be changed without sudo, because ${NODE} is owned by uid ${lstatSync(NODE).uid}, not by root.${UNTIL}` })
})

test('a session whose harness Claude Code started through a link is told the link, even with every file root\'s', (t) => {
  const box = sandbox(t)
  writeSetting(box)
  const link = join(box.root, 'harness-link')
  symlinkSync(CODE, link)
  const told = started(box, unlockedHook('link', [], join(link, 'hooks', 'state.mjs')), box.folder('not-a-repository'))
  assert.deepEqual(told, { systemMessage: `The harness is not locked: its code in ${link} can be changed without sudo, because ${link} is a link, not a file or folder of its own.${UNTIL}` })
})

test('the state hook Claude Code starts through a link in the plugin\'s path names that link: the path it was started from is the one checked', (t) => {
  // The real hook, not the stand-in: what it was started from reaches the check only through the hook's own script.
  const box = sandbox(t)
  const link = join(box.root, 'harness-link')
  symlinkSync(CODE, link)
  const payload = { session_id: SESSION, transcript_path: join(box.projects, 'project', `${SESSION}.jsonl`), cwd: box.folder('not-a-repository'), hook_event_name: 'SessionStart', source: 'startup', model: 'claude-test-model-1' }
  const run = spawnSync('/bin/sh', [join(link, 'runtime', 'run'), join(link, 'hooks', 'state.mjs')], { input: JSON.stringify(payload), env: box.env, encoding: 'utf8', cwd: box.root })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stderr, '')
  assert.deepEqual(JSON.parse(run.stdout), { systemMessage: `The harness is not locked: its code in ${link} can be changed without sudo, because ${link} is a link, not a file or folder of its own.${UNTIL}` })
})

test('a managed setting that does not switch the harness on, or that others can write, is named', (t) => {
  const box = sandbox(t)
  const file = writeSetting(box, { enabledPlugins: { 'harness@claude-skills': true } })
  const hook = unlockedHook('none')
  assert.equal(started(box, hook, box.root).systemMessage, `The harness is not locked: ${file} does not set "enabledPlugins": {"harness@harness-managed": true}, so nothing root-owned keeps it switched on.${UNTIL}`)
  writeSetting(box)
  chmodSync(file, 0o666)
  assert.equal(started(box, hook, box.root).systemMessage, `The harness is not locked: the managed setting that keeps it switched on, ${file}, can be changed without sudo, because ${file} can be written by its group or by others (mode 666).${UNTIL}`)
})

test('the line is said however the session started: new, resumed, cleared, compacted or forked', (t) => {
  const box = sandbox(t)
  for (const source of ['startup', 'resume', 'clear', 'compact', 'fork']) {
    assert.match(started(box, unlockedHook('none'), box.root, { source })?.systemMessage ?? '', /^The harness is not locked: /, source)
  }
})

test('the line is said when a session starts and at no other time: not when a subagent starts, and not before a call', (t) => {
  const box = sandbox(t)
  const repo = taskWithState(box)
  const hook = unlockedHook('none')
  assert.equal(started(box, hook, repo, { event: 'SubagentStart', fields: { agent_id: 'agent-1', agent_type: 'general-purpose' } }), null, 'a subagent with no brief line is handed nothing')
  const call = (tool_name, tool_input, tool_use_id) => started(box, hook, repo, { event: 'PreToolUse', fields: { tool_name, tool_input, tool_use_id } })
  assert.equal(call('Agent', { prompt: 'Look around', subagent_type: 'general-purpose' }, 'toolu_agent'), null)
  assert.equal(call(`${TOOL_PREFIX}show`, {}, 'toolu_show'), null)
})

test('Claude Code starts the state hook with the one fixed place of the managed setting: the script is the hook, the path, and one call', async () => {
  assert.deepEqual(codeOf(join(PLUGIN_ROOT, 'hooks', 'state.mjs')), ["import { stateHook } from '../lib/state-hook.mjs'", "import { DROP_IN_FILE } from '../lib/lock.mjs'", 'stateHook(DROP_IN_FILE)'])
  const { DROP_IN_FILE, dropInFile } = await import('../lib/lock.mjs')
  assert.equal(DROP_IN_FILE, dropInFile(process.platform))
})
