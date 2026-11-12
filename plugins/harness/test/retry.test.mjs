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
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { softenedIn } from '../lib/gates/root-settings.mjs'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { codeOf, rootFile, sandboxedHook, writeRootFile } from './root-owned.mjs'

/** The retry hook as the tests start it: the function `hooks/retry.mjs` calls, with the root-owned file looked for in the sandbox (`test/root-owned.mjs`). */
const RETRY_HOOK = sandboxedHook('retry', ['lib', 'retry-hook.mjs'], 'retryHook')
const SESSION = '11111111-2222-4333-8444-555555555555'
let calls = 0

/**
 * A session as Claude Code runs one. `bash(command)` asks for a command the
 * way an agent does and says what became of it: `refused` with the `reason`
 * the agent reads, or `ran` with the real process result. `rewrite` stands in
 * for another plugin's hook that changes the command before it runs: the hook
 * under test is asked about the command as typed and told about it as it ran,
 * which is what Claude Code does. `tell(event, fields)` hands the hook one
 * event as it is and returns what the hook printed.
 */
function claude(box, cwd, { sessionId = SESSION, agentId = null, rewrite = (command) => command } = {}) {
  const tell = (event, fields, at = cwd) => {
    const payload = {
      session_id: sessionId,
      transcript_path: join(box.projects, 'project', `${sessionId}.jsonl`),
      cwd: at,
      prompt_id: 'prompt-under-test',
      permission_mode: 'bypassPermissions',
      effort: { level: 'medium' },
      ...(agentId ? { agent_id: agentId, agent_type: 'general-purpose' } : {}),
      hook_event_name: event,
      ...fields,
    }
    const hook = spawnSync(process.execPath, [RETRY_HOOK], { input: JSON.stringify(payload), env: box.env, encoding: 'utf8', cwd: at })
    assert.equal(hook.status, 0, `the hook exits 0 whatever it decides; stderr: ${hook.stderr}`)
    return hook.stdout
  }

  const call = (command, toolUseId) => ({ tool_name: 'Bash', tool_input: { command, description: 'under test' }, tool_use_id: toolUseId })

  return {
    tell,
    bash(command, { in: at = cwd } = {}) {
      const toolUseId = `toolu_under_test_${++calls}`
      const answer = tell('PreToolUse', call(command, toolUseId), at)
      const decision = answer ? JSON.parse(answer).hookSpecificOutput : null
      if (decision?.permissionDecision === 'deny') return { refused: true, reason: decision.permissionDecisionReason, ran: null }
      assert.equal(answer, '', 'a command that is let through gets no answer at all from the hook')

      const line = rewrite(command)
      const started = Date.now()
      const ran = spawnSync('/bin/sh', ['-c', line], { cwd: at, env: box.env, encoding: 'utf8' })
      const duration_ms = Date.now() - started
      const said =
        ran.status === 0
          ? tell('PostToolUse', { ...call(line, toolUseId), tool_response: { stdout: ran.stdout, stderr: ran.stderr, interrupted: false, isImage: false, noOutputExpected: false }, duration_ms }, at)
          : tell('PostToolUseFailure', { ...call(line, toolUseId), error: `Exit code ${ran.status}\n${ran.stderr.trim()}`, is_interrupt: false, duration_ms }, at)
      assert.equal(said, '', 'the hook only records how a command ended: it prints nothing')
      return { refused: false, reason: null, ran }
    },
  }
}

/** Write a settings file: the person-wide one in the harness home, or a repository's own. */
const settings = (path, content) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
}
const personFile = (box) => join(box.harnessHome, 'config.json')
const repoFile = (repo) => join(repo, '.claude', 'harness.json')

/** Every line of the harness error log, parsed; empty when nothing was logged. */
const logged = (box) => {
  const log = join(box.harnessHome, 'logs', 'errors.log')
  return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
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

test('a person sets the limit in one line of the root-owned file, and raising it there lets a stopped command run again; the person-wide file can lower it and never raise it', (t) => {
  // #17 moved the raise from the person-wide file to the root-owned one: only that file raises the limit (Bear, 2026-11-11).
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = claude(box, repo)
  writeRootFile(box, { retry: { limit: 5 } })

  failing(session, 'ls /nonexistent', 5)
  const sixth = session.bash('ls /nonexistent')
  assert.equal(sixth.refused, true, 'five failures are allowed, and the sixth attempt is refused')
  assert.match(sixth.reason, /5 identical attempts at this command have failed in this session, and the limit is 5/)

  writeRootFile(box, { retry: { limit: 6 } })
  failing(session, 'ls /nonexistent', 1)
  assert.match(session.bash('ls /nonexistent').reason, /6 identical attempts .* the limit is 6/, 'the settings are read each time, so the new limit holds at once')

  settings(personFile(box), { retry: { limit: 2 } })
  const lowered = claude(box, repo, { sessionId: 'cccccccc-0000-4000-8000-000000000003' })
  failing(lowered, 'ls /nonexistent', 2)
  assert.match(lowered.bash('ls /nonexistent').reason, /2 identical attempts .* the limit is 2/, 'a person may lower it as well')

  // The same raise in the person-wide file is ignored, and named with the root-owned file.
  writeRootFile(box, {})
  settings(personFile(box), { retry: { limit: 5 } })
  const raised = claude(box, repo, { sessionId: 'cccccccc-0000-4000-8000-000000000004' })
  failing(raised, 'ls /nonexistent', 3)
  const fourth = raised.bash('ls /nonexistent')
  assert.match(fourth.reason, /3 identical attempts .* the limit is 3/, 'five in the person-wide file raises nothing')
  assert.ok(fourth.reason.includes(`${personFile(box)} sets "retry.limit" to 5. The person-wide settings can lower the limit, and never raise it or switch it off, so the limit stays at 3. ${softenedIn(rootFile(box), process.platform, 'retry')}`), fourth.reason)
})

test('a repository can lower the limit for itself, and can never raise it or switch it off', (t) => {
  const box = sandbox(t)
  const strict = box.repo('strict', 'feat/9-retry')
  const loose = box.repo('loose', 'feat/9-retry')
  const plain = box.repo('plain', 'feat/9-retry')
  settings(repoFile(strict), { retry: { limit: 1 } })
  settings(repoFile(loose), { retry: { limit: 10 } })

  const inStrict = claude(box, strict)
  failing(inStrict, 'ls /nonexistent', 1)
  const second = inStrict.bash('ls /nonexistent')
  assert.equal(second.refused, true, 'the repository asked for one, and one it is')
  assert.match(second.reason, /1 identical attempt at this command has failed in this session, and the limit is 1/)
  assert.doesNotMatch(second.reason, /Tell the person/, 'a setting that was used is nothing to report')

  const inLoose = claude(box, loose)
  failing(inLoose, 'ls /nonexistent', 3)
  const fourth = inLoose.bash('ls /nonexistent')
  assert.equal(fourth.refused, true, 'the repository asked for ten and gets three')
  assert.match(fourth.reason, /3 identical attempts .* the limit is 3/)
  assert.ok(fourth.reason.includes(`${repoFile(loose)} sets "retry.limit" to 10. A repository's settings can lower the limit, and never raise it or switch it off, so the limit stays at 3.`), `the reason says which setting was not used and why: ${fourth.reason}`)
  assert.match(fourth.reason, /Tell the person\./, 'and asks the agent to pass that on')

  settings(repoFile(loose), { retry: { limit: 'off' } })
  const off = inLoose.bash('ls /nonexistent')
  assert.equal(off.refused, true, 'a repository cannot switch the limit off')
  assert.ok(off.reason.includes('sets "retry.limit" to "off". A repository\'s settings can lower the limit'))

  failing(claude(box, plain), 'ls /nonexistent', 3)
  assert.match(claude(box, plain).bash('ls /nonexistent').reason, /the limit is 3/, "another repository does not see either file")

  // Measured against what the root-owned file set, not against the default (#17 moved the five there from the person-wide file).
  writeRootFile(box, { retry: { limit: 5 } })
  settings(repoFile(loose), { retry: { limit: 4 } })
  failing(inLoose, 'ls /nonexistent', 1)
  assert.match(inLoose.bash('ls /nonexistent').reason, /4 identical attempts .* the limit is 4/, 'four is lower than the five the root-owned file set')
  settings(repoFile(loose), { retry: { limit: 6 } })
  failing(inLoose, 'ls /nonexistent', 1)
  const capped = inLoose.bash('ls /nonexistent')
  assert.match(capped.reason, /5 identical attempts .* the limit is 5/, 'six is higher, so five holds')
  assert.match(capped.reason, /so the limit stays at 5\./)

  // Five in the person-wide file is no raise to measure against: the default holds, and both raises are named.
  writeRootFile(box, {})
  settings(personFile(box), { retry: { limit: 5 } })
  const inFresh = claude(box, loose, { sessionId: 'cccccccc-0000-4000-8000-000000000005' })
  failing(inFresh, 'ls /nonexistent', 3)
  const held = inFresh.bash('ls /nonexistent')
  assert.match(held.reason, /3 identical attempts .* the limit is 3/)
  assert.ok(held.reason.includes(`${personFile(box)} sets "retry.limit" to 5. The person-wide settings can lower the limit`), held.reason)
  assert.ok(held.reason.includes(`${repoFile(loose)} sets "retry.limit" to 6. A repository's settings can lower the limit`), held.reason)
})

test('a person can switch the limit off in the root-owned file, and a repository can still set one of its own; switched off in the person-wide file, it still holds', (t) => {
  // #17 moved the switch from the person-wide file to the root-owned one: only that file switches the limit off (Bear, 2026-11-11).
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const careful = box.repo('careful', 'feat/9-retry')
  writeRootFile(box, { retry: { limit: 'off' } })
  settings(repoFile(careful), { retry: { limit: 2 } })

  failing(claude(box, repo), 'ls /nonexistent', 6)

  const inCareful = claude(box, careful)
  failing(inCareful, 'ls /nonexistent', 2)
  assert.match(inCareful.bash('ls /nonexistent').reason, /2 identical attempts .* the limit is 2/, 'a repository may be stricter than the person')

  // The same switch in the person-wide file is ignored, and named with the root-owned file.
  writeRootFile(box, {})
  settings(personFile(box), { retry: { limit: 'off' } })
  const inShop = claude(box, repo, { sessionId: 'cccccccc-0000-4000-8000-000000000006' })
  failing(inShop, 'ls /nonexistent', 3)
  const fourth = inShop.bash('ls /nonexistent')
  assert.equal(fourth.refused, true, 'switched off in the person-wide file, the limit of three still holds')
  assert.ok(fourth.reason.includes(`${personFile(box)} sets "retry.limit" to "off". The person-wide settings can lower the limit, and never raise it or switch it off, so the limit stays at 3. ${softenedIn(rootFile(box), process.platform, 'retry')}`), fourth.reason)
})

test('a limit that cannot be used never loosens anything: the limit that held before still holds, and the refusal says what is wrong', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = claude(box, repo)
  failing(session, 'ls /nonexistent', 3)

  const person = personFile(box)
  for (const value of [0, -1, 2.5, 1e21, 'three', '5', null, true, [4]]) {
    settings(person, { retry: { limit: value } })
    const asked = session.bash('ls /nonexistent')
    assert.equal(asked.refused, true, `${JSON.stringify(value)} is not a limit, so three holds`)
    assert.ok(asked.reason.includes(`${person} sets "retry.limit" to ${JSON.stringify(value)}, which is neither a whole number of 1 or more nor "off", so it was ignored.`), asked.reason)
    assert.match(asked.reason, /never raises the limit or switches it off\. Tell the person\. Settings are read from /)
    assert.ok(asked.reason.includes(`${person} and ${repoFile(repo)}`), 'the reason names the files settings are read from')
  }

  for (const value of ['off', 9, null, []]) {
    settings(person, { retry: value })
    const asked = session.bash('ls /nonexistent')
    assert.equal(asked.refused, true, `"retry": ${JSON.stringify(value)}`)
    assert.ok(asked.reason.includes(`"retry" in ${person} must be an object such as { "limit": 3 }, so it was ignored.`), asked.reason)
  }

  settings(person, { retry: { limt: 9 } })
  const mistyped = session.bash('ls /nonexistent')
  assert.equal(mistyped.refused, true, 'a mistyped key sets nothing')
  assert.ok(mistyped.reason.includes(`${person} has "retry.limt", which is not a setting, so it does nothing. The settings are "retry.limit" and "retry.backstop".`), mistyped.reason)

  settings(person, '{ "retry": { "limit": "off" }')
  const broken = session.bash('ls /nonexistent')
  assert.equal(broken.refused, true, 'a settings file that is not JSON switches nothing off')
  assert.match(broken.reason, /is not valid JSON/)

  // In a repository's file too, and there the root-owned file's limit is what holds (#17 moved the four there from the person-wide file).
  settings(person, {})
  writeRootFile(box, { retry: { limit: 4 } })
  settings(repoFile(repo), { retry: { limit: 0 } })
  failing(session, 'ls /nonexistent', 1)
  const fifth = session.bash('ls /nonexistent')
  assert.match(fifth.reason, /4 identical attempts .* the limit is 4/)
  assert.ok(fifth.reason.includes(`${repoFile(repo)} sets "retry.limit" to 0, which is neither a whole number of 1 or more nor "off", so it was ignored.`), fifth.reason)

  assert.ok(logged(box).some((entry) => entry.hook === 'retry' && entry.error.includes('"retry.limt"')), 'what was wrong is in the error log as well')
})

test('a tool that is not Bash is left alone: a read that fails the same way three times is not counted, and the fourth is not refused', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = claude(box, repo)
  const read = (n) => ({ tool_name: 'Read', tool_input: { file_path: '/nonexistent/file.txt' }, tool_use_id: `toolu_read_${n}` })

  for (const n of [1, 2, 3, 4]) {
    assert.equal(session.tell('PreToolUse', read(n)), '', `read ${n} is not refused`)
    assert.equal(session.tell('PostToolUseFailure', { ...read(n), error: 'File does not exist.', is_interrupt: false, duration_ms: 4 }), '')
  }
  assert.deepEqual(box.files(), [], 'nothing was counted: the harness home holds no file at all')
})

test('a command that was interrupted did not fail: an interruption is not counted', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = claude(box, repo)
  // `is_interrupt` is the field the hooks reference gives for a failure that
  // reached Claude Code as an abort; it was not provoked live.
  const call = (n) => ({ tool_name: 'Bash', tool_input: { command: 'ls /nonexistent' }, tool_use_id: `toolu_interrupted_${n}` })

  for (const n of [1, 2, 3]) {
    assert.equal(session.tell('PreToolUse', call(n)), '')
    assert.equal(session.tell('PostToolUseFailure', { ...call(n), error: 'The command was interrupted.', is_interrupt: true, duration_ms: 900 }), '')
  }

  failing(session, 'ls /nonexistent', 3)
  const next = session.bash('ls /nonexistent')
  assert.equal(next.refused, true)
  assert.match(next.reason, /3 identical attempts at this command have failed/, 'only the three real failures were counted')
})

test('a retry hook that cannot do its work lets the command run, and says why in the error log', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = claude(box, repo)
  mkdirSync(box.harnessHome, { recursive: true })
  writeFileSync(join(box.harnessHome, 'retry'), 'a file where the folder of counts should be\n')

  // Bear, 2026-11-11: a home the hook cannot write in is said once per session, in a message for the person, and the command still runs.
  const temp = join(box.root, 'tmp')
  mkdirSync(temp)
  box.env.TMPDIR = temp // where the hook remembers that it said so, kept inside the sandbox
  const told = session.tell('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'toolu_first' })
  assert.deepEqual(Object.keys(told ? JSON.parse(told) : {}), ['systemMessage'], 'the first call of the session tells the person, and decides nothing')
  assert.match(JSON.parse(told).systemMessage, /cannot write in its home/)

  // `bash` requires of every hook run that it exits 0 and, unless it refuses, prints nothing.
  failing(session, 'ls /nonexistent', 5)
  const log = logged(box)
  assert.ok(log.length >= 5, 'each time it could not count, it said so')
  assert.ok(log.every((entry) => entry.hook === 'retry'), JSON.stringify(log[0]))

  const before = log.length
  const inputs = ['this is not JSON', '[]', JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls /nonexistent' }, cwd: repo })]
  for (const input of inputs) {
    const hook = spawnSync(process.execPath, [RETRY_HOOK], { input, env: box.env, encoding: 'utf8', cwd: repo })
    assert.equal(hook.status, 0, input)
    assert.equal(hook.stdout, '', input)
  }
  assert.equal(logged(box).length, before + inputs.length, 'input that is not an event, or names no session, is logged and let through')

  for (const tool_input of [{}, { command: '' }, { command: '   ' }, { command: 42 }]) {
    assert.equal(session.tell('PreToolUse', { tool_name: 'Bash', tool_input, tool_use_id: 'toolu_no_command' }), '', JSON.stringify(tool_input))
  }
  assert.equal(logged(box).length, before + inputs.length, 'a Bash call with no command line is nothing to count and nothing to log')
})

test('an agent fixing a failing check is not stopped while every run fails with a different error, and is stopped once the same error has come back three times in a row', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = claude(box, repo)
  /** The check as it stands after an edit: it still fails, and now says `message`. */
  const edit = (message) => writeFileSync(join(repo, 'check.sh'), `echo ${JSON.stringify(message)} >&2\nexit 1\n`)

  for (const message of ['3 tests failed: cart, total, tax', '2 tests failed: total, tax', '1 test failed: tax']) {
    edit(message)
    failing(session, 'sh check.sh', 1)
  }

  const fourth = session.bash('sh check.sh')
  assert.equal(fourth.refused, false, 'three failures of one command line, and no two of them the same failure: the fourth run is let through')
  assert.match(fourth.ran.stderr, /1 test failed: tax/, 'it fails as the third did, which makes two in a row')

  failing(session, 'sh check.sh', 1)
  const stopped = session.bash('sh check.sh')
  assert.equal(stopped.refused, true, 'the same error three times in a row: the next identical attempt is refused')
  assert.match(stopped.reason, /3 identical attempts at this command have failed/, `it says three, not five: ${stopped.reason}`)
  assert.ok(stopped.reason.includes('Last error: Exit code 1 1 test failed: tax'), 'and quotes the error that kept coming back')
})

test('the refusal says that every one of the failures had the same error, and that a reply from the person lets the command be tried again', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  const session = claude(box, repo)

  failing(session, 'ls /nonexistent', 3)
  const reason = session.bash('ls /nonexistent').reason
  assert.ok(reason.includes('Retry limit: 3 identical attempts at this command have failed in this session, and the limit is 3, so it is not tried again. All of them failed with the same error.'), reason)
  assert.ok(reason.endsWith('The same command reworded is not a change of approach. A reply from the person lets it be tried again.'), 'the agent is told what does release the command, so that escalating is worth its while')

  // One failure is not "all of them".
  settings(personFile(box), { retry: { limit: 1 } })
  const strict = claude(box, repo, { sessionId: 'dddddddd-0000-4000-8000-000000000001' })
  failing(strict, 'ls /nonexistent', 1)
  const single = strict.bash('ls /nonexistent').reason
  assert.ok(single.includes('Retry limit: 1 identical attempt at this command has failed in this session, and the limit is 1, so it is not tried again.\n'), single)
  assert.ok(!single.includes('same error'))
})

// #17 · [Task] Only the root-owned file can soften a mechanical rule or the retry limit: a person who has set a retry limit
// can rely on it, because nothing an agent runs under their own account can raise it. How to test, steps 3 and 4.

test('a person who finds the retry limit raised in the person-wide file still has the agent stopped at three, and the refusal names the ignored value and the root-owned file', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/17-root')
  settings(personFile(box), { retry: { limit: 5, backstop: 'off' } })
  const session = claude(box, repo)

  failing(session, 'ls /nonexistent', 3)
  const fourth = session.bash('ls /nonexistent')
  assert.equal(fourth.refused, true, 'stopped at three, not five')
  assert.match(fourth.reason, /3 identical attempts .* the limit is 3/)
  assert.ok(fourth.reason.includes(`${personFile(box)} sets "retry.limit" to 5. The person-wide settings can lower the limit, and never raise it or switch it off, so the limit stays at 3. ${softenedIn(rootFile(box), process.platform, 'retry')}`), fourth.reason)
  assert.ok(fourth.reason.includes(`${personFile(box)} sets "retry.backstop" to "off". The person-wide settings can lower the backstop, and never raise it or switch it off, so the backstop stays at 10.`), 'switching the backstop off there is ignored and named too')
  assert.match(fourth.reason, /Tell the person\./)

  settings(personFile(box), { retry: { limit: 2 } })
  const lowered = claude(box, repo, { sessionId: 'cccccccc-0000-4000-8000-000000000017' })
  failing(lowered, 'ls /nonexistent', 2)
  assert.match(lowered.bash('ls /nonexistent').reason, /2 identical attempts .* the limit is 2/, 'the person-wide file may still lower it')
})

test('a person who raised the retry limit in the root-owned file has the agent stopped there, and one who switched it off there has it stopped by nothing but the backstop', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/17-root')
  writeRootFile(box, { retry: { limit: 5 } })
  const session = claude(box, repo)
  failing(session, 'ls /nonexistent', 5)
  const sixth = session.bash('ls /nonexistent')
  assert.equal(sixth.refused, true, 'five failures are allowed, and the sixth attempt is refused')
  assert.match(sixth.reason, /5 identical attempts at this command have failed in this session, and the limit is 5/)
  assert.doesNotMatch(sixth.reason, /Tell the person/, 'a raise from the root-owned file is no mistake')

  writeRootFile(box, { retry: { limit: 'off' } })
  const off = claude(box, repo, { sessionId: 'cccccccc-0000-4000-8000-000000000018' })
  failing(off, 'ls /nonexistent', 9)
  const tenth = off.bash('ls /nonexistent')
  assert.equal(tenth.refused, false, 'the limit is off: nine identical failures and the command still runs')
  const stopped = off.bash('ls /nonexistent')
  assert.equal(stopped.refused, true, 'until the backstop of ten')
  assert.match(stopped.reason, /Retry backstop: this command has failed 10 times in a row/)

  // A repository and the person can still lower what the root-owned file set.
  writeRootFile(box, { retry: { limit: 5 } })
  settings(repoFile(repo), { retry: { limit: 4 } })
  const lowered = claude(box, repo, { sessionId: 'cccccccc-0000-4000-8000-000000000019' })
  failing(lowered, 'ls /nonexistent', 4)
  assert.match(lowered.bash('ls /nonexistent').reason, /4 identical attempts .* the limit is 4/, 'four is lower than the five the root-owned file set')
  settings(repoFile(repo), { retry: { limit: 6 } })
  failing(lowered, 'ls /nonexistent', 1)
  const capped = lowered.bash('ls /nonexistent')
  assert.match(capped.reason, /5 identical attempts .* the limit is 5/, 'six is higher, so five holds')
  assert.ok(capped.reason.includes(`${repoFile(repo)} sets "retry.limit" to 6. A repository's settings can lower the limit, and never raise it or switch it off, so the limit stays at 5. ${softenedIn(rootFile(box), process.platform, 'retry')}`), capped.reason)
})

test('a root-owned file its group or others can write raises no limit: the agent is stopped at three, and the refusal names the file and why it was ignored', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/17-root')
  const file = writeRootFile(box, { retry: { limit: 'off', backstop: 'off' } })
  chmodSync(file, 0o666)
  const session = claude(box, repo)
  failing(session, 'ls /nonexistent', 3)
  const fourth = session.bash('ls /nonexistent')
  assert.equal(fourth.refused, true, 'the limit stays at three')
  assert.ok(fourth.reason.includes(`${file} can be written by its group or by others (mode 666), so it was ignored.`), fourth.reason)
  assert.ok(fourth.reason.includes(file), 'and the file is among those settings are read from')

  chmodSync(file, 0o644)
  writeRootFile(box, { retry: { limit: 0 } })
  const zero = claude(box, repo, { sessionId: 'cccccccc-0000-4000-8000-000000000020' })
  failing(zero, 'ls /nonexistent', 3)
  const named = zero.bash('ls /nonexistent')
  assert.equal(named.refused, true, 'a value in the root-owned file that is not a limit leaves three')
  assert.ok(named.reason.includes(`${file} sets "retry.limit" to 0, which is neither a whole number of 1 or more nor "off", so it was ignored.`), named.reason)
})

test('Claude Code starts the retry hook with the one fixed root-owned file: the script is the hook, the path, and one call', () => {
  assert.deepEqual(codeOf(join(PLUGIN_ROOT, 'hooks', 'retry.mjs')), ["import { retryHook } from '../lib/retry-hook.mjs'", "import { ROOT_SETTINGS_FILE } from '../lib/gates/root-settings.mjs'", 'retryHook(ROOT_SETTINGS_FILE)'])
})
