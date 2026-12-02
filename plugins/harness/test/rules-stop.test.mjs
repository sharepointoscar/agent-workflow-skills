/**
 * #8 · [Task] Mechanical rules are refused at the tool call and at the end of a turn.
 *
 * The rules that hold a turn open, run against the real hook script and real
 * git repositories. Each test ends a turn the way Claude Code does, by handing
 * the hook a `Stop` or `SubagentStop` payload, and reads whether the agent is
 * sent back to work or the turn ends.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { softenedIn } from '../lib/gates/root-settings.mjs'
import { sandbox, stopPayload, subagentStopPayload } from './helpers/sandbox.mjs'
import { rootFile, sandboxedHook, writeRootFile } from './root-owned.mjs'

/** The rules hook for the end of a turn as the tests start it: the function `hooks/rules-stop.mjs` calls, with the root-owned file looked for in the sandbox (`test/root-owned.mjs`). */
const STOP_HOOK = sandboxedHook('rules-stop', ['lib', 'rules', 'hook.mjs'], 'rulesStopHook')
const SESSION = '11111111-2222-4333-8444-555555555555'
const AUTHOR = ['-c', 'user.name=Test Author', '-c', 'user.email=author@example.invalid']

/**
 * A hook that gets no answer from git within five seconds lets the turn end,
 * and on a busy machine git can take that long. Only the test about a slow git
 * is about waiting, and it sets its own wait; every other test gives the hook
 * a minute, so it is the rule that is tested and not the machine.
 */
const PATIENT = { HARNESS_GIT_TIMEOUT_MS: '60000' }

/**
 * End a turn in `cwd`. `message` is the agent's last message. `again` marks
 * the stop that follows a send-back, as Claude Code marks it. `subagent` ends
 * a subagent's turn instead of the session's, with that agent type. `change`
 * is handed the payload to alter before it is sent.
 */
function endTurn(box, cwd, { message = 'All done.', again = false, subagent = null, env = {}, change = null } = {}) {
  const transcriptPath = join(box.projects, 'project', `${SESSION}.jsonl`)
  const payload =
    subagent === null
      ? stopPayload({ sessionId: SESSION, transcriptPath, cwd, lastMessage: message })
      : subagentStopPayload({ sessionId: SESSION, transcriptPath, agentTranscriptPath: join(box.projects, 'project', SESSION, 'subagents', 'agent-a1b2c3d4e5f60718.jsonl'), cwd, agentId: 'a1b2c3d4e5f60718', agentType: subagent, lastMessage: message })
  payload.stop_hook_active = again
  change?.(payload) // for a payload shaped as no helper builds it

  // The hook process itself needs a directory that exists; the one under test is the `cwd` in the payload.
  const hook = spawnSync(process.execPath, [STOP_HOOK], { input: JSON.stringify(payload), env: { ...box.env, ...PATIENT, ...env }, encoding: 'utf8', cwd: existsSync(cwd) ? cwd : box.root })
  assert.equal(hook.status, 0, `the hook exits 0 whatever it decides; stderr: ${hook.stderr}`)
  const answer = hook.stdout ? JSON.parse(hook.stdout) : null
  return { silent: hook.stdout === '', sentBack: answer?.decision === 'block', reason: answer?.reason ?? null, toldPerson: answer?.systemMessage ?? null }
}

const write = (path, text = 'content\n') => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const commitAll = (box, repo, ...files) => {
  box.git(repo, 'add', ...files)
  box.git(repo, ...AUTHOR, 'commit', '-q', '-m', 'feat: the work')
}

test('a turn that ends with a modified file is sent back once with the file listed; after the commit the turn ends', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, 'note.txt'), 'changed\n')
  write(join(repo, 'new.txt'))

  const first = endTurn(box, repo)
  assert.equal(first.sentBack, true, 'the turn does not end')
  assert.match(first.reason, /`uncommitted-files`/, 'the reason names the rule')
  assert.ok(first.reason.includes('"A turn does not end with uncommitted files in the repository."'), `the reason quotes the rule: ${first.reason}`)
  assert.match(first.reason, /^ M note\.txt$/m, 'the modified file is listed as git lists it')
  assert.match(first.reason, /^\?\? new\.txt$/m, 'so is the new file')
  assert.ok(first.reason.includes(repo), 'the reason says which repository')
  assert.match(first.reason, /2 uncommitted files/)

  // Ruling 7 changed this: the next stop of the same turn ended in silence; now the person is told what was left.
  const second = endTurn(box, repo, { again: true })
  assert.equal(second.sentBack, false, 'the agent is sent back once: the next stop of the same turn ends it, with the files as they are')
  assert.match(second.toldPerson, /`uncommitted-files`/, 'and the person is told the rule is still broken')

  commitAll(box, repo, 'note.txt', 'new.txt')
  const after = endTurn(box, repo)
  assert.equal(after.silent, true, 'with everything committed the turn ends and nothing is said')
})

test('a clean repository, a folder outside git and files git ignores do not hold a turn open', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  assert.equal(endTurn(box, repo).silent, true, 'a clean repository')
  assert.equal(endTurn(box, box.folder('notes')).silent, true, 'a folder that is not a repository has nothing to commit')
  assert.equal(endTurn(box, join(box.root, 'gone')).silent, true, 'a directory that no longer exists')

  write(join(repo, '.gitignore'), 'build/\n*.log\n')
  commitAll(box, repo, '.gitignore')
  write(join(repo, 'build', 'out.js'))
  write(join(repo, 'debug.log'))
  assert.equal(endTurn(box, repo).silent, true, 'ignored files are not uncommitted files')
})

test('every kind of uncommitted change is listed, from any directory of the repository, and a long list is cut short with a count', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  // Each file has text of its own, so git pairs up nothing but the one real rename.
  write(join(repo, 'old name.txt'), 'the file that is renamed\n')
  write(join(repo, 'doomed.txt'), 'the file that is deleted\n')
  write(join(repo, 'src', 'lib', 'a.js'), 'the file that is modified\n')
  commitAll(box, repo, 'old name.txt', 'doomed.txt', 'src/lib/a.js')

  box.git(repo, 'mv', 'old name.txt', 'new name.txt') // renamed, staged
  box.git(repo, 'rm', '-q', 'doomed.txt') // deleted, staged
  write(join(repo, 'src', 'lib', 'a.js'), 'changed\n') // modified, not staged
  write(join(repo, 'staged.txt'), 'the file that is added\n')
  box.git(repo, 'add', 'staged.txt') // added, staged
  write(join(repo, 'docs', 'new.md'), 'the file in a new folder\n') // a new folder

  const { sentBack, reason } = endTurn(box, join(repo, 'src', 'lib'))
  assert.equal(sentBack, true, 'the repository is found from a directory deep inside it')
  assert.match(reason, /^R {2}new name\.txt \(was old name\.txt\)$/m)
  assert.match(reason, /^D {2}doomed\.txt$/m)
  assert.match(reason, /^ M src\/lib\/a\.js$/m, 'paths are given from the top of the repository')
  assert.match(reason, /^A {2}staged\.txt$/m)
  assert.match(reason, /^\?\? docs\/$/m, 'a new folder is one line, as git shows it')
  assert.match(reason, /5 uncommitted files/)

  for (let n = 0; n < 60; n += 1) write(join(repo, `extra-${String(n).padStart(2, '0')}.txt`))
  const long = endTurn(box, repo).reason
  assert.match(long, /65 uncommitted files/)
  assert.match(long, /and 35 more/, 'the first thirty are listed and the rest are counted')
  assert.equal(long.split('\n').filter((line) => /extra-\d\d\.txt$/.test(line)).length, 30 - 5, 'thirty lines of files in all: the five above, then twenty-five of these')
})

test('a subagent that stops with uncommitted files is sent back the same way, once; an agent Claude Code runs for itself is not', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, 'new.txt'))

  const session = endTurn(box, repo)
  const subagent = endTurn(box, repo, { subagent: 'general-purpose' })
  assert.equal(subagent.sentBack, true)
  assert.equal(subagent.reason, session.reason, 'a subagent reads what the session would')
  assert.equal(endTurn(box, repo, { subagent: 'general-purpose', again: true }).sentBack, false, 'and is sent back once (ruling 7: the person is then told)')

  // Prompt suggestions and side questions are agents of Claude Code's own; they stop with no agent type.
  assert.equal(endTurn(box, repo, { subagent: '' }).silent, true)
})

const personSettings = (box) => join(box.harnessHome, 'config.json')
const repoSettings = (repo) => join(repo, '.claude', 'harness.json')
const set = (file, content) => write(file, typeof content === 'string' ? content : JSON.stringify(content))

test('the end-of-turn rule set to `off` in the root-owned file lets the turn end; set to `warn` there it ends and the person is shown what was left', (t) => {
  // #17 moved both settings from the person-wide file to the root-owned one: only that file softens a rule (Bear, 2026-11-11).
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, 'new.txt'))

  writeRootFile(box, { rules: { 'uncommitted-files': 'off' } })
  assert.equal(endTurn(box, repo).silent, true, 'off: the turn ends and nothing is said')

  writeRootFile(box, { rules: { 'uncommitted-files': 'warn' } })
  const warned = endTurn(box, repo)
  assert.equal(warned.sentBack, false, 'warn: the turn ends')
  assert.match(warned.toldPerson, /`uncommitted-files`/)
  assert.match(warned.toldPerson, /^\?\? new\.txt$/m, 'the person is shown the file')
  assert.match(warned.toldPerson, /set to warn/)

  // The same `off` in the person-wide file holds nothing open: the turn is sent back, and the setting is named.
  writeRootFile(box, {})
  set(personSettings(box), { rules: { 'uncommitted-files': 'off' } })
  const ignored = endTurn(box, repo)
  assert.equal(ignored.sentBack, true)
  assert.ok(ignored.reason.includes(`The person-wide settings file ${personSettings(box)} sets the rule "uncommitted-files" to "off", which is softer than "block", its default, and the person-wide settings may only make a rule stricter, so it stays at "block". ${softenedIn(rootFile(box), process.platform, 'rule')}`), ignored.reason)

  set(personSettings(box), '{ "rules": { "uncommitted-files": "off" }')
  const broken = endTurn(box, repo)
  assert.equal(broken.sentBack, true, 'a settings file that cannot be read does not switch the rule off')
  assert.match(broken.reason, /is not valid JSON/)
  assert.match(broken.reason, /tell the person/i)
})

test('when git does not answer at the end of a turn, the turn ends and the person is told what could not be checked', (t) => {
  // Ruling 13 changed this test: the turn still ends, and now the person is told instead of the log alone.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, 'new.txt'))
  box.slowGit(400)
  const impatient = { HARNESS_GIT_TIMEOUT_MS: '50' }

  const ended = endTurn(box, repo, { env: impatient })
  assert.equal(ended.sentBack, false, 'a rule that cannot be checked never holds the turn')
  assert.match(ended.toldPerson, /`uncommitted-files`/, 'the person is told which rule could not be checked')
  assert.match(ended.toldPerson, /git could not be asked/, ended.toldPerson)
  assert.ok(ended.toldPerson.includes(repo), 'and where')
  const log = readFileSync(join(box.harnessHome, 'logs', 'errors.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.ok(log.some((entry) => entry.hook === 'rules-stop' && /did not answer/.test(entry.error)), 'the log says git did not answer')

  // A rule that needs no git is still held: the agent is sent back for a bare number, and the person still learns what was not checked.
  const bare = endTurn(box, repo, { message: 'fixed #12', env: impatient })
  assert.equal(bare.sentBack, true)
  assert.match(bare.reason, /`bare-issue-number`/)
  assert.match(bare.toldPerson, /`uncommitted-files`.*git could not be asked/s)

  // #17 moved the `off` from the person-wide file to the root-owned one: only that file switches a rule off.
  writeRootFile(box, { rules: { 'uncommitted-files': 'off' } })
  assert.equal(endTurn(box, repo, { env: impatient }).silent, true, 'a rule that is off is not reported as unchecked')

  // Switched off in the person-wide file, the rule is still on, and still reported as not checked.
  writeRootFile(box, {})
  set(personSettings(box), { rules: { 'uncommitted-files': 'off' } })
  const stillOn = endTurn(box, repo, { env: impatient })
  assert.equal(stillOn.silent, false)
  assert.match(stillOn.toldPerson, /`uncommitted-files`.*git could not be asked/s, stillOn.toldPerson)
})

test('a turn whose last message says "fixed #12" is sent back once with that text; "fixed #12 · Title" ends', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')

  const bare = endTurn(box, repo, { message: 'fixed #12' })
  assert.equal(bare.sentBack, true, 'the turn does not end')
  assert.match(bare.reason, /`bare-issue-number`/, 'the reason names the rule')
  assert.ok(bare.reason.includes('"An issue or a pull request is not named by its number alone. Its title follows the number, as in `#12 · Title`, and a status such as `Done` is not a title."'), `the reason quotes the rule: ${bare.reason}`)
  assert.ok(bare.reason.includes('#12 in "fixed #12"'), 'the reason shows the offending text')

  const again = endTurn(box, repo, { message: 'fixed #12', again: true })
  assert.equal(again.sentBack, false, 'the agent is sent back once: the next stop of the same turn ends it')
  assert.match(again.toldPerson, /`bare-issue-number`/, 'ruling 7: and the person is told the rule is still broken')
  assert.equal(endTurn(box, repo, { message: 'fixed #12 · Title' }).silent, true, 'with the title after the number the turn ends and nothing is said')
})

test('every bare number in the last message is listed with its line, wherever the turn ends, and a subagent is held to it too', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  const message = ['Two things landed:', '- #12 · Upload endpoint is done', '- #13 is half done', '', 'Next is #14.', '', '```', 'git commit -m "fix #99"', '```'].join('\n')

  const { sentBack, reason } = endTurn(box, repo, { message })
  assert.equal(sentBack, true)
  assert.match(reason, /2 issue numbers with no title/)
  assert.ok(reason.includes('#13 in "- #13 is half done"'), reason)
  assert.ok(reason.includes('#14 in "Next is #14."'), reason)
  assert.ok(!reason.includes('#99'), 'a number inside a code block is not read')
  assert.ok(!reason.includes('Upload endpoint'), 'a number with its title is not listed')

  assert.equal(endTurn(box, box.folder('notes'), { message: 'fixed #12' }).sentBack, true, 'the last message is read outside a repository as well')

  const subagent = endTurn(box, repo, { message, subagent: 'general-purpose' })
  assert.equal(subagent.reason, reason, 'a subagent that reports back with a bare number reads what the session would')
  assert.equal(endTurn(box, repo, { message, subagent: 'general-purpose', again: true }).sentBack, false, 'and is sent back once (ruling 7: the person is then told)')

  const many = Array.from({ length: 14 }, (_, n) => `- #${n + 20} is open`).join('\n')
  const long = endTurn(box, repo, { message: many }).reason
  assert.match(long, /14 issue numbers with no title/)
  assert.match(long, /and 4 more/, 'the first ten are listed and the rest are counted')
})

test('a turn that breaks both end-of-turn rules is sent back once, with both in the reason', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, 'new.txt'))

  const both = endTurn(box, repo, { message: 'fixed #12' })
  assert.equal(both.sentBack, true)
  assert.match(both.reason, /`uncommitted-files`[\s\S]*`bare-issue-number`/, 'both rules, files first')
  assert.match(both.reason, /^\?\? new\.txt$/m)
  assert.ok(both.reason.includes('#12 in "fixed #12"'))

  // Ruling 6 moved this setting from the repository file to the person-wide one, and #17 moved it to the root-owned file: only that file softens a rule.
  writeRootFile(box, { rules: { 'uncommitted-files': 'warn' } })
  const mixed = endTurn(box, repo, { message: 'fixed #12' })
  assert.equal(mixed.sentBack, true, 'the rule still blocking holds the turn')
  assert.match(mixed.reason, /`bare-issue-number`[\s\S]*set to warn[\s\S]*`uncommitted-files`/, 'what holds the turn comes first, the warning after')

  // Set to warn in the person-wide file, both rules hold the turn, files first, and the setting is named.
  writeRootFile(box, {})
  set(personSettings(box), { rules: { 'uncommitted-files': 'warn' } })
  const ignored = endTurn(box, repo, { message: 'fixed #12' })
  assert.match(ignored.reason, /`uncommitted-files`[\s\S]*`bare-issue-number`/)
  assert.doesNotMatch(ignored.reason, /set to warn/)
  assert.ok(ignored.reason.includes(`The person-wide settings file ${personSettings(box)} sets the rule "uncommitted-files" to "warn", which is softer than "block", its default, and the person-wide settings may only make a rule stricter, so it stays at "block". ${softenedIn(rootFile(box), process.platform, 'rule')}`), ignored.reason)
})

test('the bare-number rule set to `off` in the root-owned file lets the turn end; set to `warn` there it ends and the person is shown the text', (t) => {
  // #17 moved both settings from the person-wide file to the root-owned one: only that file softens a rule (Bear, 2026-11-11).
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')

  writeRootFile(box, { rules: { 'bare-issue-number': 'off' } })
  assert.equal(endTurn(box, repo, { message: 'fixed #12' }).silent, true, 'off: the turn ends and nothing is said')

  writeRootFile(box, { rules: { 'bare-issue-number': 'warn' } })
  const warned = endTurn(box, repo, { message: 'fixed #12' })
  assert.equal(warned.sentBack, false, 'warn: the turn ends')
  assert.match(warned.toldPerson, /`bare-issue-number`/)
  assert.ok(warned.toldPerson.includes('#12 in "fixed #12"'), 'the person is shown the offending text')
  assert.match(warned.toldPerson, /set to warn/)

  // The same `off` in the person-wide file: the turn is sent back, and the setting is named.
  writeRootFile(box, {})
  set(personSettings(box), { rules: { 'bare-issue-number': 'off' } })
  const ignored = endTurn(box, repo, { message: 'fixed #12' })
  assert.equal(ignored.sentBack, true)
  assert.ok(ignored.reason.includes(`The person-wide settings file ${personSettings(box)} sets the rule "bare-issue-number" to "off", which is softer than "block", its default, and the person-wide settings may only make a rule stricter, so it stays at "block". ${softenedIn(rootFile(box), process.platform, 'rule')}`), ignored.reason)
})

test('a stop that carries no last message ends the turn', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  assert.equal(endTurn(box, repo, { change: (payload) => delete payload.last_assistant_message }).silent, true, 'no last message at all')
  for (const message of [null, '', 42]) {
    const stop = endTurn(box, repo, { change: (payload) => (payload.last_assistant_message = message) })
    assert.equal(stop.silent, true, `last message ${JSON.stringify(message)}`)
  }
  assert.equal(existsSync(join(box.harnessHome, 'logs', 'errors.log')), false, 'and none of them is an error')
})

test('a repository cannot switch an end-of-turn rule off: the turn is still sent back, and the ignored setting is named', (t) => {
  // Ruling 6, and #17: only the root-owned file may soften a rule, at the end of a turn as at a tool call.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  set(repoSettings(repo), { rules: { 'bare-issue-number': 'off', 'uncommitted-files': 'warn' } })
  write(join(repo, 'new.txt'))

  const turn = endTurn(box, repo, { message: 'fixed #12' })
  assert.equal(turn.sentBack, true)
  assert.match(turn.reason, /`uncommitted-files`[\s\S]*`bare-issue-number`/, 'both rules still hold the turn')
  assert.ok(turn.reason.includes(`${repoSettings(repo)} sets the rule "bare-issue-number" to "off", which is softer than "block"`), turn.reason)
  assert.ok(turn.reason.includes(`${repoSettings(repo)} sets the rule "uncommitted-files" to "warn", which is softer than "block"`), turn.reason)
  assert.ok(turn.reason.includes(softenedIn(rootFile(box), process.platform, 'rule')), `and where a rule is softened: ${turn.reason}`)

  // Nor can the person-wide file.
  set(repoSettings(repo), {})
  set(personSettings(box), { rules: { 'bare-issue-number': 'off', 'uncommitted-files': 'warn' } })
  const person = endTurn(box, repo, { message: 'fixed #12' })
  assert.equal(person.sentBack, true)
  assert.match(person.reason, /`uncommitted-files`[\s\S]*`bare-issue-number`/)
  assert.ok(person.reason.includes(`The person-wide settings file ${personSettings(box)} sets the rule "bare-issue-number" to "off", which is softer than "block", its default, and the person-wide settings may only make a rule stricter, so it stays at "block". ${softenedIn(rootFile(box), process.platform, 'rule')}`), person.reason)
})

test('a turn still broken after it was sent back once ends, and the person is told each rule still broken and what was left', (t) => {
  // Ruling 7: the second stop of a turn is let through, and no longer in silence.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, 'new.txt'))
  write(join(repo, 'other.txt'))

  const both = endTurn(box, repo, { message: 'fixed #12 and PR #13', again: true })
  assert.equal(both.sentBack, false, 'the turn ends')
  const lines = both.toldPerson.split('\n')
  assert.equal(lines.length, 2, `one line for each rule still broken: ${both.toldPerson}`)
  assert.match(lines[0], /`uncommitted-files`/)
  assert.ok(lines[0].includes(repo) && lines[0].includes('new.txt') && lines[0].includes('other.txt'), lines[0])
  assert.match(lines[0], /sent back once/)
  assert.match(lines[1], /`bare-issue-number`/)
  assert.ok(lines[1].includes('#12 in "fixed #12 and PR #13"') && lines[1].includes('#13'), lines[1])

  const subagent = endTurn(box, repo, { message: 'fixed #12', subagent: 'general-purpose', again: true })
  assert.equal(subagent.sentBack, false)
  assert.match(subagent.toldPerson, /`uncommitted-files`[\s\S]*`bare-issue-number`/, 'a subagent that stops still broken is named the same way')

  // #17 moved the `off` from the person-wide file to the root-owned one: only that file switches a rule off.
  writeRootFile(box, { rules: { 'uncommitted-files': 'off' } })
  const one = endTurn(box, repo, { message: 'fixed #12', again: true })
  assert.doesNotMatch(one.toldPerson, /uncommitted-files/, 'a rule that is off is not named')
  writeRootFile(box, {})

  // Switched off in the person-wide file, the rule is still named.
  set(personSettings(box), { rules: { 'uncommitted-files': 'off' } })
  assert.match(endTurn(box, repo, { message: 'fixed #12', again: true }).toldPerson, /`uncommitted-files`/, 'a person-wide off is no off')
  set(personSettings(box), {})

  commitAll(box, repo, 'new.txt', 'other.txt')
  assert.equal(endTurn(box, repo, { message: 'fixed #12 · Upload endpoint', again: true }).silent, true, 'a turn put right after being sent back ends with nothing said')
})

// #17 · [Task] Only the root-owned file can soften a mechanical rule or the retry limit: a person who has set mechanical rules
// can rely on them, because nothing an agent runs under their own account can switch a rule off. At the end of a turn as at a tool call.

test('a person who finds an end-of-turn rule switched off in the person-wide file still has the turn sent back, and the reason names the ignored value and the root-owned file', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/17-root')
  write(join(repo, 'new.txt'))
  set(personSettings(box), { rules: { 'uncommitted-files': 'off', 'bare-issue-number': 'warn' } })

  const turn = endTurn(box, repo, { message: 'fixed #12' })
  assert.equal(turn.sentBack, true, 'both rules still hold the turn')
  assert.match(turn.reason, /`uncommitted-files`[\s\S]*`bare-issue-number`/)
  for (const [rule, mode] of [['uncommitted-files', 'off'], ['bare-issue-number', 'warn']]) {
    assert.ok(turn.reason.includes(`The person-wide settings file ${personSettings(box)} sets the rule "${rule}" to "${mode}", which is softer than "block", its default, and the person-wide settings may only make a rule stricter, so it stays at "block". ${softenedIn(rootFile(box), process.platform, 'rule')}`), turn.reason)
  }
})

test('a person who switched an end-of-turn rule off in the root-owned file has the turn end; a root-owned file others can write switches nothing off', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/17-root')
  write(join(repo, 'new.txt'))

  const file = writeRootFile(box, { rules: { 'uncommitted-files': 'off' } })
  assert.equal(endTurn(box, repo).silent, true, 'off in the root-owned file: the turn ends and nothing is said')

  chmodSync(file, 0o666)
  const ignored = endTurn(box, repo)
  assert.equal(ignored.sentBack, true, 'a file others can write is ignored, and the rule stays on')
  assert.ok(ignored.reason.includes(`${file} can be written by its group or by others (mode 666), so it was ignored.`), ignored.reason)
})
