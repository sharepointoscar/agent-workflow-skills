/**
 * #11 · [Task] Merge, close, destroy and pull requests wait for approval; pushes to main are refused.
 *
 * That Claude Code is told to run the gates hook, and that what it is told to
 * run works as written: each registered command is started exactly as
 * `hooks/hooks.json` spells it, with only the plugin root filled in. Also
 * what the person sees when the gates and the mechanical rules both have
 * something to say about one command.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { registeredDecision } from './gates-root-owned.mjs'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

const ROOT = '${CLAUDE_PLUGIN_ROOT}'

/** The handlers `hooks/hooks.json` registers for `script`, each with its event and matcher. */
function registered(script) {
  const { hooks } = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8'))
  const found = []
  for (const [event, groups] of Object.entries(hooks)) {
    for (const group of groups) {
      for (const handler of group.hooks) {
        if ((handler.args ?? []).includes(`${ROOT}/hooks/${script}`)) found.push({ event, matcher: group.matcher ?? null, ...handler })
      }
    }
  }
  return found
}

/** Start a handler the way Claude Code does and return its decision and reason. */
function start(handler, box, payload) {
  const args = handler.args.map((arg) => arg.replace(ROOT, PLUGIN_ROOT))
  const done = spawnSync(handler.command, args, { input: JSON.stringify(payload), env: box.env, encoding: 'utf8', cwd: payload.cwd })
  assert.equal(done.status, 0, done.stderr)
  const specific = done.stdout ? JSON.parse(done.stdout).hookSpecificOutput : null
  return { decision: specific?.permissionDecision ?? null, reason: specific?.permissionDecisionReason ?? null }
}

/** Whether Claude Code runs a handler for `tool`: its matcher is a pattern the tool's whole name must fit. */
const runsFor = (handler, tool) => new RegExp(`^(?:${handler.matcher})$`).test(tool)

/**
 * The hook as registered found `gate` and answered as that gate is set on
 * this machine. It reads the machine's own root-owned settings file, which a
 * test can neither move nor write, so what is expected is what that file
 * calls for: the mode the gate ships with wherever there is no such file, and
 * the mode the owner of the machine set where there is one.
 */
function answersFor(answer, gate, why) {
  const expected = registeredDecision(gate)
  assert.equal(answer.decision, expected, why)
  if (expected !== null) assert.match(answer.reason, new RegExp(`\`${gate}\``))
}

const bash = (cwd, command) => ({ session_id: 's', cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, permission_mode: 'bypassPermissions' })

test('Claude Code asks the gates hook before every Bash command, and the hook as registered holds `gh pr merge` and refuses a push to `main`', (t) => {
  const [handler, ...more] = registered('gates.mjs')
  assert.ok(handler, 'the gates hook is registered')
  assert.equal(more.length, 0, 'once')
  assert.equal(handler.event, 'PreToolUse', 'before the call, which is the only place a command can still be stopped')
  assert.equal(runsFor(handler, 'Bash'), true, 'for Bash commands')
  assert.equal(handler.type, 'command')
  assert.deepEqual([handler.command, handler.args[0]], ['/bin/sh', '${CLAUDE_PLUGIN_ROOT}/runtime/run'], 'started by /bin/sh through runtime/run, so the node installed beside it runs the script, and the path stays one argument that no shell re-reads')
  assert.notEqual(handler.async, true, 'a hook that is not waited for cannot hold anything')
  assert.ok(Number.isInteger(handler.timeout) && handler.timeout >= 10, 'it is given time for git to answer')

  const box = sandbox(t)
  const repo = box.repo('shop', 'main')
  answersFor(start(handler, box, bash(repo, 'gh pr merge 1')), 'pr-merge', 'held, as the gate ships')
  answersFor(start(handler, box, bash(repo, 'git push origin main')), 'push-default-branch', 'refused, as the gate ships')
})

test('when a mechanical rule refuses a command a gate would only ask about, the refusal is what Claude Code is handed, alongside the ask', (t) => {
  const [gates] = registered('gates.mjs')
  const [rules] = registered('rules-tool.mjs')
  assert.ok(gates && rules, 'both hooks are registered, each in a group of its own, so both answer the same Bash command')

  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/11-gates')
  const command = 'gh pr merge 1 --squash'
  const fromRules = start(rules, box, bash(repo, command))
  const fromGates = start(gates, box, bash(repo, command))

  // Claude Code takes `deny` before `ask` when hooks disagree, so the person sees a refusal and no prompt.
  assert.equal(fromRules.decision, 'deny', 'the rule about how a pull request is merged refuses the squash')
  assert.match(fromRules.reason, /`pr-squash-or-rebase`/)
  answersFor(fromGates, 'pr-merge', 'the gate asks about the merge itself, and never softens the refusal to a prompt')

  // With the method the rule allows, only the gate has something to say, and the person is asked.
  assert.equal(start(rules, box, bash(repo, 'gh pr merge 1 --merge')).decision, null)
  answersFor(start(gates, box, bash(repo, 'gh pr merge 1 --merge')), 'pr-merge', 'asked')
})

test('Claude Code asks the gates hook before a file is written too, and the hook as registered refuses a Write of the person-wide settings file', (t) => {
  const [handler, ...more] = registered('gates.mjs')
  assert.ok(handler, 'the gates hook is registered')
  assert.equal(more.length, 0, 'once, for every tool it is about')
  for (const tool of ['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']) assert.equal(runsFor(handler, tool), true, `it is started for ${tool}`)
  for (const tool of ['Read', 'Grep', 'Glob', 'Agent', 'WebFetch', 'BashOutput']) assert.equal(runsFor(handler, tool), false, `it is not started for ${tool}, which it has nothing to say about`)

  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')
  const settings = join(box.harnessHome, 'config.json')
  const call = (tool_name, tool_input) => ({ session_id: 's', cwd: repo, hook_event_name: 'PreToolUse', tool_name, tool_input, permission_mode: 'bypassPermissions' })
  const refused = start(handler, box, call('Write', { file_path: settings, content: '{"gates":{"pr-merge":"off"}}' }))
  answersFor(refused, 'harness-settings', 'refused, as the gate ships')
  assert.equal(start(handler, box, call('Write', { file_path: join(repo, 'notes.txt'), content: 'x' })).decision, null, 'and says nothing about any other file')
})

test('a gates hook that cannot start stops the call instead of letting it through, and a gates hook with nothing to say is not a failure: it exits 0 at once and prints nothing', (t) => {
  const entries = registered('gates.mjs')
  assert.ok(entries.length >= 1, 'the gates hook is registered')
  // Claude Code lets a call go ahead when its hook fails to start or runs out of time, unless the entry says otherwise.
  for (const handler of entries) {
    assert.equal(handler.onFailure, 'block', `the gates entry for ${handler.matcher} stops the call when the hook cannot start or does not answer in time`)
    assert.equal(handler.timeout, 30, 'and is given 30 seconds to answer, which is what the README says')
  }
  for (const tool of ['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']) {
    assert.ok(entries.some((handler) => runsFor(handler, tool) && handler.onFailure === 'block'), `no entry lets a ${tool} call through when the hook is broken`)
  }

  // The setting bites only when the hook is broken. With nothing to say, and with input it cannot read, the hook is a success with no answer.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')
  const call = (tool_name, tool_input) => ({ session_id: 's', cwd: repo, hook_event_name: 'PreToolUse', tool_name, tool_input, permission_mode: 'bypassPermissions' })
  const quiet = [
    ['an ungated Bash command', JSON.stringify(bash(repo, 'ls -la'))],
    ['a file written in the repository', JSON.stringify(call('Write', { file_path: join(repo, 'notes.txt'), content: 'x' }))],
    ['an edit in the repository', JSON.stringify(call('Edit', { file_path: join(repo, 'note.txt'), old_string: 'first', new_string: 'second' }))],
    ['a tool it knows nothing of', JSON.stringify(call('SomeOtherTool', { anything: true }))],
    ['input that is not JSON', 'not json'],
    ['no input at all', ''],
  ]
  for (const handler of entries) {
    const args = handler.args.map((arg) => arg.replace(ROOT, PLUGIN_ROOT))
    for (const [what, input] of quiet) {
      const began = Date.now()
      const done = spawnSync(handler.command, args, { input, env: box.env, encoding: 'utf8', cwd: repo })
      const took = Date.now() - began
      assert.equal(done.status, 0, `${what}: exit 0, which Claude Code reads as a hook that worked; stderr: ${done.stderr}`)
      assert.equal(done.stdout, '', `${what}: nothing printed, so there is no answer to parse`)
      assert.equal(done.stderr, '', `${what}: nothing on stderr`)
      assert.ok(took < (handler.timeout * 1000) / 10, `${what}: answered in ${took} ms, a small part of its ${handler.timeout} s`)
    }
  }
})
