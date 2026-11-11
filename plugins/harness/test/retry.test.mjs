/**
 * #9 · [Task] The same failing command is stopped after three attempts.
 *
 * An agent that keeps failing the same way is stopped and sent to a person,
 * instead of trying the same thing again until the session is used up.
 *
 * Each test drives the real hook script the way Claude Code does, with the
 * fields seen live on 2.1.311: the hook is asked before a Bash call, the
 * command is run for real unless the hook refused it, and the hook is then
 * told how the command ended, as a failure when it exited non-zero and as a
 * success otherwise.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

const RETRY_HOOK = join(PLUGIN_ROOT, 'hooks', 'retry.mjs')
const SESSION = '11111111-2222-4333-8444-555555555555'
let calls = 0

/**
 * A session as Claude Code runs one. `bash(command)` asks for a command the
 * way an agent does and says what became of it: `refused` with the `reason`
 * the agent reads, or `ran` with the real process result. `rewrite` stands in
 * for another plugin's hook that changes the command before it runs: the hook
 * under test is asked about the command as typed and told about it as it ran,
 * which is what Claude Code does.
 */
function claude(box, cwd, { sessionId = SESSION, agentId = null, rewrite = (command) => command } = {}) {
  const tell = (event, command, toolUseId, at, more = {}) => {
    const payload = {
      session_id: sessionId,
      transcript_path: join(box.projects, 'project', `${sessionId}.jsonl`),
      cwd: at,
      prompt_id: 'prompt-under-test',
      permission_mode: 'bypassPermissions',
      effort: { level: 'medium' },
      ...(agentId ? { agent_id: agentId, agent_type: 'general-purpose' } : {}),
      hook_event_name: event,
      tool_name: 'Bash',
      tool_input: { command, description: 'under test' },
      tool_use_id: toolUseId,
      ...more,
    }
    const hook = spawnSync(process.execPath, [RETRY_HOOK], { input: JSON.stringify(payload), env: box.env, encoding: 'utf8', cwd: at })
    assert.equal(hook.status, 0, `the hook exits 0 whatever it decides; stderr: ${hook.stderr}`)
    return hook.stdout
  }

  return {
    bash(command, { in: at = cwd } = {}) {
      const toolUseId = `toolu_under_test_${++calls}`
      const answer = tell('PreToolUse', command, toolUseId, at)
      const decision = answer ? JSON.parse(answer).hookSpecificOutput : null
      if (decision?.permissionDecision === 'deny') return { refused: true, reason: decision.permissionDecisionReason, ran: null }
      assert.equal(answer, '', 'a command that is let through gets no answer at all from the hook')

      const line = rewrite(command)
      const started = Date.now()
      const ran = spawnSync('/bin/sh', ['-c', line], { cwd: at, env: box.env, encoding: 'utf8' })
      const duration_ms = Date.now() - started
      const said =
        ran.status === 0
          ? tell('PostToolUse', line, toolUseId, at, { tool_response: { stdout: ran.stdout, stderr: ran.stderr, interrupted: false, isImage: false, noOutputExpected: false }, duration_ms })
          : tell('PostToolUseFailure', line, toolUseId, at, { error: `Exit code ${ran.status}\n${ran.stderr.trim()}`, is_interrupt: false, duration_ms })
      assert.equal(said, '', 'the hook only records how a command ended: it prints nothing')
      return { refused: false, reason: null, ran }
    },
  }
}

/** Ask for `command` `times` times and require that each attempt ran and failed. */
function failing(session, command, times, options) {
  for (let attempt = 1; attempt <= times; attempt += 1) {
    const tried = session.bash(command, options)
    assert.equal(tried.refused, false, `attempt ${attempt} at \`${command}\` runs`)
    assert.notEqual(tried.ran.status, 0, `attempt ${attempt} at \`${command}\` fails`)
  }
}

test('an agent whose `ls /nonexistent` failed three times is refused a fourth identical attempt, and is told three attempts failed', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = claude(box, repo)

  failing(session, 'ls /nonexistent', 3)

  const fourth = session.bash('ls /nonexistent')
  assert.equal(fourth.refused, true, 'the fourth identical attempt is refused')
  assert.equal(fourth.ran, null, 'a refused command is never run')
  assert.match(fourth.reason, /^Refused by the harness: this command was not run\./)
  assert.match(fourth.reason, /3 identical attempts at this command have failed/, `the reason says three attempts failed: ${fourth.reason}`)
  assert.match(fourth.reason, /the limit is 3/)
  assert.ok(fourth.reason.includes('Command: ls /nonexistent'), 'the reason quotes the command')
  assert.match(fourth.reason, /Last error: Exit code \d+ .*No such file or directory/, 'the reason quotes the last error, on one line')
  assert.match(fourth.reason, /change approach/, 'the reason says to change approach')
  assert.match(fourth.reason, /escalate to a person/, 'or to escalate to a person')

  const fifth = session.bash('ls /nonexistent')
  assert.equal(fifth.refused, true, 'and every identical attempt after it')
  assert.equal(fifth.reason, fourth.reason, 'a refused attempt is not a failure: the count stays at three')
})

test('a different failing command still runs after the first is stopped, and is counted on its own', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = claude(box, repo)

  failing(session, 'ls /nonexistent', 3)
  assert.equal(session.bash('ls /nonexistent').refused, true, 'the first command is stopped')

  failing(session, 'cat /nonexistent', 3)
  const fourth = session.bash('cat /nonexistent')
  assert.equal(fourth.refused, true, 'the other command is stopped after three failures of its own')
  assert.ok(fourth.reason.includes('Command: cat /nonexistent'), `the reason quotes the command it is about: ${fourth.reason}`)
  assert.match(fourth.reason, /3 identical attempts at this command have failed/, 'its count is its own three, not six')
  assert.ok(!fourth.reason.includes('ls /nonexistent'), 'and says nothing of the other command')

  assert.equal(session.bash('ls /nonexistent').refused, true, 'the first command is still stopped')
})

test('a new session starts at zero: a command another session was stopped on runs again, three times', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const earlier = claude(box, repo, { sessionId: 'aaaaaaaa-0000-4000-8000-000000000001' })
  const later = claude(box, repo, { sessionId: 'bbbbbbbb-0000-4000-8000-000000000002' })

  failing(earlier, 'ls /nonexistent', 3)
  assert.equal(earlier.bash('ls /nonexistent').refused, true, 'the earlier session is stopped')

  failing(later, 'ls /nonexistent', 3)
  const fourth = later.bash('ls /nonexistent')
  assert.equal(fourth.refused, true, 'the new session is stopped after three failures of its own')
  assert.match(fourth.reason, /3 identical attempts at this command have failed/, 'its count is its own three, not six')

  assert.equal(earlier.bash('ls /nonexistent').refused, true, 'and the earlier session is still stopped')
})

test('a command that succeeds starts its count again: after a success it takes three new failures to be stopped', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = claude(box, repo)

  failing(session, 'ls made-later', 2)
  assert.equal(session.bash('mkdir made-later').ran.status, 0)
  const worked = session.bash('ls made-later')
  assert.equal(worked.refused, false)
  assert.equal(worked.ran.status, 0, 'the command succeeds once the folder is there')
  assert.equal(session.bash('rmdir made-later').ran.status, 0)

  // Without the reset the count would stand at two, and the second of these would be refused.
  failing(session, 'ls made-later', 3)
  const next = session.bash('ls made-later')
  assert.equal(next.refused, true, 'three failures after the success stop it again')
  assert.match(next.reason, /3 identical attempts at this command have failed/, `the count restarted, so it says three and not five: ${next.reason}`)

  assert.equal(session.bash('true').ran.status, 0, 'another command succeeds')
  assert.equal(session.bash('ls made-later').refused, true, "and that is not this command's success: it stays stopped")
})

test('the same command typed with different spacing is the same command, and spacing inside quotes is part of the command', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = claude(box, repo)

  for (const typed of ['ls /nonexistent', 'ls    /nonexistent', '  ls\t/nonexistent  ']) {
    const tried = session.bash(typed)
    assert.equal(tried.refused, false, JSON.stringify(typed))
    assert.notEqual(tried.ran.status, 0, JSON.stringify(typed))
  }
  const fourth = session.bash('ls  /nonexistent ')
  assert.equal(fourth.refused, true, 'three failures, however they were spaced, stop the fourth')
  assert.match(fourth.reason, /3 identical attempts at this command have failed/)

  failing(session, 'ls "/nonexistent a"', 3)
  assert.equal(session.bash('ls "/nonexistent a"').refused, true)
  const other = session.bash('ls "/nonexistent  a"')
  assert.equal(other.refused, false, 'two spaces inside the quotes name another file, so this is another command')
})

test('a command another hook rewrites before it runs is counted as it ran, and recognised the next time it is typed', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  // A wrapper that runs its arguments, and a hook that puts it in front of
  // `ls` wherever `ls` starts a command: what rtk does to a Bash call.
  writeFileSync(join(box.bin, 'rtk'), '#!/bin/sh\nexec "$@"\n', { mode: 0o755 })
  const rewrite = (command) => command.replace(/(^|&& )ls /g, '$1rtk ls ')
  const session = claude(box, repo, { rewrite })

  failing(session, 'ls /nonexistent', 3)
  const fourth = session.bash('ls /nonexistent')
  assert.equal(fourth.refused, true, 'the hook is asked about `ls /nonexistent` and was told `rtk ls /nonexistent` failed: they are one command')
  assert.match(fourth.reason, /3 identical attempts at this command have failed/)
  assert.ok(fourth.reason.includes('Command: ls /nonexistent\n'), `the reason quotes the command as the agent typed it: ${fourth.reason}`)
  assert.ok(fourth.reason.includes('Ran as: rtk ls /nonexistent\n'), 'and as it ran')
  assert.equal(session.bash('rtk ls /nonexistent').refused, true, 'typed with the wrapper already on it, it is the same command as it arrives')

  failing(session, 'cd . && ls /nonexistent', 3)
  assert.equal(session.bash('cd . && ls /nonexistent').refused, true, 'a rewrite in the middle of a line is followed too')

  failing(session, 'ls made-later', 2)
  assert.equal(session.bash('mkdir made-later').ran.status, 0)
  assert.equal(session.bash('ls made-later').ran.status, 0, 'the rewritten command succeeds')
  assert.equal(session.bash('rmdir made-later').ran.status, 0)
  failing(session, 'ls made-later', 3)
  assert.equal(session.bash('ls made-later').refused, true, 'and its success had started the count again')
})

test('the same command line in another directory is another command, with a count of its own', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const [api, web] = ['api', 'web'].map((name) => join(repo, name))
  for (const dir of [api, web]) mkdirSync(dir)
  const session = claude(box, repo)

  failing(session, 'ls missing', 3, { in: api })
  assert.equal(session.bash('ls missing', { in: api }).refused, true, 'stopped where it failed three times')

  failing(session, 'ls missing', 3, { in: web })
  const fourth = session.bash('ls missing', { in: web })
  assert.equal(fourth.refused, true, 'and stopped in the other directory only after three failures there')
  assert.match(fourth.reason, /3 identical attempts at this command have failed/)
})
