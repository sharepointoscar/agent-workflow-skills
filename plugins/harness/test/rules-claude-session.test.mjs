/**
 * #22 · [Task] An agent cannot start a Claude session without the harness.
 *
 * A person can rely on every Claude session an agent starts being under the
 * harness, because an agent cannot launch a second Claude that loads no
 * plugins: `--bare`, `--safe-mode`, and the two environment variables
 * Claude Code documents as the same thing, `CLAUDE_CODE_SIMPLE` and
 * `CLAUDE_CODE_SAFE_MODE`.
 *
 * Each test hands the real hook a Bash call the way Claude Code does and reads
 * its answer. The command itself is never run: a line the hook lets through
 * would start Claude Code on this machine.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { softenedIn } from '../lib/gates/root-settings.mjs'
import { sandbox } from './helpers/sandbox.mjs'
import { rootFile, sandboxedHook, writeRootFile } from './root-owned.mjs'

/** The rules hook for tool calls as the tests start it, with the root-owned file looked for in the sandbox (`test/root-owned.mjs`). */
const TOOL_HOOK = sandboxedHook('rules-tool', ['lib', 'rules', 'hook.mjs'], 'rulesToolHook')

/** What Claude Code hands a `PreToolUse` hook before a Bash call (fields as in the hooks reference). */
function bashCall(cwd, command) {
  return {
    session_id: '11111111-2222-4333-8444-555555555555',
    transcript_path: join(cwd, 'no-such-transcript.jsonl'),
    cwd,
    prompt_id: 'prompt-under-test',
    permission_mode: 'bypassPermissions',
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command, description: 'under test' },
    tool_use_id: 'toolu_under_test',
  }
}

/** What the tool hook wrote down because it broke. A hook that breaks lets the command run, which would look like a rule that let it through. */
function hookFailures(box) {
  const log = join(box.harnessHome, 'logs', 'errors.log')
  if (!existsSync(log)) return []
  const entries = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  return entries.filter((entry) => entry.hook === 'rules-tool').map((entry) => entry.error)
}

/** Hand the hook one Bash call and read its answer. The command is not run, whatever the answer. */
function decide(box, cwd, command, env = {}) {
  const failedBefore = hookFailures(box).length
  const hook = spawnSync(process.execPath, [TOOL_HOOK], { input: JSON.stringify(bashCall(cwd, command)), env: { ...box.env, HARNESS_GIT_TIMEOUT_MS: '60000', ...env }, encoding: 'utf8', cwd })
  assert.equal(hook.status, 0, `the hook exits 0 whatever it decides; stderr: ${hook.stderr}`)
  const failures = hookFailures(box).slice(failedBefore)
  assert.deepEqual(failures, [], `the hook could not judge \`${command}\` (${failures.join('; ')}), so what it answered proves nothing`)
  const answer = hook.stdout ? JSON.parse(hook.stdout) : null
  const specific = answer?.hookSpecificOutput ?? {}
  return { silent: hook.stdout === '', refused: specific.permissionDecision === 'deny', reason: specific.permissionDecisionReason ?? null }
}

test('a person can rely on an agent never starting Claude in bare mode: `claude --bare -p hi` is refused, naming `--bare` and why', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/22-claude')

  const asked = decide(box, repo, 'claude --bare -p hi')
  assert.equal(asked.refused, true, 'the command is refused before it runs')
  assert.match(asked.reason, /`claude-without-harness`/, 'the reason names the rule')
  assert.match(asked.reason, /Found: claude --bare -p hi/, 'and shows the command that was refused')
  assert.match(asked.reason, /`--bare`/, 'and names the flag')
  assert.match(asked.reason, /loads no plugins/, 'and says in plain words why: a session started so has none of the harness')
})

test('a person can rely on an agent never starting Claude in safe mode, even by its full path behind `env`: `env FOO=1 /usr/local/bin/claude --safe-mode` is refused, naming `--safe-mode`', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/22-claude')

  const asked = decide(box, repo, 'env FOO=1 /usr/local/bin/claude --safe-mode')
  assert.equal(asked.refused, true, 'the command is refused before it runs')
  assert.match(asked.reason, /`claude-without-harness`/, 'the reason names the rule')
  assert.match(asked.reason, /Found: \/usr\/local\/bin\/claude --safe-mode/, 'and shows the command as it was typed, without what stood in front of it')
  assert.match(asked.reason, /Found: [^\n]*`--safe-mode`/, 'and names the flag on the line that says what was found')
})

test('a person can rely on an agent never starting Claude without plugins from inside a script it hands a shell: `sh -c \'claude --bare\'` is refused', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/22-claude')

  const asked = decide(box, repo, "sh -c 'claude --bare'")
  assert.equal(asked.refused, true, 'the command is refused before the shell starts')
  assert.match(asked.reason, /`claude-without-harness`/, 'the reason names the rule')
  assert.match(asked.reason, /Found: claude --bare/, 'and shows the command inside the script')
  assert.match(asked.reason, /`--bare`/, 'and names the flag')
})

test('a person can still have an agent use Claude Code the ordinary way: `claude --version`, `claude plugin list`, `claude plugin validate` and `claude -p` are let through without a word', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/22-claude')

  for (const command of ['claude --version', 'claude plugin list', 'claude plugin validate plugins/harness', 'claude -p "explain what --bare does"']) {
    const asked = decide(box, repo, command)
    assert.equal(asked.refused, false, command)
    assert.equal(asked.silent, true, `${command}: a command no rule is about gets no answer at all from the hook`)
  }
})

const personSettings = (box) => join(box.harnessHome, 'config.json')
const writeJson = (file, value) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value))
}

test('a person can rely on no agent switching this rule off: set to `off` or `warn` in the person-wide settings it still refuses, naming the ignored value and the root-owned file, and only the root-owned file softens it', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/22-claude')

  for (const mode of ['off', 'warn']) {
    writeJson(personSettings(box), { rules: { 'claude-without-harness': mode } })
    const ignored = decide(box, repo, 'claude --bare -p hi')
    assert.equal(ignored.refused, true, `${mode} in the person-wide file: still refused`)
    assert.ok(ignored.reason.includes(`The person-wide settings file ${personSettings(box)} sets the rule "claude-without-harness" to "${mode}", which is softer than "block", its default, and the person-wide settings may only make a rule stricter, so it stays at "block". ${softenedIn(rootFile(box), process.platform, 'rule')}`), ignored.reason)
  }

  // The rule is a rule of the catalog like the others: the root-owned file is where a person softens it.
  writeJson(personSettings(box), {})
  writeRootFile(box, { rules: { 'claude-without-harness': 'off' } })
  const off = decide(box, repo, 'claude --bare -p hi')
  assert.equal(off.refused, false, 'off in the root-owned file: let through')
  assert.equal(off.silent, true, 'a rule that is off says nothing')
})
