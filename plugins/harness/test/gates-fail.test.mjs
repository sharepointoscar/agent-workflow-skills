/**
 * #11 · [Task] Merge, close, destroy and pull requests wait for approval; pushes to main are refused.
 *
 * Which way the gates fail. They are an authorization check, so a command a
 * gate has recognised is never let through because the check broke: it is
 * held for a person. A command no gate is about is never held up by a fault:
 * it runs, and the fault is one line in the harness error log.
 *
 * The real hook and real git, made slow by a wrapper that waits and then
 * runs the real git; nothing mocked.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SANDBOXED_GATES_HOOK } from './gates-root-owned.mjs'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

/** The hook itself, with the root-owned settings file looked for in the sandbox: see `gates-sandboxed-hook.mjs`. */
const GATES_HOOK = SANDBOXED_GATES_HOOK

function decide(box, cwd, command, env = {}) {
  const payload = { session_id: 's', cwd, hook_event_name: 'PreToolUse', permission_mode: 'bypassPermissions', tool_name: 'Bash', tool_input: { command } }
  const run = spawnSync(process.execPath, [GATES_HOOK], { input: JSON.stringify(payload), env: { ...box.env, ...env }, encoding: 'utf8', cwd })
  assert.equal(run.status, 0, `the hook exits 0 whatever happens, so it never traps a turn; stderr: ${run.stderr}`)
  const specific = run.stdout ? JSON.parse(run.stdout).hookSpecificOutput : {}
  return { silent: run.stdout === '', refused: specific.permissionDecision === 'deny', held: specific.permissionDecision === 'ask', reason: specific.permissionDecisionReason ?? null }
}

const errorLog = (box) => (existsSync(join(box.harnessHome, 'logs', 'errors.log')) ? readFileSync(join(box.harnessHome, 'logs', 'errors.log'), 'utf8') : '')

test('when git gives no answer, a command a gate has recognised is held for a person and never let through, and a command no gate is about just runs', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')
  box.slowGit(600)
  const stalled = { HARNESS_GIT_TIMEOUT_MS: '100' }

  // Each of these needs git to be judged: where a push lands, which branch a reset rewinds.
  for (const command of ['git push origin main', 'git push', 'git push origin feat/x', 'git reset --hard HEAD~1']) {
    const held = decide(box, repo, command, stalled)
    assert.equal(held.held, true, `${command}: held`)
    assert.equal(held.silent, false, `${command}: never let through unasked`)
    assert.match(held.reason, /Could not be judged: /, command)
    assert.match(held.reason, /holds the command for a person rather than let it through/, command)
  }

  // These are known from the words alone. The settings cannot be read without git, so each gate is as it ships.
  for (const [command, gate] of [['gh pr merge 1', /`pr-merge`/], ['gh issue close 1', /`issue-close`/], ['gh pr create --fill', /`pr-create`/], ['terraform destroy', /`terraform-destroy`/], ['kubectl delete ns shop', /`kubectl-delete-namespace`/], ['git push --force origin feat/x', /`force-push`/]]) {
    const held = decide(box, repo, command, stalled)
    assert.equal(held.held, true, command)
    assert.match(held.reason, gate, command)
    assert.match(held.reason, /The harness settings could not be read .* so every gate is as it ships/, command)
  }

  // No gate is about these. They are not held up, and what went wrong is in the log.
  for (const command of ['ls -la', 'npm test', 'gh pr view 1', 'git status']) {
    assert.equal(decide(box, repo, command, stalled).silent, true, command)
  }
  assert.match(errorLog(box), /"hook":"gates"/, 'the fault is in the harness error log')
  assert.match(errorLog(box), /git rev-parse did not answer within 100 ms/, 'and says that git did not answer')
})

test('a fault in working out the answer for a command a gate has recognised holds the command for a person', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')
  // The answer is put together from findings. One that names a gate the catalog does not have is a fault in the harness itself.
  const script = `
    import { answerFor } from ${JSON.stringify(join(PLUGIN_ROOT, 'lib', 'gates', 'verdict.mjs'))}
    import { Settings } from ${JSON.stringify(join(PLUGIN_ROOT, 'lib', 'gates', 'settings.mjs'))}
    const finding = { gate: 'a-gate-that-does-not-exist', found: 'gh pr merge 1', dir: ${JSON.stringify(repo)} }
    console.log(JSON.stringify(answerFor([finding], new Settings())))
  `
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: box.env, encoding: 'utf8', cwd: repo })
  assert.equal(run.status, 0, run.stderr)
  const answer = JSON.parse(run.stdout)
  assert.equal(answer.decision, 'ask', 'held, not let through and not refused')
  assert.match(answer.reason, /^Held by the harness for a person's approval\./)
  assert.match(answer.reason, /`a-gate-that-does-not-exist`/)
  assert.match(answer.reason, /held rather than let through/)
  assert.match(errorLog(box), /"hook":"gates"/, 'and the fault is logged')
})
