/**
 * #10 · [Task] A new session inherits the state of the task, not a retelling:
 * a person who opens a new session on a task in progress finds the agent
 * already knows the step, decisions, failures and pending approvals.
 *
 * The helpers the tests of that task are built on. Settled by the
 * orchestrator at the default, 2026-11-11: a hook run by a test has a time
 * limit, and a test leaves nothing in the system temp folder.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { sandbox } from './helpers/sandbox.mjs'
import * as stateServer from './helpers/state-server.mjs'

const { SESSION, preToolUsePayload, runHook } = stateServer

test('a person running the tests is never left waiting on a hook that does not end: it is stopped at its time limit', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  // A hook that stays eight seconds and does not stop when asked to.
  const stuck = join(box.root, 'stuck-hook.mjs')
  writeFileSync(stuck, "process.on('SIGTERM', () => {})\nsetTimeout(() => {}, 8000)\n")
  const payload = preToolUsePayload({ cwd: repo, tool: 'Bash', args: { command: 'true' }, toolUseId: 'toolu_stuck', sessionId: SESSION, transcriptPath: join(box.projects, 'project', `${SESSION}.jsonl`) })

  const started = Date.now()
  const run = runHook(box, payload, { hook: stuck, timeLimitMs: 1000 })
  const took = Date.now() - started

  assert.ok(took < 6000, `the hook was stopped after ${took} ms, not left to run its eight seconds`)
  assert.equal(run.error?.code, 'ETIMEDOUT', 'and the run says it ran out of time')
  assert.ok(Number.isInteger(stateServer.HOOK_TIME_LIMIT_MS) && stateServer.HOOK_TIME_LIMIT_MS > 0, 'a hook run with no limit of its own has the default one')
  // And it is run under that one: what `runHook` hands the child process when no limit is given.
  const byDefault = stateServer.hookRunOptions(box, payload)
  assert.equal(byDefault.timeout, stateServer.HOOK_TIME_LIMIT_MS, 'with no limit given, the hook is run under the default one')
  assert.equal(byDefault.killSignal, 'SIGKILL', 'and is ended with a signal it cannot ignore')
  assert.equal(stateServer.hookRunOptions(box, payload, { timeLimitMs: 1000 }).timeout, 1000, 'a limit that is given is the one used')
})

test('a person running the tests finds nothing of them in the system temp folder: every child process of a test is given a temp folder inside its sandbox', (t) => {
  const box = sandbox(t)

  assert.equal(typeof box.env.TMPDIR, 'string', 'the sandbox names a temp folder for its child processes')
  assert.ok(box.env.TMPDIR.startsWith(box.root + sep), `${box.env.TMPDIR} is inside the sandbox ${box.root}`)
  assert.ok(existsSync(box.env.TMPDIR) && statSync(box.env.TMPDIR).isDirectory(), 'and it is there')

  const child = spawnSync(process.execPath, ['-e', "process.stdout.write(require('node:os').tmpdir())"], { env: box.env, encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
  assert.equal(realpathSync(child.stdout), realpathSync(box.env.TMPDIR), 'a child process takes that folder for its temp folder')
})
