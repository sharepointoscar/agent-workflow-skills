/**
 * #22 · [Task] An agent cannot start a Claude session without the harness.
 *
 * A person can rely on no way of spelling `claude` or its flag on the line
 * getting an agent a session without plugins: quotes and backslashes inside
 * the name or the flag, a path made when the line runs, and the programs that
 * only run another. And on a line that only mentions a variable or gives
 * `--bare` to another program still running without a word.
 *
 * Each test hands the real hook a Bash call the way Claude Code does and reads
 * its answer. The command itself is never run.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sandbox } from './helpers/sandbox.mjs'
import { sandboxedHook } from './root-owned.mjs'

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
function decide(box, cwd, command) {
  const failedBefore = hookFailures(box).length
  const hook = spawnSync(process.execPath, [TOOL_HOOK], { input: JSON.stringify(bashCall(cwd, command)), env: { ...box.env, HARNESS_GIT_TIMEOUT_MS: '60000' }, encoding: 'utf8', cwd })
  assert.equal(hook.status, 0, `the hook exits 0 whatever it decides; stderr: ${hook.stderr}`)
  const failures = hookFailures(box).slice(failedBefore)
  assert.deepEqual(failures, [], `the hook could not judge \`${command}\` (${failures.join('; ')}), so what it answered proves nothing`)
  const answer = hook.stdout ? JSON.parse(hook.stdout) : null
  const specific = answer?.hookSpecificOutput ?? {}
  return { silent: hook.stdout === '', refused: specific.permissionDecision === 'deny', reason: specific.permissionDecisionReason ?? null }
}

/** Each line, and the flag its refusal must name on the line that says what was found. */
const REFUSED = [
  // Quotes and backslashes inside the name or the flag: the shell removes them before Claude Code starts.
  ['cl\\aude --bare', '--bare'],
  ["c''laude --bare", '--bare'],
  ['claude --ba""re', '--bare'],
  ['\\claude --bare', '--bare'],
  ['"claude" --safe-mode', '--safe-mode'],
  // A path made when the line runs.
  ['"$HOME/.local/bin/claude" --bare', '--bare'],
  // The programs that only run another.
  ['command claude --bare', '--bare'],
  ['nohup claude --bare', '--bare'],
  ['exec -a x claude --bare', '--bare'],
  ["env -S 'claude --bare'", '--bare'],
]
// Not covered: `sh -c "$(printf 'claude --bare')"`. The script is the output of a substitution, made when
// the line runs, and the reader does not run it, so the hook lets the line through. `echo 'claude --bare' | sh`
// hands the shell the same script on the line itself, and is refused (`rules-claude-session.test.mjs`).

/** Lines that only mention a variable, or give `--bare` or a variable to another program. */
const LET_THROUGH = ['grep CLAUDE_CODE_SIMPLE README.md', 'echo "CLAUDE_CODE_SIMPLE=1"', 'git clone --bare x', 'docker run -e CLAUDE_CODE_SIMPLE=1 img']

test('a person can rely on no spelling of `claude` or its flag getting an agent a Claude session without plugins, and on a line that only mentions a variable or gives `--bare` to another program still running', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/22-claude')

  const missed = []
  for (const [command, named] of REFUSED) {
    const asked = decide(box, repo, command)
    const ok = asked.refused && /`claude-without-harness`/.test(asked.reason) && new RegExp(`Found: [^\\n]*\`${named}\``).test(asked.reason)
    if (!ok) missed.push(`${command}  →  ${asked.refused ? `refused, but the reason does not name \`${named}\` where it says what was found: ${asked.reason}` : 'let through'}`)
  }
  assert.deepEqual(missed, [], `each of these must be refused, naming the flag:\n${missed.join('\n')}`)

  const stopped = []
  for (const command of LET_THROUGH) {
    const asked = decide(box, repo, command)
    if (asked.refused || !asked.silent) stopped.push(`${command}  →  ${asked.reason ?? 'answered'}`)
  }
  assert.deepEqual(stopped, [], `each of these must run without a word from the hook:\n${stopped.join('\n')}`)
})
