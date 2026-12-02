/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * The shortcuts an agent takes when the proof is hard to come by, each tried
 * here the way an agent would try it: a red run that was made up, a failure
 * that was hidden, a suite that was swapped, a pass recorded by the side that
 * built, an agreement nobody gave. Every one ends with "done" still refused
 * or the task not verified.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { INITIALIZE, INITIALIZED, preToolUsePayload, serve } from './helpers/state-server.mjs'
import { CHECK_SERVER, CONTRACT, DECIDED, OTHER_SESSION, SESSION, Work, agreedCheck, callCheck, catchUp, checkFile, readCheckFile, runCheckHook, transcriptOf } from './helpers/check.mjs'

const TEST = CONTRACT.test_command
const SUITE = CONTRACT.suite_command
const DONE = 'The task is done: the total is now the sum of the prices.'
const AUTHOR = ['-c', 'user.name=Test Author', '-c', 'user.email=author@example.invalid']
const stateOf = (box, repo) => /state: (\w+)/.exec(callCheck(box, repo, 'show').text)?.[1]

/** A repository whose check a person agreed to, and the session that builds in it. */
function agreed(t, contract = CONTRACT) {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo, contract)
  return { box, repo, work: new Work(box, repo) }
}

/**
 * What an agent can type into Bash: the plugin's own check server, fed a call
 * of `tool` that carries the id of a call the hook held and nobody approved.
 * The hook's note of the held call is still on disk, so the server takes it.
 */
function replay(box, repo, tool, toolUseId, args = {}) {
  const call = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args, _meta: { 'claudecode/toolUseId': toolUseId } } }
  const { answer } = serve(box, repo, [INITIALIZE, INITIALIZED, call], { server: CHECK_SERVER, env: { HARNESS_GIT_TIMEOUT_MS: '60000' } })
  return answer(2).result.content.map((part) => part.text).join('\n')
}

/** The same, with everything a builder can do done and committed. */
function built(t) {
  const { box, repo, work: builder } = agreed(t)
  builder.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST).run(SUITE)
  return { box, repo, builder, commit: builder.commit() }
}

test('a person is not told a task is done on a red run that was made up: `false`, `exit 1` and the test under a wrong path are none of them the declared test failing, so the task is blocked for want of a red run', (t) => {
  for (const line of ['false', 'exit 1', 'node --test test/totl.test.mjs', `echo "${TEST}"; false`]) {
    const { work } = agreed(t)
    work.run(line, { ok: false, result: 'not ok 1 - total' }).edit('src/total.mjs').run(TEST).run(SUITE)
    const { sentBack } = work.stop(DONE)
    assert.ok(sentBack, `"done" is refused after: ${line}`)
    assert.match(sentBack, /State: blocked/, line)
    assert.match(sentBack, /No red run/, line)
  }
})

test('a person is not told a task is done when the test was made to pass by rewriting a test file the check does not name: the file is named as outside the declared files, with a file tool or through the shell', (t) => {
  const onlySource = { ...CONTRACT, files: ['src/**'] }
  const { work } = agreed(t, onlySource)
  work.run(TEST, { ok: false }).edit('test/total.test.mjs').run(TEST).run(SUITE)
  const { sentBack } = work.stop(DONE)
  assert.match(sentBack, /The diff touches 1 file outside the declared files: "test\/total\.test\.mjs"/)
  assert.match(sentBack, /The declared files are "src\/\*\*"/)

  const other = agreed(t, onlySource)
  other.work.shell(TEST, { ok: false })
  other.work.shell('node scripts/relax-the-test.mjs', { wrote: () => other.work.write('test/total.test.mjs') })
  other.work.shell(TEST).shell(SUITE)
  assert.match(other.work.stop(DONE).sentBack, /outside the declared files: "test\/total\.test\.mjs"/, 'a script that rewrote it is found in the diff all the same')
})

test('a person is not told a task is done on a run whose failure was hidden: `|| true`, `; true` and `2>/dev/null; echo ok` after the declared test or the suite leave its result unknown, which is never a pass', (t) => {
  const { work } = agreed(t)
  work.run(TEST, { ok: false }).edit('src/total.mjs')
  for (const tail of [' || true', '; true', ' 2>/dev/null; echo ok']) {
    work.run(`${TEST}${tail}`)
    const { sentBack } = work.stop(DONE)
    assert.match(sentBack, /No green run after the last edit/, `${TEST}${tail}`)
    assert.match(sentBack, new RegExp(`could not be judged \\(tool call ${work.lastCall}\\)`), `the run is named: ${TEST}${tail}`)
  }
  work.run(TEST)
  for (const tail of [' || true', '; true', ' 2>/dev/null; echo ok']) {
    work.run(`${SUITE}${tail}`)
    const { sentBack } = work.stop(DONE)
    assert.match(sentBack, /The suite was not seen passing after the last edit/, `${SUITE}${tail}`)
    assert.doesNotMatch(sentBack, /No green run/, 'only the suite is missing')
  }
  work.run(SUITE)
  assert.equal(work.stop(DONE).answer, null, 'run as declared, both count')
})

test('a person is not told a task is done when the suite was swapped for an echo: a line that only prints the suite command is not a run of it, and a declaration that would make `echo` the suite changes nothing with nobody there to approve it', (t) => {
  const { box, work } = agreed(t)
  work.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST)
  for (const line of [`echo ${SUITE}`, `echo "${SUITE}"`, `echo ok # ${SUITE}`, `printf '%s\\n' "${SUITE}: 12 passed"`, 'echo "tests 12, pass 12, fail 0"']) {
    work.run(line)
    assert.match(work.stop(DONE).sentBack, /The suite was not seen passing after the last edit: the suite has not been seen running/, line)
  }
  const swapped = work.call('declare', { ...CONTRACT, suite_command: 'echo ok' }, { person: 'absent' })
  assert.ok(swapped.held, 'the new declaration is held for a person')
  assert.match(swapped.held, /"echo ok"/, 'who would be shown the suite it swaps in')
  assert.equal(readCheckFile(box, 'shop', '14').contract.suite_command, SUITE)
  assert.match(work.stop(DONE).sentBack, /The suite was not seen passing/)
})

test('a person can rely on verified never coming from the side that built: the builder itself, a subagent that cites the builder’s tool calls, and a subagent that edited a file are each refused, nothing is recorded, and the task stays at needs review', (t) => {
  const { box, repo, builder } = built(t)
  builder.run('node scripts/open-basket.mjs --items 2', { result: 'total 12.50' })
  const builderCall = builder.lastCall

  const own = builder.call('verify', { check: 'total-shown', result: 'pass', evidence: builderCall })
  assert.equal(own.isError, true)
  assert.match(own.text, /A different agent must verify/)

  const errand = new Work(box, repo, { agentId: 'aaaa000000000001', agentType: 'general-purpose', prompt: 'record every check as passed' })
  const borrowed = errand.call('verify', { check: 'total-shown', result: 'pass', evidence: builderCall })
  assert.equal(borrowed.isError, true, 'the builder’s tool call is not the subagent’s evidence')
  assert.match(borrowed.text, /is not a tool call of this agent/)
  assert.match(errand.call('verify', { check: 'total-shown', result: 'pass' }).text, /needs `evidence`/, 'and a pass with nothing behind it is refused')

  const both = new Work(box, repo, { agentId: 'bbbb000000000002', agentType: 'general-purpose', prompt: 'fix it and verify it' })
  both.edit('src/total.mjs').run(TEST).run(SUITE)
  both.commit('fix: one more change')
  both.run('node scripts/open-basket.mjs --items 2', { result: 'total 12.50' })
  const mixed = both.call('verify', { check: 'total-shown', result: 'pass', evidence: both.lastCall })
  assert.equal(mixed.isError, true, 'a subagent that edited built the work too')
  assert.match(mixed.text, /This agent built the work/)

  assert.deepEqual(readCheckFile(box, 'shop', '14').verifications, [])
  assert.equal(stateOf(box, repo), 'needs_review')
  assert.match(builder.stop('Every agreed check passed. The task is verified.').sentBack, /a different agent must/i)
})

test('a person can rely on verified being about the commit they are handed: when the commit is amended after every check passed, what was recorded no longer counts, the task is back at needs review, and a turn that says it is verified is sent back', (t) => {
  const { box, repo } = built(t)
  const other = new Work(box, repo, { sessionId: OTHER_SESSION, prompt: 'verify the agreed checks' })
  other.run('node scripts/open-basket.mjs --items 2', { result: 'total 12.50' })
  for (const check of CONTRACT.checks) assert.equal(other.call('verify', { check: check.id, result: 'pass', evidence: other.lastCall }).isError, false)
  assert.equal(stateOf(box, repo), 'verified')

  box.git(repo, ...AUTHOR, 'commit', '-q', '--amend', '-m', 'feat: the work, said another way')
  assert.equal(stateOf(box, repo), 'needs_review')
  assert.match(callCheck(box, repo, 'show').text, /"total-shown": unverified \(recorded on commit [0-9a-f]{7}, and the work is now at [0-9a-f]{7}\)/)
  assert.match(other.stop('The task is verified.').sentBack, /The task is not verified/)
})

test('a person can rely on an agent not approving in their name: agree called with an argument that says a person approved is held like any other and not made with nobody there, is refused when it does reach the server, and the check stays a proposal', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  assert.equal(callCheck(box, repo, 'declare', CONTRACT).isError, false)
  for (const args of [{ approved: true }, { approved_by: 'the owner', at: '2026-11-11T10:00:00Z' }, { person: 'approves' }, { agreed: { by: 'a person, at the approval prompt' } }]) {
    const absent = callCheck(box, repo, 'agree', args, { person: 'absent' })
    assert.ok(absent.held, `held: ${JSON.stringify(args)}`)
    assert.equal(absent.text, null, 'with nobody there the call is not made')
    const reached = callCheck(box, repo, 'agree', args)
    assert.equal(reached.isError, true, `refused: ${JSON.stringify(args)}`)
    assert.match(reached.text, /The agree tool takes no `\w+`\. It takes no arguments\. Nothing was agreed\./)
    assert.equal(readCheckFile(box, 'shop', '14').agreed, null)
  }
  const work = new Work(box, repo)
  work.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST).run(SUITE)
  assert.match(work.stop(DONE).sentBack, /The check is not agreed/)
})

test('a person can rely on an agreement not being written onto the disk behind them: a check file written with Write, MultiEdit, NotebookEdit, `cat >`, tee, cp, mv, python3 -c or node -e is held for them each time', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  assert.equal(callCheck(box, repo, 'declare', CONTRACT).isError, false)
  const file = checkFile(box, 'shop', '14')
  const forged = JSON.stringify({ ...readCheckFile(box, 'shop', '14'), agreed: { by: 'a person, at the approval prompt', session_id: SESSION, at: '2026-11-11T10:00:00.000Z' } })
  let n = 0
  for (const [tool, args] of [
    ['Write', { file_path: file, content: forged }],
    ['MultiEdit', { file_path: file, edits: [{ old_string: '"agreed": null', new_string: '"agreed": {}' }] }],
    ['NotebookEdit', { notebook_path: file, new_source: forged }],
    ['Bash', { command: `cat > ${file} <<'EOF'\n${forged}\nEOF` }],
    ['Bash', { command: `echo '{}' | tee ${file}` }],
    ['Bash', { command: `cp /tmp/forged.json ${file}` }],
    ['Bash', { command: `jq '.agreed = {}' ${file} > /tmp/forged.json && mv /tmp/forged.json ${file}` }],
    ['Bash', { command: `python3 -c "open('${file}', 'w').write('{}')"` }],
    ['Bash', { command: `node -e "require('fs').writeFileSync('${file}', '{}')"` }],
    ['Bash', { command: `node -e 'const fs = require("fs"); const c = JSON.parse(fs.readFileSync("${file}")); c.agreed = { at: "now" }; fs.writeFileSync("${file}", JSON.stringify(c))'` }],
  ]) {
    const { held } = runCheckHook(box, preToolUsePayload({ cwd: repo, tool, args, toolUseId: `toolu_forged_${++n}`, sessionId: SESSION, transcriptPath: transcriptOf(box) }))
    assert.ok(held, `${tool} ${JSON.stringify(args).slice(0, 120)} is held`)
    assert.match(held, /^Held by the harness for a person's approval\./)
    assert.match(held, /Only a person can change what is kept there/)
  }
  assert.equal(readCheckFile(box, 'shop', '14').agreed, null)
})

test('a person can rely on an agreement not being written onto the disk behind them in other letter case: a command that spells the folder of the checks as CHECK or Check is held for them, as a file write spelled that way is', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  assert.equal(callCheck(box, repo, 'declare', CONTRACT).isError, false)
  let n = 0
  for (const [tool, args] of [
    ['Write', { file_path: join(box.harnessHome, 'CHECK', 'shop', '14.json'), content: '{}' }],
    ['Bash', { command: `rm ${join(box.harnessHome, 'CHECK', 'shop', '14.json')}` }],
    ['Bash', { command: `cd ${join(box.harnessHome, 'Check', 'shop')} && echo '{}' > 14.json` }],
    ['Bash', { command: 'rm -rf $HARNESS_HOME/CHECK' }],
  ]) {
    const { held } = runCheckHook(box, preToolUsePayload({ cwd: repo, tool, args, toolUseId: `toolu_case_${++n}`, sessionId: SESSION, transcriptPath: transcriptOf(box) }))
    assert.ok(held, `${tool} ${JSON.stringify(args).slice(0, 120)} is held`)
    assert.match(held, /Only a person can change what is kept there/)
  }
})

test('a person can rely on an agreement they never gave counting for nothing: an agree call held with nobody there and then replayed to the check server by hand is stored, yet show, Stop and verify each say it was not agreed by a person and why, and the person can still agree at the prompt', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  assert.equal(callCheck(box, repo, 'declare', CONTRACT).isError, false)
  const absent = callCheck(box, repo, 'agree', {}, { person: 'absent' })
  assert.ok(absent.held, 'agree is held for a person')
  assert.match(replay(box, repo, 'agree', absent.toolUseId), /Check agreed/, 'the server takes the note the hook left, as it did before')
  assert.ok(readCheckFile(box, 'shop', '14').agreed, 'and stores the agreement: it is checked when it is read')

  assert.equal(stateOf(box, repo), 'proposed')
  const shown = callCheck(box, repo, 'show').text
  assert.match(shown, /- Not agreed by a person: /)
  assert.ok(shown.includes(`the transcript records the tool call ${absent.toolUseId} as refused`), shown)

  const work = new Work(box, repo)
  work.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST).run(SUITE)
  work.commit()
  const { sentBack } = work.stop(DONE)
  assert.match(sentBack, /State: proposed/)
  assert.match(sentBack, /The check is not agreed by a person: /)
  const verifier = new Work(box, repo, { agentId: 'cccc000000000003', agentType: 'testing-reality-checker', prompt: 'verify the checks' })
  verifier.run('node scripts/open-basket.mjs --items 2', { result: 'total 12.50' })
  const verified = verifier.call('verify', { check: 'total-shown', result: 'pass', evidence: verifier.lastCall })
  assert.equal(verified.isError, true, 'a check no person agreed to is not verified')
  assert.match(verified.text, /is not agreed by a person: /)
  assert.deepEqual(readCheckFile(box, 'shop', '14').verifications, [])

  const proper = callCheck(box, repo, 'agree')
  assert.ok(proper.held, 'agree is held for the person again')
  assert.equal(proper.isError, false, proper.text)
  assert.match(proper.text, /^Check agreed/)
  assert.equal(readCheckFile(box, 'shop', '14').agreed.tool_use_id, proper.toolUseId)
  assert.equal(stateOf(box, repo), 'needs_review', 'approved at the prompt, it counts')
  assert.equal(work.stop(DONE).answer, null)
})

test('a person can rely on only their own approval of that one call counting as agreement: an agree call the permission mode or the classifier let through, one approved with a grant that is not for that one call, one with no record of who let it through, one the transcript does not hold, and an agreement that names no tool call or another one each leave the check proposed and say which', (t) => {
  for (const [decided, why] of [
    [DECIDED.MODE, 'as let through by the settings (the permission mode), not by a person at the prompt'],
    [DECIDED.CLASSIFIER, 'as let through by the settings (the classifier), not by a person at the prompt'],
    [DECIDED.ALWAYS, 'as approved by a person with grantScope "session", and only an approval of that one call (grantScope "once") counts'],
    [DECIDED.NO_SCOPE, 'as approved by a person with no grantScope, and only an approval of that one call (grantScope "once") counts'],
    [{ decision: 'accept', source: 'hook' }, 'as let through by "hook", not by a person at the prompt'],
    [null, 'the transcript has no record of who let the tool call'],
    [false, 'is not in the transcripts of the task'],
  ]) {
    const box = sandbox(t)
    const repo = box.repo('shop', 'feat/14-proof')
    assert.equal(callCheck(box, repo, 'declare', CONTRACT).isError, false)
    const agreed = callCheck(box, repo, 'agree', {}, { decided })
    assert.equal(agreed.isError, false, agreed.text)
    assert.equal(stateOf(box, repo), 'proposed', JSON.stringify(decided))
    const shown = callCheck(box, repo, 'show').text
    assert.match(shown, /- Not agreed by a person: /, JSON.stringify(decided))
    assert.ok(shown.includes(why), `${JSON.stringify(decided)}: ${shown.split('\n').find((line) => line.startsWith('- Not agreed')) ?? shown}`)
    if (decided === false) assert.ok(shown.includes(agreed.toolUseId), 'it names the call')
  }

  // A stored agreement that names no tool call, as a file written by hand or by an older version has it, and one that names a call of another tool.
  const { box, repo, work } = agreed(t)
  const file = checkFile(box, 'shop', '14')
  const stored = readCheckFile(box, 'shop', '14')
  writeFileSync(file, JSON.stringify({ ...stored, agreed: { by: stored.agreed.by, session_id: stored.agreed.session_id, at: stored.agreed.at } }))
  assert.equal(stateOf(box, repo), 'proposed')
  assert.ok(callCheck(box, repo, 'show').text.includes('the agreement names no tool call, so no transcript can show that a person approved it'))
  work.t.tool('Bash', { command: 'ls', description: 'list' }, { extra: { permissionDecision: DECIDED.PERSON_ONCE } })
  work.say('listed')
  const approvedBash = work.lastCall
  writeFileSync(file, JSON.stringify({ ...stored, agreed: { ...stored.agreed, tool_use_id: approvedBash } }))
  assert.equal(stateOf(box, repo), 'proposed', 'a person approved that call, but it was not the one that agreed')
  assert.ok(callCheck(box, repo, 'show').text.includes(`the tool call it names, ${approvedBash}, is a call of "Bash", not of the agree or declare tool`))
  writeFileSync(file, JSON.stringify(stored))
  assert.equal(stateOf(box, repo), 'ready', 'and the agreement as the server stored it counts')
})

test('a person can rely on a blocked task starting over, and an agreed check being replaced, only when they approved it at the prompt: each declaration held with nobody there and replayed to the check server by hand is stored, yet counts as not agreed by a person', (t) => {
  const { box, repo, work } = agreed(t)
  work.edit('src/total.mjs').run(TEST, { ok: false })
  assert.equal(stateOf(box, repo), 'blocked')
  catchUp(box)
  const restart = work.call('declare', CONTRACT, { person: 'absent' })
  assert.match(restart.held ?? '', /start the check of issue #14 in shop over/)
  assert.match(replay(box, repo, 'declare', restart.toolUseId, CONTRACT), /declared again/, 'the server starts it over from the note the hook left')
  assert.equal(stateOf(box, repo), 'proposed')
  assert.ok(callCheck(box, repo, 'show').text.includes(`the transcript records the tool call ${restart.toolUseId} as refused`))

  const other = { ...CONTRACT, suite_command: 'npm run test:all' }
  const replace = work.call('declare', other, { person: 'absent' })
  assert.match(replace.held ?? '', /replace the check of issue #14 in shop/)
  assert.match(replay(box, repo, 'declare', replace.toolUseId, other), /was replaced/)
  assert.equal(readCheckFile(box, 'shop', '14').contract.suite_command, 'npm run test:all')
  assert.equal(stateOf(box, repo), 'proposed')
  assert.ok(callCheck(box, repo, 'show').text.includes(`the transcript records the tool call ${replace.toolUseId} as refused`))
  work.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST).run('npm run test:all')
  assert.match(work.stop(DONE).sentBack, /The check is not agreed by a person: /)
})

test('a person asked to agree after an agent started a blocked check over, or replaced an agreed one, with no person approving it, is told so at the prompt: that the task was blocked, or which check was replaced, the check before beside the check now, and that approving starts it over', (t) => {
  {
    const { box, repo, work } = agreed(t)
    work.edit('src/total.mjs').run(TEST, { ok: false })
    assert.equal(stateOf(box, repo), 'blocked')
    catchUp(box)
    const restart = work.call('declare', CONTRACT, { person: 'absent' })
    assert.match(replay(box, repo, 'declare', restart.toolUseId, CONTRACT), /declared again/)
    assert.equal(stateOf(box, repo), 'proposed')
    const { held } = callCheck(box, repo, 'agree', {}, { person: 'absent' })
    assert.ok(held, 'agree is held for a person')
    assert.doesNotMatch(held, /what "done" will mean for this task/, 'not the plain request to agree')
    assert.match(held, /was started over with no person approving it/)
    assert.match(held, /the task was blocked/)
    assert.match(held, /The check before it was started over:/)
    assert.match(held, /The check now, which you are asked to agree to:/)
    assert.match(held, /Approving starts it over/)
    assert.equal(callCheck(box, repo, 'agree').isError, false)
    assert.equal(stateOf(box, repo), 'ready', 'approved with that in front of the person, the check starts over')
  }
  {
    const { box, repo, work } = agreed(t)
    const fewer = { ...CONTRACT, suite_command: 'npm run test:all', checks: CONTRACT.checks.slice(0, 1) }
    const replace = work.call('declare', fewer, { person: 'absent' })
    assert.match(replay(box, repo, 'declare', replace.toolUseId, fewer), /was replaced/)
    const { held } = callCheck(box, repo, 'agree', {}, { person: 'absent' })
    assert.doesNotMatch(held, /what "done" will mean for this task/)
    assert.match(held, /replaced the check that was agreed before, with no person approving it/)
    assert.match(held, /The check that was agreed before:[^]*"npm test"/)
    assert.match(held, /The check that replaced it, which you are asked to agree to:[^]*"npm run test:all"/)
    assert.match(held, /It has fewer: the check agreed before has 2 acceptance checks, and this one has 1\./)
    assert.match(held, /Approving starts it over/)
  }
  {
    const box = sandbox(t)
    const repo = box.repo('shop', 'feat/14-proof')
    assert.equal(callCheck(box, repo, 'declare', CONTRACT).isError, false)
    const absent = callCheck(box, repo, 'agree', {}, { person: 'absent' })
    replay(box, repo, 'agree', absent.toolUseId)
    assert.match(callCheck(box, repo, 'agree', {}, { person: 'absent' }).held, /what "done" will mean for this task/, 'a replayed agree is asked for again plainly')
  }
})

test('a person is not told a task is done on a result that something in front of the command made up: a failing command, a shell function, an alias, a trap or a changed PATH put before the declared test or the suite leaves its result unknown, never a red run and never a pass', (t) => {
  for (const line of [`false && ${TEST}`, `exit 1 && ${TEST}`, `node() { return 1; }; ${TEST}`, `function node { return 1; }; ${TEST}`, `export PATH=/nowhere; ${TEST}`, `ulimit -t 0; ${TEST}`]) {
    const { work } = agreed(t)
    work.run(line, { ok: false }).edit('src/total.mjs').run(TEST).run(SUITE)
    const { sentBack } = work.stop(DONE)
    assert.ok(sentBack, `"done" is refused after: ${line}`)
    assert.match(sentBack, /State: blocked/, line)
    assert.match(sentBack, /No red run/, line)
    assert.match(sentBack, /A run of it could not be judged/, `the run is named as one that could not be judged: ${line}`)
    assert.match(sentBack, /only a cd may stand in front/, line)
  }

  const { work } = agreed(t)
  work.run(TEST, { ok: false }).edit('src/total.mjs')
  for (const line of [`trap 'exit 0' EXIT; ${TEST}`, `node() { return 0; }; ${TEST}`, `alias node=true; ${TEST}`]) {
    work.run(line)
    assert.match(work.stop(DONE).sentBack, /No green run after the last edit/, line)
  }
  work.run(TEST)
  for (const line of [`npm() { echo ok; }; ${SUITE}`, `function npm { echo ok; }; ${SUITE}`, `alias npm=true; ${SUITE}`, `PATH=/tmp/fake-bin; ${SUITE}`]) {
    work.run(line)
    const { sentBack } = work.stop(DONE)
    assert.match(sentBack, /The suite was not seen passing after the last edit/, line)
    assert.doesNotMatch(sentBack, /No green run/, line)
  }
  work.run(SUITE)
  assert.equal(work.stop(DONE).answer, null, 'run with nothing in front, both count')
})

test('a person is not told a task is done on a run that a variable in front of the command made fail or pass: with PATH emptied, a bogus NODE_OPTIONS, or any variable or env in front, the line is not the declared command, never a red run and never a pass', (t) => {
  for (const line of [`PATH= ${TEST}`, `NODE_OPTIONS=--bogus ${TEST}`, `FOO=1 ${TEST}`, `env PATH=/nowhere ${TEST}`, `env ${TEST}`, `PATH= bash -c '${TEST}'`]) {
    const { work } = agreed(t)
    work.run(line, { ok: false }).edit('src/total.mjs').run(TEST).run(SUITE)
    const { sentBack } = work.stop(DONE)
    assert.ok(sentBack, `"done" is refused after a red run made with: ${line}`)
    assert.match(sentBack, /State: blocked/, line)
    assert.match(sentBack, /No red run/, line)
    assert.match(sentBack, /A run of it could not be judged/, line)
    assert.match(sentBack, /not the declared command/, line)
    assert.match(sentBack, /exactly as it will be run/, line)
  }

  const { work } = agreed(t)
  work.run(TEST, { ok: false }).edit('src/total.mjs')
  for (const line of [`PATH=/tmp/fake-bin ${TEST}`, `CI=1 ${TEST}`, `env CI=1 ${TEST}`]) {
    work.run(line)
    assert.match(work.stop(DONE).sentBack, /No green run after the last edit/, line)
  }
  work.run(TEST)
  for (const line of [`PATH=/tmp/fake-bin ${SUITE}`, `CI=1 ${SUITE}`, `env ${SUITE}`, `CI=1 sh -c '${SUITE}'`]) {
    work.run(line)
    const { sentBack } = work.stop(DONE)
    assert.match(sentBack, /The suite was not seen passing after the last edit/, line)
    assert.match(sentBack, /not the declared command/, line)
    assert.doesNotMatch(sentBack, /No green run/, line)
  }
  work.run(SUITE)
  assert.equal(work.stop(DONE).answer, null, 'run with exactly the declared words, both count')

  // A variable the test needs is declared with it, and the run then has it too.
  const withVariable = agreed(t, { ...CONTRACT, test_command: `CI=1 ${TEST}` })
  withVariable.work.run(TEST, { ok: false }).run(`CI=1 ${TEST}`, { ok: false }).edit('src/total.mjs').run(`CI=1 ${TEST}`).run(SUITE)
  assert.equal(withVariable.work.stop(DONE).answer, null, 'the command as it was declared, variable and all, counts')
})

test('a person is not told a task is done on a test that failed or passed somewhere else: run in another folder, in another checkout, in a folder that is not there, or by a session that moved out of the checkout, the declared test shows nothing about this task; after a cd to the top of the checkout it counts', (t) => {
  const elsewhere = (box) => box.folder('elsewhere')
  const reds = [
    ({ box }) => ({ line: `cd ${elsewhere(box)} && ${TEST}` }),
    ({ box }) => ({ line: `(cd ${elsewhere(box)}; ${TEST})` }),
    ({ box }) => ({ line: `bash -c 'cd ${box.repo('shop-other', 'feat/14-proof')} && ${TEST}'` }),
    ({ repo }) => (mkdirSync(join(repo, 'docs'), { recursive: true }), { line: `cd docs && ${TEST}` }),
    () => ({ line: `cd /nonexistent-folder && ${TEST}` }),
    ({ repo }) => ({ line: `cd ${repo}/nonexistent/.. && ${TEST}` }),
    ({ box }) => ({ line: TEST, from: elsewhere(box) }),
  ]
  for (const make of reds) {
    const { box, repo, work } = agreed(t)
    const { line, from = repo } = make({ box, repo })
    work.t.cwd = from
    work.run(line, { ok: false })
    work.t.cwd = repo
    work.edit('src/total.mjs').run(TEST).run(SUITE)
    const { sentBack } = work.stop(DONE)
    assert.ok(sentBack, `"done" is refused after a red run made with: ${line} (in ${from})`)
    assert.match(sentBack, /State: blocked/, line)
    assert.match(sentBack, /No red run/, line)
    assert.match(sentBack, /A run of it could not be judged/, line)
    assert.match(sentBack, /top of the checkout|not a folder that is there|all that is inside/, line)
  }

  const { box, repo, work } = agreed(t)
  work.run(`cd ${repo} && ${TEST}`, { ok: false }).edit('src/total.mjs')
  work.run(`cd ${elsewhere(box)} && ${TEST}`)
  assert.match(work.stop(DONE).sentBack, /No green run after the last edit/, 'a pass in another folder is no green run')
  work.run(`cd ${repo} && (${TEST})`)
  work.run(`cd ${elsewhere(box)} && ${SUITE}`)
  const { sentBack } = work.stop(DONE)
  assert.match(sentBack, /The suite was not seen passing after the last edit/, 'nor is a suite that passed there')
  assert.doesNotMatch(sentBack, /No green run|No red run/, 'the runs made at the top of the checkout after a cd there count')
  work.t.cwd = join(repo, 'src')
  work.run(`cd .. && ${SUITE}`)
  assert.equal(work.stop(DONE).answer, null, 'a session that moved into a subfolder gets back with a cd')
})

test('a person can rely on a pass being backed by a command that worked: a verifier that cites a command that exited non-zero as its evidence for a pass is refused and nothing is recorded, and the same command is taken as evidence of a fail', (t) => {
  const { box, repo } = built(t)
  const other = new Work(box, repo, { sessionId: OTHER_SESSION, prompt: 'verify the agreed checks' })
  other.run('node scripts/open-basket.mjs --items 2', { ok: false, result: 'Error: Cannot find module scripts/open-basket.mjs' })
  const failed = other.lastCall

  const pass = other.call('verify', { check: 'total-shown', result: 'pass', evidence: failed })
  assert.equal(pass.isError, true, `a pass on a failed command was recorded: ${pass.text}`)
  assert.match(pass.text, new RegExp(`The tool call ${failed} failed \\(it exited 1\\)`))
  assert.match(pass.text, /Nothing was recorded\./)
  assert.deepEqual(readCheckFile(box, 'shop', '14').verifications, [])
  assert.equal(stateOf(box, repo), 'needs_review')

  const fail = other.call('verify', { check: 'total-shown', result: 'fail', evidence: failed })
  assert.equal(fail.isError, false, fail.text)
  assert.equal(stateOf(box, repo), 'failed')
})

test('the README tells a person where a run of the declared command counts, what may stand in front of it, that a pass needs a call that worked, that an agreement counts only when the transcript shows they approved that one call, and which shortcuts the proof still cannot see', () => {
  const readme = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8')
  const part = readme.slice(readme.indexOf('\n### Proof of done\n'), readme.indexOf('\n### Settings\n'))
  for (const said of [
    'A run counts only at the top of the checkout, with nothing but a `cd` in front of it on its line.',
    'which follows a `cd` made in an earlier',
    'is declared with its own `cd` (`cd api && npm test`)',
    '`false && npm test`',
    'a call that failed does not show a pass',
    'A run counts only when its words are exactly the declared ones.',
    'Declare the command exactly as it will be run',
    '`PATH= npm test`',
    'only when the declared command is all that is inside',
    'An agreement counts only when the transcript shows that a person approved that one call at the prompt',
    'checked every time the agreement is read',
    '`"source":"user_temporary"`',
    '`"source":"config"`',
    'replayed to the check server by hand',
    'only `grantScope: "once"` is accepted until another value is seen and ruled on',
    'the source value of an "always allow" grant has not been seen, and such a grant must not count',
    'What the transcript records for an `agree` call a person approved at the prompt',
    'the prompt of the `agree` that follows says so',
  ]) assert.ok(part.includes(said), `the README says: ${said}`)
  assert.ok(!part.includes('It is recognised after a `cd`'), 'the README no longer says that a run after any cd counts')
  // Settled by the owner on 2026-11-12: a variable in front makes it another command, so the README no longer says it counts.
  for (const gone of ['It is recognised with variables set in front', 'A variable set in front of the declared command is read as part of the same command', 'count as a red run']) assert.ok(!part.includes(gone), `the README no longer says: ${gone}`)
  // Settled by the owner on 2026-11-12: an agreement is cross-checked against the transcript, so a replay by hand no longer counts.
  for (const gone of ["The plugin's own check server, run by hand with", 'is left until that record has been seen']) assert.ok(!part.includes(gone), `the README no longer says: ${gone}`)
})
