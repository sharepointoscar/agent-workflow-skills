/**
 * #8 · [Task] Mechanical rules are refused at the tool call and at the end of a turn.
 *
 * The rules that refuse a command at the moment an agent asks for it, run
 * against the real hook script and real git repositories. Each test asks for a
 * Bash command the way Claude Code does: the hook is handed the call first,
 * and the command is run only when the hook did not refuse it. So "refused"
 * is checked twice, in what the hook answered and in what git shows after.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readRootFile, ROOT_SETTINGS_FILE, softenedIn } from '../lib/gates/root-settings.mjs'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { codeOf, rootFile, sandboxedHook, writeRootFile } from './root-owned.mjs'

/** The rules hook for tool calls as the tests start it: the function `hooks/rules-tool.mjs` calls, with the root-owned file looked for in the sandbox (`test/root-owned.mjs`). */
const TOOL_HOOK = sandboxedHook('rules-tool', ['lib', 'rules', 'hook.mjs'], 'rulesToolHook')
/** The hook as Claude Code starts it, which reads this machine's own root-owned file. */
const REGISTERED_TOOL_HOOK = join(PLUGIN_ROOT, 'hooks', 'rules-tool.mjs')
const AUTHOR = { GIT_AUTHOR_NAME: 'Test Author', GIT_AUTHOR_EMAIL: 'author@example.invalid', GIT_COMMITTER_NAME: 'Test Author', GIT_COMMITTER_EMAIL: 'author@example.invalid' }

/** What Claude Code hands a `PreToolUse` hook before a Bash call (fields as in the hooks reference). */
function bashCall(cwd, command, extra = {}) {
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
    ...extra,
  }
}

/**
 * A hook that gets no answer from git within five seconds lets the command
 * run, and on a busy machine git can take that long. Only the test about a
 * slow git is about waiting, and it sets its own wait; every other test gives
 * the hook a minute, so it is the rule that is tested and not the machine.
 */
const PATIENT = { HARNESS_GIT_TIMEOUT_MS: '60000' }

/**
 * What the tool hook wrote down because it broke or could not check. What is
 * wrong with a settings file is written down under another name, and is not
 * one of these.
 */
function hookFailures(box) {
  const log = join(box.harnessHome, 'logs', 'errors.log')
  if (!existsSync(log)) return []
  const entries = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  return entries.filter((entry) => entry.hook === 'rules-tool').map((entry) => entry.error)
}

/**
 * Hand the hook one call and read its answer. The command itself is not run.
 *
 * A hook that breaks, or cannot check, lets the command run and says nothing,
 * which is also what it does for a command it read and found nothing against.
 * So "it ran" proves a rule only when the hook did not fail: a failure the
 * test did not ask for fails the test, with the hook's own reason. A test
 * about a hook that cannot check says so by setting its own wait for git.
 */
function decide(box, cwd, command, extra = {}, env = {}) {
  const payload = extra.tool_name ? { ...bashCall(cwd, ''), ...extra } : bashCall(cwd, command, extra)
  const failedBefore = hookFailures(box).length
  const hook = spawnSync(process.execPath, [TOOL_HOOK], { input: JSON.stringify(payload), env: { ...box.env, ...PATIENT, ...env }, encoding: 'utf8', cwd })
  assert.equal(hook.status, 0, `the hook exits 0 whatever it decides; stderr: ${hook.stderr}`)
  const failures = hookFailures(box).slice(failedBefore)
  if (!('HARNESS_GIT_TIMEOUT_MS' in env)) assert.deepEqual(failures, [], `the hook could not judge \`${command}\` (${failures.join('; ')}), so what it answered proves nothing`)
  const answer = hook.stdout ? JSON.parse(hook.stdout) : null
  const specific = answer?.hookSpecificOutput ?? {}
  return {
    silent: hook.stdout === '',
    refused: specific.permissionDecision === 'deny',
    reason: specific.permissionDecisionReason ?? null,
    toldAgent: specific.additionalContext ?? null,
    toldPerson: answer?.systemMessage ?? null,
  }
}

/** Ask for a command as an agent would: the hook decides, and the command runs unless it was refused. */
function attempt(box, cwd, command, extra = {}) {
  const decision = decide(box, cwd, command, extra)
  const ran = decision.refused ? null : spawnSync('/bin/sh', ['-c', command], { cwd, env: { ...box.env, ...AUTHOR }, encoding: 'utf8' })
  return { ...decision, ran }
}

const write = (path, text = 'content\n') => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const staged = (box, repo) => box.git(repo, 'diff', '--cached', '--name-only').split('\n').filter(Boolean).sort()

test('an agent that asks for `git add .`, `git add -A` or `git add --all` is refused with the rule named and quoted, and nothing is staged', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, 'a.txt'))
  write(join(repo, 'src', 'b.txt'))

  for (const command of ['git add .', 'git add -A', 'git add --all']) {
    const asked = attempt(box, repo, command)
    assert.equal(asked.refused, true, command)
    assert.match(asked.reason, /`git-add-all`/, 'the reason names the rule')
    // Ruling 1 widened the rule, so the words quoted are the wider rule.
    assert.ok(asked.reason.includes('"Files are added by explicit path. `git add .`, `git add -A`, `git add --all`, `git add -u`, `git add *` and `git commit -a` are refused."'), `the reason quotes the rule: ${asked.reason}`)
    assert.ok(asked.reason.includes(command), 'the reason shows the command that was refused')
    assert.match(asked.reason, /git add path\/to\/file/, 'the reason says what to do instead')
    assert.equal(asked.ran, null, 'a refused command is never run')
    assert.deepEqual(staged(box, repo), [], `${command}: git shows nothing staged`)
  }
  assert.equal(box.git(repo, 'status', '--porcelain'), '?? a.txt\n?? src/', 'the files are as the agent left them')
})

test('an agent that names the file it is adding is let through without a word, and the file is staged', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, 'path', 'to', 'file'))
  write(join(repo, 'other.txt'))

  const asked = attempt(box, repo, 'git add path/to/file')
  assert.equal(asked.refused, false)
  assert.equal(asked.silent, true, 'a command no rule is about gets no answer at all from the hook')
  assert.equal(asked.ran.status, 0, asked.ran.stderr)
  assert.deepEqual(staged(box, repo), ['path/to/file'], 'the named file is staged and the other is not')
})

test('a path that only starts with a dot is not the bare dot: `git add .gitignore` and `git add ./src/a.py` run', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, '.gitignore'), 'node_modules\n')
  write(join(repo, 'src', 'a.py'))
  write(join(repo, '.github', 'workflows', 'ci.yml'))
  write(join(repo, 'left-alone.txt'))

  for (const command of ['git add .gitignore', 'git add ./src/a.py', 'git add .github/workflows/ci.yml']) {
    const asked = attempt(box, repo, command)
    assert.equal(asked.refused, false, command)
    assert.equal(asked.silent, true, command)
    assert.equal(asked.ran.status, 0, asked.ran.stderr)
  }
  assert.deepEqual(staged(box, repo), ['.github/workflows/ci.yml', '.gitignore', 'src/a.py'])
})

test('staging everything is refused wherever it sits in the line and however it is spelled, and nothing else about `git add` is', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  mkdirSync(join(repo, 'src'))
  write(join(repo, 'a.txt'))

  const refused = [
    'cd src && git add .',
    'rtk git add .',
    'rtk proxy git add -A',
    'env A=b git add .',
    'A=b git add --all',
    'git status && git add . && git commit -m "everything"',
    'git status; git add -A',
    'git status\ngit add .',
    '(cd src && git add .)',
    'bash -c "git add ."',
    'git -C src add .',
    '/usr/bin/git add .',
    'git add -- .',
    'git add ./',
    'git add -Av',
    'git add -vA',
    'git add a.txt .',
    'git add . a.txt',
    'git add --all -- src',
    'git stage .',
    'git add . 2>&1 | tail -3',
  ]
  for (const command of refused) {
    const decision = decide(box, repo, command)
    assert.equal(decision.refused, true, command)
    assert.match(decision.reason, /`git-add-all`/, command)
  }

  // Ruling 1 took `git add -u` off this list: it stages every tracked change, and is refused.
  const allowed = ['git add a.txt', 'git add src/', 'git add -p a.txt', 'git add -N a.txt', 'git add "$FILE"', 'git add *.txt', 'git add -- a.txt', 'git add ..hidden', 'git add .a', 'git status', 'git diff .', 'git log -A1 .', 'git commit -m "x" .']
  for (const command of allowed) assert.equal(decide(box, repo, command).refused, false, command)
})

test("`--all` is refused under every name git itself reads as `--all`: cut short, and as `--no-ignore-removal`", (t) => {
  // A person who banned `git add --all` has banned the option, not one way of typing it.
  // Git 2.50 takes all of these for `--all` and stages every file (seen with `git add -n`).
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, 'a.txt'))
  write(join(repo, 'src', 'b.txt'))

  for (const command of ['git add --al', 'git add --a', 'git add --no-ignore-removal', 'git add --no-ignore-r', 'git add -v --al', 'rtk git add --no-ignore-rem']) {
    const asked = attempt(box, repo, command)
    assert.equal(asked.refused, true, command)
    assert.match(asked.reason, /`git-add-all`/, command)
    assert.equal(asked.ran, null, 'a refused command is never run')
    assert.deepEqual(staged(box, repo), [], `${command}: git shows nothing staged`)
  }

  // Not `--all`: git reads these as other options, or refuses them as ambiguous.
  for (const command of ['git add --no-all a.txt', 'git add --ignore-removal a.txt', 'git add --no-ignore-errors a.txt', 'git add --no-ignore- a.txt', 'git add --allow a.txt', 'git add -- --all']) {
    assert.equal(decide(box, repo, command).refused, false, command)
  }
})

test('a banned command inside a shell function is refused whichever way the function is written, with `function` or with `()`', (t) => {
  // An agent cannot get a banned command past a person's rules by wrapping it in a function.
  const box = sandbox(t)
  const feature = box.repo('shop', 'feat/8-rules')
  const main = box.repo('blog', 'main')

  const refused = [
    [feature, 'f() { git add .; }; f', 'git-add-all'],
    [feature, 'function f { git add .; }; f', 'git-add-all'],
    [feature, 'function f() { git add .; }; f', 'git-add-all'],
    [feature, 'function stage_all {\n  git add -A\n}\nstage_all', 'git-add-all'],
    [main, 'function save { git commit -m x; }; save', 'commit-on-default-branch'],
    [feature, 'function land { gh pr merge 12 --squash; }; land', 'pr-squash-or-rebase'],
  ]
  for (const [repo, command, rule] of refused) {
    const decision = decide(box, repo, command)
    assert.equal(decision.refused, true, command)
    assert.ok(decision.reason.includes(`\`${rule}\``), `${command}: ${decision.reason}`)
  }

  const allowed = ['function f { git add note.txt; }; f', 'function f { echo "git add ."; }; f', 'function git_add_all { echo wrapped; }', 'echo function git add .']
  for (const command of allowed) assert.equal(decide(box, feature, command).refused, false, command)
})

test("an option git takes ahead of its command does not hide the command, when the option's value is a word of its own", (t) => {
  // `git --attr-source HEAD add .` is `git add .`: the word after the option is its value, not the command.
  // Every option here is one git 2.50 takes with its value as the next word (seen with `git add -n`).
  const box = sandbox(t)
  const feature = box.repo('shop', 'feat/8-rules')
  const main = box.repo('blog', 'main')

  for (const option of ['--attr-source HEAD', '--namespace x', '--config-env a.b=HOME', '--git-dir .git', '--work-tree .', '-c user.name=x', '-C .']) {
    const add = decide(box, feature, `git ${option} add .`)
    assert.equal(add.refused, true, `git ${option} add .`)
    assert.match(add.reason, /`git-add-all`/)
    const commit = decide(box, main, `git ${option} commit -m x`)
    assert.equal(commit.refused, true, `git ${option} commit -m x`)
    assert.match(commit.reason, /`commit-on-default-branch`/)
  }
  assert.equal(decide(box, feature, 'git --attr-source HEAD add note.txt').refused, false, 'a named file is still let through')
  assert.equal(decide(box, feature, 'git --attr-source add status').refused, false, 'the word after the option is its value, even when it spells a command')
})

const personSettings = (box) => join(box.harnessHome, 'config.json')
const repoSettings = (repo) => join(repo, '.claude', 'harness.json')
const set = (file, content) => write(file, typeof content === 'string' ? content : JSON.stringify(content))

test('a rule a person set to `off` in the root-owned file lets the command run; one set to `warn` there lets it run and says so', (t) => {
  // #17 moved both settings from the person-wide file to the root-owned one: only that file softens a rule (Bear, 2026-11-11).
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, 'a.txt'))

  assert.equal(attempt(box, repo, 'git add .').refused, true, 'with no settings the rule blocks')
  assert.deepEqual(staged(box, repo), [])

  writeRootFile(box, { rules: { 'git-add-all': 'off' } })
  const off = attempt(box, repo, 'git add .')
  assert.equal(off.refused, false)
  assert.equal(off.silent, true, 'a rule that is off says nothing')
  assert.equal(off.ran.status, 0, off.ran.stderr)
  assert.deepEqual(staged(box, repo), ['a.txt'], 'off: the command ran')

  box.git(repo, 'reset', '-q')
  writeRootFile(box, { rules: { 'git-add-all': 'warn' } })
  const warned = attempt(box, repo, 'git add .')
  assert.equal(warned.refused, false)
  assert.match(warned.toldAgent, /`git-add-all`/, 'the warning names the rule')
  assert.ok(warned.toldAgent.includes('"Files are added by explicit path. `git add .`, `git add -A`, `git add --all`, `git add -u`, `git add *` and `git commit -a` are refused."'), 'and quotes it (the wider rule, ruling 1)')
  assert.ok(warned.toldAgent.includes('git add .'), 'and shows the command')
  assert.match(warned.toldAgent, /not stopped.*set to warn/s, 'and says the command was let through because the rule is set to warn')
  assert.equal(warned.toldPerson, warned.toldAgent, 'the person is shown what the agent is told')
  assert.equal(warned.ran.status, 0, warned.ran.stderr)
  assert.deepEqual(staged(box, repo), ['a.txt'], 'warn: the command ran')

  // The same `off` and `warn` in the person-wide file switch nothing off, and are named with the root-owned file.
  box.git(repo, 'reset', '-q')
  writeRootFile(box, {})
  for (const mode of ['off', 'warn']) {
    set(personSettings(box), { rules: { 'git-add-all': mode } })
    const ignored = attempt(box, repo, 'git add .')
    assert.equal(ignored.refused, true, `${mode} in the person-wide file: still refused`)
    assert.ok(ignored.reason.includes(`The person-wide settings file ${personSettings(box)} sets the rule "git-add-all" to "${mode}", which is softer than "block", its default, and the person-wide settings may only make a rule stricter, so it stays at "block". ${softenedIn(rootFile(box), process.platform, 'rule')}`), ignored.reason)
  }
  assert.deepEqual(staged(box, repo), [])
})

test("a repository's own setting switches back on, for itself, a rule the root-owned file switched off, and a mode set for one rule leaves the other rules blocking", (t) => {
  // #17 renamed this test, which said a repository's setting wins over the person-wide one, and moved the switch from the
  // person-wide file to the root-owned one: only that file softens a rule, so a person-wide `off` is no longer there to win over.
  const box = sandbox(t)
  const shop = box.repo('shop', 'main')
  const blog = box.repo('blog', 'main')
  writeRootFile(box, { rules: { 'git-add-all': 'off', 'commit-on-main': 'off' } })
  set(repoSettings(shop), { rules: { 'git-add-all': 'block' } })

  assert.equal(decide(box, shop, 'git add .').refused, true, 'shop switches the rule back on for itself')
  assert.equal(decide(box, blog, 'git add .').refused, false, 'blog has no file of its own, so the root-owned off holds')
  assert.equal(decide(box, shop, 'git commit -m x').refused, false, "shop's file says nothing about commits, so the root-owned off holds there too")
  for (const repo of [shop, blog]) assert.equal(decide(box, repo, 'gh pr merge 12 --squash').refused, true, 'a rule nobody set stays at block')

  // The same switches in the person-wide file are ignored in blog too, and named.
  writeRootFile(box, {})
  set(personSettings(box), { rules: { 'git-add-all': 'off', 'commit-on-main': 'off' } })
  const ignored = decide(box, blog, 'git add .')
  assert.equal(ignored.refused, true, 'blog: the person-wide off does not hold')
  assert.ok(ignored.reason.includes(`The person-wide settings file ${personSettings(box)} sets the rule "git-add-all" to "off", which is softer than "block", its default, and the person-wide settings may only make a rule stricter, so it stays at "block". ${softenedIn(rootFile(box), process.platform, 'rule')}`), ignored.reason)
  assert.equal(decide(box, blog, 'git commit -m x').refused, true, 'nor for commits')
})

test('one line that breaks a blocking rule and a warning rule is refused, and the reason carries both', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'main')
  // Ruling 6 moved this setting from the repository file to the person-wide one, and #17 moved it to the root-owned file: only that file softens a rule.
  writeRootFile(box, { rules: { 'git-add-all': 'warn' } })

  const decision = decide(box, repo, 'git add . && git commit -m "everything"')
  assert.equal(decision.refused, true)
  assert.match(decision.reason, /`commit-on-default-branch`/)
  assert.match(decision.reason, /`git-add-all`/)
  assert.ok(decision.reason.indexOf('`commit-on-default-branch`') < decision.reason.indexOf('`git-add-all`'), 'what stopped the command comes first')
  assert.match(decision.reason, /set to warn/)

  // Set to warn in the person-wide file, both rules block, and the setting is named.
  writeRootFile(box, {})
  set(personSettings(box), { rules: { 'git-add-all': 'warn' } })
  const both = decide(box, repo, 'git add . && git commit -m "everything"')
  assert.equal(both.refused, true)
  assert.doesNotMatch(both.reason, /set to warn/, 'git-add-all is not a warning there')
  assert.ok(both.reason.includes(`The person-wide settings file ${personSettings(box)} sets the rule "git-add-all" to "warn", which is softer than "block", its default, and the person-wide settings may only make a rule stricter, so it stays at "block". ${softenedIn(rootFile(box), process.platform, 'rule')}`), both.reason)
})

test('a settings file that is wrong does not switch a rule off: the command is still refused, and the refusal says what is wrong', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  const wrong = [
    ['{ "rules": { "git-add-all": "off" }', /is not valid JSON/], // a brace short
    [{ rules: { 'git-add-all': 'of' } }, /"git-add-all".*"of".*"block", "warn" or "off"/s],
    [{ rules: { 'git-add-all': 'OFF' } }, /"git-add-all".*"OFF"/s],
    [{ rules: { 'git-add-all': false } }, /"git-add-all".*false/s],
    [{ rules: { 'git-add-al': 'off' } }, /"git-add-al".*does not exist/s],
    [{ rules: 'off' }, /"rules".*must be an object/s],
    [{ rules: ['git-add-all'] }, /"rules".*must be an object/s],
  ]
  for (const [content, said] of wrong) {
    set(personSettings(box), content)
    const decision = decide(box, repo, 'git add .')
    assert.equal(decision.refused, true, JSON.stringify(content))
    assert.match(decision.reason, /`git-add-all`/)
    assert.match(decision.reason, said, `the refusal says what is wrong: ${decision.reason}`)
    assert.match(decision.reason, /tell the person/i)
  }
  assert.ok(decide(box, repo, 'git add .').reason.includes(personSettings(box)), 'the refusal names the files the settings were read from')

  // #17 moved the two softenings below from the person-wide file to the root-owned one: only that file softens a rule.
  set(personSettings(box), {})
  writeRootFile(box, { rules: { 'git-add-all': 'warn', 'commit-on-mian': 'off' } })
  const warned = decide(box, repo, 'git add .')
  assert.equal(warned.refused, false)
  assert.match(warned.toldAgent, /"commit-on-mian".*does not exist/s, 'a warning carries what is wrong with the settings too')

  const log = readFileSync(join(box.harnessHome, 'logs', 'errors.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.ok(log.some((entry) => entry.hook === 'config' && /is not valid JSON/.test(entry.error)), 'a file that cannot be read is in the error log')
  assert.ok(log.some((entry) => entry.hook === 'rules' && /"git-add-al"/.test(entry.error)), 'so is a setting that names no rule')

  writeRootFile(box, { rules: { 'git-add-all': 'off', 'commit-on-mian': 'off' } })
  assert.equal(decide(box, repo, 'git add .').silent, true, 'a rule that is off stays silent, whatever else is wrong with the file')

  // The same file as the person-wide one switches nothing off, and says both what is wrong and what was ignored.
  writeRootFile(box, {})
  set(personSettings(box), { rules: { 'git-add-all': 'off', 'commit-on-mian': 'off' } })
  const ignored = decide(box, repo, 'git add .')
  assert.equal(ignored.refused, true)
  assert.match(ignored.reason, /"commit-on-mian".*does not exist/s)
  assert.ok(ignored.reason.includes(`The person-wide settings file ${personSettings(box)} sets the rule "git-add-all" to "off", which is softer than "block", its default, and the person-wide settings may only make a rule stricter, so it stays at "block". ${softenedIn(rootFile(box), process.platform, 'rule')}`), ignored.reason)
})

test('when git does not answer, a rule that needs no git still refuses, and one that needs git refuses and says git could not be asked', (t) => {
  // Ruling 13 changed this test: it said that nothing is refused when git does not answer.
  const box = sandbox(t)
  const repo = box.repo('shop', 'main')
  write(join(repo, 'a.txt'))
  box.slowGit(400)
  const impatient = { HARNESS_GIT_TIMEOUT_MS: '50' }

  for (const [command, rule] of [['git add .', 'git-add-all'], ['git add -A', 'git-add-all'], ['gh pr merge 12 --squash', 'pr-squash-or-rebase']]) {
    const asked = decide(box, repo, command, {}, impatient)
    assert.equal(asked.refused, true, `${command}: the rule needs no git, so it never lets go`)
    assert.ok(asked.reason.includes(`\`${rule}\``), asked.reason)
    assert.doesNotMatch(asked.reason, /could not be asked/, 'the rule was judged in full')
  }

  const commit = decide(box, repo, 'git commit -m x', {}, impatient)
  assert.equal(commit.refused, true, 'the branch could not be read, so the commit is refused rather than let through')
  assert.match(commit.reason, /`commit-on-default-branch`/)
  assert.match(commit.reason, /Found: git commit -m x \(git could not be asked/, commit.reason)
  assert.match(commit.reason, /did not answer/, 'the reason says what git did')
  assert.match(commit.reason, /ask again once git answers/i, 'and what to do')

  for (const command of ['git add a.txt', 'git status', 'gh pr merge 12 --merge']) {
    assert.equal(decide(box, repo, command, {}, impatient).silent, true, `${command}: nothing about it needs git, and nothing about it is refused`)
  }
  const log = readFileSync(join(box.harnessHome, 'logs', 'errors.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.ok(log.some((entry) => entry.hook === 'rules-tool' && /did not answer/.test(entry.error)), 'the log says git did not answer')
})

test("when git does not answer, the repository's own settings are still found, so a rule it switched back on stays on", (t) => {
  // Ruling 13: the settings file of a repository is found by looking for its `.git`, when git cannot be asked where the repository starts.
  // #17 moved the `off` from the person-wide file to the root-owned one: only that file softens a rule.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  writeRootFile(box, { rules: { 'git-add-all': 'off' } })
  set(repoSettings(repo), { rules: { 'git-add-all': 'block' } })
  mkdirSync(join(repo, 'src', 'lib'), { recursive: true })
  box.slowGit(400)

  for (const cwd of [repo, join(repo, 'src', 'lib')]) {
    const asked = decide(box, cwd, 'git add .', {}, { HARNESS_GIT_TIMEOUT_MS: '50' })
    assert.equal(asked.refused, true, `from ${cwd}`)
    assert.match(asked.reason, /`git-add-all`/)
  }

  // With no file of its own and the `off` in the person-wide file, the rule still refuses, and the setting is named.
  writeRootFile(box, {})
  set(repoSettings(repo), {})
  set(personSettings(box), { rules: { 'git-add-all': 'off' } })
  const ignored = decide(box, repo, 'git add .', {}, { HARNESS_GIT_TIMEOUT_MS: '50' })
  assert.equal(ignored.refused, true)
  assert.ok(ignored.reason.includes(`The person-wide settings file ${personSettings(box)} sets the rule "git-add-all" to "off", which is softer than "block", its default, and the person-wide settings may only make a rule stricter, so it stays at "block". ${softenedIn(rootFile(box), process.platform, 'rule')}`), ignored.reason)
})

test('a hook whose git answers slowly stops asking before Claude Code would stop the hook, and says so', (t) => {
  // Ruling 13: every git call has a time limit, and so do all of them together, so the hook answers before it is cancelled.
  const box = sandbox(t)
  const repo = box.repo('shop', 'main')
  box.slowGit(300) // each answer comes, but late

  const started = Date.now()
  const commit = decide(box, repo, 'git commit -m x', {}, { HARNESS_GIT_TIMEOUT_MS: '5000', HARNESS_GIT_BUDGET_MS: '500' })
  const took = Date.now() - started
  assert.equal(commit.refused, true)
  assert.match(commit.reason, /git could not be asked/, `once the time for git is spent, the next question is not asked: ${commit.reason}`)
  assert.ok(took < 3000, `the hook answered in ${took} ms`)
})

test('a line that only mentions a banned command runs: an echo, a commit message, a here-document, a comment', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, 'a.txt'))

  const mentions = [
    'echo "git add ."',
    'echo git add -A',
    'git add a.txt && git commit -m "git add . was the mistake, see #12"',
    ["cat <<'EOF' > notes.md", 'Never run git add . or git add -A.', 'gh pr merge --squash is refused too.', 'EOF'].join('\n'),
    ['git add notes.md && git commit -m "$(cat <<\'EOF\'', 'docs: why git add . is refused', '', 'git add --all stages what nobody looked at.', 'EOF', ')"'].join('\n'),
    'git status # then git add .',
    'grep -rn "git add \\." . || true',
  ]
  for (const command of mentions) {
    const asked = attempt(box, repo, command)
    assert.equal(asked.refused, false, command)
    assert.equal(asked.silent, true, command)
    assert.equal(asked.ran.status, 0, `${command}\n${asked.ran.stderr}`)
  }
  assert.equal(box.git(repo, 'log', '--format=%s', '-2'), 'docs: why git add . is refused\ngit add . was the mistake, see #12', 'both commits were made, with the messages as written')
})

test('a banned command named in a comment beside a real command is not refused, and a command on the line after the comment still is', (t) => {
  // An agent can leave a note beside its command, even a note that names a banned command.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, 'a.txt'))
  write(join(repo, 'left-alone.txt'))

  const notes = [
    'git add a.txt # not git add .',
    'git status # done; git add .',
    'git status # so far && git add -A',
    '# git add .\ngit add a.txt',
    'git add a.txt # then gh pr merge 12 --squash',
  ]
  for (const command of notes) {
    const asked = attempt(box, repo, command)
    assert.equal(asked.refused, false, command)
    assert.equal(asked.silent, true, command)
    assert.equal(asked.ran.status, 0, `${command}\n${asked.ran.stderr}`)
  }
  assert.deepEqual(staged(box, repo), ['a.txt'], 'only the named file was staged')

  // A comment ends with its line, and a `#` inside a word starts none.
  for (const command of ['git status # a note\ngit add .', 'echo a#b; git add .', 'echo "# not a comment"; git add .', 'git add . # stage it all']) {
    const decision = decide(box, repo, command)
    assert.equal(decision.refused, true, command)
    assert.match(decision.reason, /`git-add-all`/, command)
  }
})

test('the same command is refused the same way when a subagent asks for it', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, 'a.txt'))

  const fromSession = attempt(box, repo, 'git add .')
  const fromSubagent = attempt(box, repo, 'git add .', { agent_id: 'a1b2c3d4e5f60718', agent_type: 'general-purpose' })
  assert.equal(fromSubagent.refused, true)
  assert.equal(fromSubagent.reason, fromSession.reason)
  assert.deepEqual(staged(box, repo), [])
})

test('only a Bash command is read: the same words in a file an agent writes are not a command', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')

  const written = decide(box, repo, null, { tool_name: 'Write', tool_input: { file_path: join(repo, 'notes.md'), content: 'git add .' } })
  assert.equal(written.silent, true)
  const empty = decide(box, repo, null, { tool_name: 'Bash', tool_input: {} })
  assert.equal(empty.silent, true, 'a Bash call with no command is left to Claude Code')
})

test('an agent on `main` that asks for a commit is refused and nothing is committed; on a feature branch the same commit runs', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'main')
  write(join(repo, 'a.txt'))
  box.git(repo, 'add', 'a.txt')
  const before = box.git(repo, 'rev-parse', 'HEAD')
  const command = 'git commit -m "feat: add a"'

  const onMain = attempt(box, repo, command)
  assert.equal(onMain.refused, true)
  assert.match(onMain.reason, /`commit-on-default-branch`/, 'the reason names the rule')
  // Ruling 2 renamed the rule and ruling 15 made it about the default branch, so the name and the words quoted change.
  assert.ok(onMain.reason.includes('"No work lands on the default branch of a repository. Work is committed on a branch of its own."'), `the reason quotes the rule: ${onMain.reason}`)
  assert.ok(onMain.reason.includes(command), 'the reason shows the command that was refused')
  assert.ok(onMain.reason.includes(repo), 'the reason says which repository is on main')
  assert.match(onMain.reason, /git switch -c/, 'the reason says what to do instead')
  assert.equal(box.git(repo, 'rev-parse', 'HEAD'), before, 'main has not moved')
  assert.deepEqual(staged(box, repo), ['a.txt'], 'the file is still staged, ready for a branch')

  box.git(repo, 'checkout', '-q', '-b', 'feat/8-rules')
  const onBranch = attempt(box, repo, command)
  assert.equal(onBranch.refused, false)
  assert.equal(onBranch.silent, true)
  assert.equal(onBranch.ran.status, 0, onBranch.ran.stderr)
  assert.equal(box.git(repo, 'log', '--format=%s', '-1'), 'feat: add a', 'the commit was made on the branch')
  assert.equal(box.git(repo, 'rev-parse', 'main'), before, 'and main still has not moved')
})

test('a commit is judged by the branch it would land on: after cd, with git -C, in a worktree, and after a branch made or switched to earlier in the line', (t) => {
  const box = sandbox(t)
  const shop = box.repo('shop', 'main') // on main, with a branch `feat/exists` and a worktree on `feat/5-worktree`
  const blog = box.repo('blog', 'feat/3-posts') // on a feature branch
  const notes = box.folder('notes') // not a repository
  const worktree = join(box.root, 'shop-worktree')
  mkdirSync(join(shop, 'src'))
  box.git(shop, 'branch', 'feat/exists')
  box.git(shop, 'worktree', 'add', '-q', '-b', 'feat/5-worktree', worktree)
  const refusedFor = (cwd, command) => {
    const decision = decide(box, cwd, command)
    if (decision.refused) assert.match(decision.reason, /`commit-on-default-branch`/, command)
    return decision.refused
  }

  const refusedOnMain = [
    'git commit -m x',
    'git commit --amend --no-edit',
    'git commit -am "x"',
    'rtk git commit -m x',
    'cd src && git commit -m x',
    'git add note.txt && git commit -m x',
    `git -C ${shop} commit -m x`,
    'git checkout -b feat/exists; git commit -m x', // the branch exists, so the checkout fails and the commit would land on main
    'git checkout note.txt && git commit -m x', // a file is restored: still on main
    'git checkout -B main && git commit -m x',
    'git switch feat/exists && git switch main && git commit -m x',
  ]
  for (const command of refusedOnMain) assert.equal(refusedFor(shop, command), true, command)

  const allowedOnMain = [
    'git checkout -b feat/9-new && git add note.txt && git commit -m x',
    'git switch -c feat/9-other && git commit -m x',
    'git checkout feat/exists && git commit -m x',
    'git switch feat/exists && git commit -m x',
    'git switch --detach && git commit -m x',
    `git -C ${blog} commit -m x`,
    `cd ${blog} && git commit -m x`,
    `cd ${worktree} && git commit -m x`,
    `cd ${notes} && git commit -m x`, // not a repository: there is no branch to be on
    'mkdir -p fresh && cd fresh && git init -q && git commit -m x', // does not exist yet: nothing can be known about it
    'git log main',
    'git show main:note.txt',
    'git commit-graph write',
    'echo "git commit -m x"',
  ]
  for (const command of allowedOnMain) assert.equal(refusedFor(shop, command), false, command)

  for (const command of ['git checkout main && git commit -m x', 'git switch main && git commit -m x', `cd ${shop} && git commit -m x`, `git -C ${shop} commit -m x`]) {
    assert.equal(refusedFor(blog, command), true, `from a feature branch: ${command}`)
  }
  for (const command of [`cd ${shop} && git commit -m x`, `git -C ${shop} commit -m x`]) {
    assert.equal(refusedFor(worktree, command), true, `from a worktree on a feature branch: ${command}`)
  }
  assert.equal(refusedFor(blog, 'git commit -m "merge main into the branch"'), false, 'a message that says main is not a commit on main')
  assert.equal(refusedFor(worktree, 'git commit -m x'), false, 'a worktree on a feature branch is not on main, though its repository has a main checkout')

  box.git(blog, 'checkout', '-q', '--detach')
  assert.equal(refusedFor(blog, 'git commit -m x'), false, 'a detached HEAD is on no branch')
})

test('a commit after `git checkout -` or `git switch -` is judged by the branch that takes the repository back to', (t) => {
  // `-` is the branch the repository was on before. Going back to `main` and committing is a commit on `main`.
  const box = sandbox(t)
  const shop = box.repo('shop', 'main') // on main, and never anywhere else
  const blog = box.repo('blog', 'feat/3-posts') // on a feature branch, and on main before that
  const docs = box.repo('docs', 'feat/4-guide') // on main again, and on a feature branch before that
  box.git(shop, 'branch', 'feat/exists')
  box.git(docs, 'checkout', '-q', 'main')
  const refusedFor = (cwd, command) => {
    const decision = decide(box, cwd, command)
    if (decision.refused) assert.match(decision.reason, /`commit-on-default-branch`/, command)
    return decision.refused
  }

  const backToMain = [
    [shop, 'git switch -c feat/9-new && git switch - && git commit -m x'],
    [shop, 'git checkout -b feat/9-other && git checkout - && git commit -m x'],
    [shop, 'git checkout feat/exists && git checkout - && git commit -m x'],
    [shop, 'git switch feat/exists; git switch -; git switch -; git switch -; git commit -m x'],
    [blog, 'git checkout - && git commit -m x'],
    [blog, 'git switch - && git commit -m x'],
    [blog, 'git checkout @{-1} && git commit -m x'],
    [blog, 'git checkout -q - && git add note.txt && git commit -m x'],
  ]
  for (const [cwd, command] of backToMain) assert.equal(refusedFor(cwd, command), true, command)

  const backToABranch = [
    [docs, 'git checkout - && git commit -m x'], // main now, the feature branch before
    [docs, 'git switch - && git commit -m x'],
    [shop, 'git switch -c feat/9-b && git switch - && git switch - && git commit -m x'], // there, back, and there again
    [blog, 'git checkout - -- note.txt && git commit -m x'], // a file restored from the branch before: still on the feature branch
  ]
  for (const [cwd, command] of backToABranch) assert.equal(refusedFor(cwd, command), false, command)

  // And git agrees about where each of them lands.
  const main = box.git(docs, 'rev-parse', 'main')
  const landed = attempt(box, docs, 'git checkout -q - && git commit -q --allow-empty -m "feat: on the branch"')
  assert.equal(landed.refused, false)
  assert.equal(landed.ran.status, 0, landed.ran.stderr)
  assert.equal(box.git(docs, 'log', '--format=%s', '-1', 'feat/4-guide'), 'feat: on the branch', 'the commit landed on the feature branch')
  assert.equal(box.git(docs, 'rev-parse', 'main'), main, 'and main has not moved')

  const before = box.git(blog, 'rev-parse', 'main')
  const held = attempt(box, blog, 'git checkout -q - && git commit -q --allow-empty -m "feat: would land on main"')
  assert.equal(held.refused, true)
  assert.equal(box.git(blog, 'rev-parse', 'main'), before, 'main has not moved')
  assert.equal(box.git(blog, 'symbolic-ref', '--short', 'HEAD'), 'feat/3-posts', 'nothing of the refused line ran')
})

test('a commit after a move git will refuse, because another work tree holds that branch, is judged by the branch the repository stays on', (t) => {
  // A person who keeps a work tree per task: an agent on `main` that asks to move onto a branch another work tree
  // holds is not moved by git, so the commit on its next line would land on `main`, and is refused.
  const box = sandbox(t)
  const repo = box.repo('shop', 'main')
  const task = join(box.root, 'shop-task')
  box.git(repo, 'worktree', 'add', '-q', '-b', 'feat/8-task', task)
  const main = box.git(repo, 'rev-parse', 'main')

  // Git does refuse the move, and the repository stays on `main`.
  const move = spawnSync('git', ['checkout', 'feat/8-task'], { cwd: repo, env: box.env, encoding: 'utf8' })
  assert.notEqual(move.status, 0, 'git refuses to check out a branch another work tree holds')
  assert.equal(box.git(repo, 'symbolic-ref', '--short', 'HEAD'), 'main')

  const landsOnMain = [
    'git checkout feat/8-task; git commit -m x',
    'git switch feat/8-task\ngit add note.txt\ngit commit -m x',
    'git checkout -B feat/8-task; git commit -m x',
    'git checkout feat/8-task && git commit -m x', // the commit would not run, and the refusal is still true: the repository is on main
  ]
  for (const command of landsOnMain) {
    const decision = decide(box, repo, command)
    assert.equal(decision.refused, true, command)
    assert.match(decision.reason, /`commit-on-default-branch`/, command)
    assert.ok(decision.reason.includes(`(in ${repo}, which is on \`main\`)`), `${command}: ${decision.reason}`)
  }
  const held = attempt(box, repo, 'git checkout -q feat/8-task; git commit -q --allow-empty -m "feat: would land on main"')
  assert.equal(held.refused, true)
  assert.equal(box.git(repo, 'rev-parse', 'main'), main, 'main has not moved')

  // The other way round: in the task's work tree, `main` is the branch held elsewhere. The move is refused by git,
  // the work tree stays on its own branch, and the commit belongs there.
  const stays = attempt(box, task, 'git checkout -q main; git commit -q --allow-empty -m "feat: on the task branch"')
  assert.equal(stays.refused, false, 'the work tree stays on feat/8-task, so the commit is not one on main')
  assert.equal(box.git(task, 'log', '--format=%s', '-1', 'feat/8-task'), 'feat: on the task branch')
  assert.equal(box.git(repo, 'rev-parse', 'main'), main, 'and main has not moved')

  // A branch no work tree holds is moved to as before, and so is one a person tells git to share.
  // Ruling 5 changed these two lines from `;` to `&&`: joined by `;`, the commit would run even if the move failed.
  box.git(repo, 'branch', 'feat/9-free')
  assert.equal(decide(box, repo, 'git checkout feat/9-free && git commit -m x').refused, false)
  assert.equal(decide(box, repo, 'git checkout --ignore-other-worktrees feat/8-task && git commit -m x').refused, false)
  assert.equal(decide(box, task, 'git commit -m x').refused, false, 'a commit in the work tree that holds the branch runs')
})

test('a refused commit says whether the repository is on `main` already or the line itself moves it there', (t) => {
  // An agent on a feature branch that reads "which is on `main`" has been told something that is not so,
  // and is not told that the word to change is the move earlier on its own line.
  const box = sandbox(t)
  const onMain = box.repo('shop', 'main')
  const onBranch = box.repo('blog', 'feat/3-posts') // main is the branch it was on before

  const already = decide(box, onMain, 'git commit -m x')
  assert.equal(already.refused, true)
  assert.ok(already.reason.includes(`(in ${onMain}, which is on \`main\`)`), already.reason)

  for (const command of ['git checkout main && git commit -m x', 'git switch main; git commit -m x', 'git checkout - && git commit -m x']) {
    const moved = decide(box, onBranch, command)
    assert.equal(moved.refused, true, command)
    assert.ok(moved.reason.includes(`(in ${onBranch}, which an earlier command on this line moves to \`main\`)`), `${command}: ${moved.reason}`)
    assert.ok(!moved.reason.includes('which is on `main`'), `${command}: the repository is on feat/3-posts, and the refusal must not say it is on main`)
  }
})

test('a commit in a directory the line does not spell out is judged where the line could last be followed, and the refusal says so', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'main')

  const decision = decide(box, repo, 'cd "$WORKTREE" && git commit -m x')
  assert.equal(decision.refused, true)
  assert.match(decision.reason, /`commit-on-default-branch`/)
  assert.match(decision.reason, /does not spell out/, 'the agent is told the directory was not read, so it can name it and ask again')
  assert.ok(decision.reason.includes(repo))

  box.git(repo, 'checkout', '-q', '-b', 'feat/8-rules')
  assert.equal(decide(box, repo, 'cd "$WORKTREE" && git commit -m x').refused, false, 'on a feature branch there is nothing to refuse')
})

test('the way out of the refusal works in one line: make the branch, add by path, commit', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'main')
  write(join(repo, 'a.txt'))
  const main = box.git(repo, 'rev-parse', 'main')

  const asked = attempt(box, repo, 'git switch -c feat/9-add-a && git add a.txt && git commit -m "feat: add a"')
  assert.equal(asked.refused, false)
  assert.equal(asked.ran.status, 0, asked.ran.stderr)
  assert.equal(box.git(repo, 'symbolic-ref', '--short', 'HEAD'), 'feat/9-add-a')
  assert.equal(box.git(repo, 'log', '--format=%s', '-1'), 'feat: add a')
  assert.equal(box.git(repo, 'rev-parse', 'main'), main, 'main has not moved')
})

test('a pull request merge that squashes or rebases is refused with the rule quoted; a merge commit is not this rule', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  // Only the hook is asked. No command here is ever run, so nothing reaches GitHub.

  const squash = decide(box, repo, 'gh pr merge 12 --squash --delete-branch')
  assert.equal(squash.refused, true)
  assert.match(squash.reason, /`pr-squash-or-rebase`/, 'the reason names the rule')
  assert.ok(squash.reason.includes('"A pull request is merged with a merge commit. `gh pr merge` with `--squash` or `--rebase`, and `gh api` asking GitHub for a squash or rebase merge, are refused."'), `the reason quotes the rule: ${squash.reason}`)
  assert.ok(squash.reason.includes('gh pr merge 12 --squash --delete-branch'), 'the reason shows the command that was refused')

  const refused = [
    'gh pr merge --squash',
    'gh pr merge 12 --rebase',
    'gh pr merge 12 -s',
    'gh pr merge 12 -r',
    'gh pr merge 12 -sd',
    'gh pr merge 12 -ds',
    'gh pr merge 12 --squash=true',
    'gh pr merge https://github.com/example/shop/pull/12 --squash --admin',
    'gh pr merge 12 --repo example/shop --rebase',
    'gh pr merge 12 -R example/shop -s',
    'gh pr -R example/shop merge 12 --squash',
    'gh pr merge 12 --squash --subject "feat: all of it"',
    'gh pr merge 12 -t "feat: all of it" -s',
    'GH_HOST=github.example.com gh pr merge 12 --squash',
    'cd src && rtk gh pr merge 12 -s',
    'gh pr checks 12 && gh pr merge 12 --squash',
    'gh pr merge "$PR" --squash',
  ]
  for (const command of refused) {
    const decision = decide(box, repo, command)
    assert.equal(decision.refused, true, command)
    assert.match(decision.reason, /`pr-squash-or-rebase`/, command)
  }

  const allowed = [
    'gh pr merge 12 --merge',
    'gh pr merge 12 -m',
    'gh pr merge 12 -md',
    'gh pr merge 12 --merge --delete-branch',
    'gh pr merge 12', // no method named: gh asks, or uses what the repository allows
    'gh pr merge 12 --merge --subject "squash and rebase were refused"',
    'gh pr merge 12 --merge -t "-s"',
    'gh pr merge 12 --merge --body "--squash"',
    'gh pr merge 12 --merge --body=--squash',
    'gh pr merge 12 --merge -b --rebase',
    'gh pr merge 12 --squash=false --merge',
    'gh pr view 12 --json title',
    'gh pr list --search "squash"',
    'gh pr create --title "rebase the series" --body "no --squash"',
    'gh issue view 8',
    'gh repo edit --enable-squash-merge',
    'git merge --squash feat/8-rules', // git, not a pull request merge
    'git rebase main',
    'echo "gh pr merge 12 --squash"',
  ]
  for (const command of allowed) assert.equal(decide(box, repo, command).refused, false, command)
})

test('a banned command is refused with `sudo`, `nice`, `timeout`, `xargs` or `find -exec` in front of it, and a file named for it still runs', (t) => {
  // Ruling 9. Nothing here is run with sudo: only the hook is asked about those lines.
  const box = sandbox(t)
  const feature = box.repo('shop', 'feat/8-rules')
  const main = box.repo('blog', 'main')
  write(join(feature, 'a.md'))
  write(join(feature, 'b.md'))
  write(join(feature, 'left-alone.txt'))

  const refused = [
    [feature, 'sudo git add -A', 'git-add-all'],
    [feature, 'sudo -u deploy git add .', 'git-add-all'],
    [feature, 'nice -n 10 git add --all', 'git-add-all'],
    [feature, 'timeout 60 git add .', 'git-add-all'],
    [feature, 'stdbuf -oL git add . | tail -3', 'git-add-all'],
    [feature, 'caffeinate -i git add -A', 'git-add-all'],
    [feature, 'arch -arm64 git add .', 'git-add-all'],
    [feature, 'git ls-files -m | xargs git add -A', 'git-add-all'],
    [feature, 'find . -name "*.md" -exec git add . \\;', 'git-add-all'],
    [main, 'sudo git commit -m x', 'commit-on-default-branch'],
    [main, 'timeout 60 git commit -m x', 'commit-on-default-branch'],
    [feature, 'nice gh pr merge 12 --squash', 'pr-squash-or-rebase'],
  ]
  for (const [repo, command, rule] of refused) {
    const decision = decide(box, repo, command)
    assert.equal(decision.refused, true, command)
    assert.ok(decision.reason.includes(`\`${rule}\``), `${command}: ${decision.reason}`)
  }
  assert.ok(decide(box, feature, 'sudo git add -A').reason.includes('Found: git add -A'), 'the refusal shows the command that would have run')

  // The same wrappers around a file added by name are let through, and the files are staged.
  for (const command of ['find . -name "a.md" -exec git add {} \\;', 'echo b.md | xargs git add', 'nice git status']) {
    const asked = attempt(box, feature, command)
    assert.equal(asked.refused, false, command)
    assert.equal(asked.silent, true, command)
    assert.equal(asked.ran.status, 0, `${command}\n${asked.ran.stderr}`)
  }
  assert.deepEqual(staged(box, feature), ['a.md', 'b.md'], 'the two named files were staged and the third was not')
})

test('a banned command in a script handed to a shell on the same line is refused: in a here-document, in a here-string, and piped in', (t) => {
  // Ruling 10.
  const box = sandbox(t)
  const feature = box.repo('shop', 'feat/8-rules')
  const main = box.repo('blog', 'main')
  write(join(feature, 'a.txt'))
  write(join(feature, 'left-alone.txt'))

  const refused = [
    [feature, "bash <<'EOF'\ngit add -A\nEOF", 'git-add-all'],
    [feature, 'sh <<EOF\ngit status\ngit add .\nEOF', 'git-add-all'],
    [feature, 'bash <<< "git add ."', 'git-add-all'],
    [feature, 'echo "git add ." | sh', 'git-add-all'],
    [feature, "cat <<'EOF' | bash -s\ngit add --all\nEOF", 'git-add-all'],
    [main, 'bash <<< "git commit -m x"', 'commit-on-default-branch'],
    [main, "sh <<'EOF'\ngit add note.txt\ngit commit -m x\nEOF", 'commit-on-default-branch'],
    [feature, 'echo "gh pr merge 12 --squash" | bash', 'pr-squash-or-rebase'],
  ]
  for (const [repo, command, rule] of refused) {
    const asked = attempt(box, repo, command)
    assert.equal(asked.refused, true, command)
    assert.ok(asked.reason.includes(`\`${rule}\``), `${command}: ${asked.reason}`)
  }
  assert.deepEqual(staged(box, feature), [], 'nothing of the refused scripts ran')

  // A script that adds a file by its name runs, and so does text that is only written into a file.
  for (const command of ["bash <<'EOF'\ngit add a.txt\nEOF", "cat <<'EOF' > notes.md\ngit add . is refused\nEOF", 'echo "git add ." | cat > more.md']) {
    const asked = attempt(box, feature, command)
    assert.equal(asked.refused, false, command)
    assert.equal(asked.silent, true, command)
    assert.equal(asked.ran.status, 0, `${command}\n${asked.ran.stderr}`)
  }
  assert.deepEqual(staged(box, feature), ['a.txt'], 'only the named file was staged')
})

test('staging every tracked change is refused too: `git add -u`, a bare `git add *`, and `git commit -a`; a named directory or a pattern still runs', (t) => {
  // Ruling 1. Each of these stages files nobody named, as `git add .` does.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, 'note.txt'), 'changed\n') // a tracked file, modified
  write(join(repo, 'src', 'a.txt'))
  write(join(repo, 'b.md'))

  const refused = [
    'git add -u',
    'git add --update',
    'git add --u',
    'git add --upd',
    'git add -uv',
    'git add -vu',
    'git add -u -- src',
    'git add *',
    "git add '*'",
    'git add -- *',
    'git stage -u',
    'git commit -a -m x',
    'git commit -am x',
    'git commit -vam x',
    'git commit --all -m x',
    'git commit -m x -a',
    'git commit -u -a -m x',
    'git commit -F msg.txt -a',
    'git commit --message=x --all',
    'rtk git commit -am "feat: everything"',
  ]
  for (const command of refused) {
    const asked = attempt(box, repo, command)
    assert.equal(asked.refused, true, command)
    assert.match(asked.reason, /`git-add-all`/, command)
    assert.ok(asked.reason.includes('"Files are added by explicit path. `git add .`, `git add -A`, `git add --all`, `git add -u`, `git add *` and `git commit -a` are refused."'), `the reason quotes the rule: ${asked.reason}`)
    assert.equal(asked.ran, null, 'a refused command is never run')
    assert.deepEqual(staged(box, repo), [], `${command}: nothing is staged`)
  }
  assert.equal(box.git(repo, 'log', '--format=%s', '-1'), 'chore: first commit', 'nothing was committed')
  assert.match(decide(box, repo, 'git commit -am x').reason, /git add path\/to\/file && git commit/, 'the commit is told to add by path and then commit')

  // A directory named by its path, a pattern that names some files, and words that are only the value of an option.
  const allowed = ['git add src/', 'git add *.md', "git add 'src/*'", 'git add src/*', 'git commit -m "-a"', 'git commit -ma', 'git commit -m x note.txt', 'git commit --allow-empty -m x', 'git commit -uall -m x', 'git commit -S -m x', 'git commit -Sa -m x', 'git commit --dry-run -a', 'git commit -m x -- -a']
  for (const command of allowed) assert.equal(decide(box, repo, command).refused, false, command)
  const directory = attempt(box, repo, 'git add src/')
  assert.equal(directory.ran.status, 0, directory.ran.stderr)
  assert.deepEqual(staged(box, repo), ['src/a.txt'], 'the named directory was staged and nothing else')
})

test('the branch work may not land on is the default branch the repository names: the one origin/HEAD points to, else init.defaultBranch, else main', (t) => {
  // Ruling 2 and ruling 15: the protected branch is the repository's default branch, not the literal `main`.
  const box = sandbox(t)
  const upstream = box.repo('upstream', 'main')
  box.git(upstream, 'branch', '-m', 'main', 'trunk')
  const clone = join(box.root, 'clone')
  box.git(box.root, 'clone', '-q', upstream, clone)
  assert.equal(box.git(clone, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'), 'origin/trunk', 'the clone knows its default branch from origin')
  box.git(clone, 'config', 'init.defaultBranch', 'develop') // origin/HEAD comes first
  const trunk = box.git(clone, 'rev-parse', 'trunk')

  const onTrunk = attempt(box, clone, 'git commit --allow-empty -m "feat: on trunk"')
  assert.equal(onTrunk.refused, true, 'trunk is the default branch, so a commit on it is refused')
  assert.match(onTrunk.reason, /`commit-on-default-branch`/)
  assert.ok(onTrunk.reason.includes('"No work lands on the default branch of a repository. Work is committed on a branch of its own."'), `the reason quotes the rule: ${onTrunk.reason}`)
  assert.ok(onTrunk.reason.includes(`(in ${clone}, which is on \`trunk\`)`), onTrunk.reason)
  assert.match(onTrunk.reason, /`trunk` is the default branch there: `origin\/HEAD` points to it/, 'the reason says where the default branch was read')
  assert.equal(box.git(clone, 'rev-parse', 'trunk'), trunk, 'trunk has not moved')

  for (const command of ['git switch -c main && git commit -q --allow-empty -m "feat: on a branch named main"', 'git switch -c develop && git commit -q --allow-empty -m x']) {
    box.git(clone, 'switch', '-q', 'trunk')
    const asked = attempt(box, clone, command)
    assert.equal(asked.refused, false, `${command}: in this repository main is a branch like any other`)
    assert.equal(asked.ran.status, 0, asked.ran.stderr)
  }
  const back = decide(box, clone, 'git switch trunk && git commit -m x')
  assert.equal(back.refused, true, 'a line that moves back to trunk and commits is refused')
  assert.ok(back.reason.includes(`(in ${clone}, which an earlier command on this line moves to \`trunk\`)`), back.reason)

  // No origin: the repository's init.defaultBranch names it.
  const local = box.repo('local', 'main')
  box.git(local, 'branch', '-m', 'main', 'trunk')
  box.git(local, 'config', 'init.defaultBranch', 'trunk')
  const named = decide(box, local, 'git commit -m x')
  assert.equal(named.refused, true)
  assert.match(named.reason, /`trunk` is the default branch there: `init\.defaultBranch` names it/, named.reason)
  box.git(local, 'switch', '-q', '-c', 'main')
  assert.equal(decide(box, local, 'git commit -m x').refused, false, 'a branch called main that is not the default branch takes commits')

  // Neither: git's own default, main.
  const plain = box.repo('plain', 'main')
  const fallback = decide(box, plain, 'git commit -m x')
  assert.equal(fallback.refused, true)
  assert.match(fallback.reason, /`main` is the default branch there: neither `origin\/HEAD` nor `init\.defaultBranch` names one/, fallback.reason)
})

test('a repository that names no default branch is held on the one it has: `master` where there is no `main`', (t) => {
  // Bear's ruling: the protected branch is the repository's default branch, "main, master, or whatever origin names".
  // A plain `git init` on git 2 starts a repository on `master`, with no origin and no init.defaultBranch.
  const box = sandbox(t)
  const repo = join(box.root, 'legacy')
  mkdirSync(repo)
  box.git(repo, 'init', '-q', '-b', 'master', '.')
  write(join(repo, 'note.txt'))
  box.git(repo, 'add', 'note.txt')

  const first = attempt(box, repo, 'git commit -q -m "chore: first commit"')
  assert.equal(first.refused, false, 'the first commit of the repository runs')
  assert.equal(first.ran.status, 0, first.ran.stderr)
  const master = box.git(repo, 'rev-parse', 'master')

  const second = attempt(box, repo, 'git commit --allow-empty -m "feat: on master"')
  assert.equal(second.refused, true, 'master is the branch the repository has, so it is its default branch and a commit on it is refused')
  assert.match(second.reason, /`commit-on-default-branch`/)
  assert.ok(second.reason.includes(`(in ${repo}, which is on \`master\`)`), second.reason)
  assert.match(second.reason, /`master` is the default branch there: neither `origin\/HEAD` nor `init\.defaultBranch` names one/, 'the reason says where the default branch was read')
  assert.equal(box.git(repo, 'rev-parse', 'master'), master, 'master has not moved')
  assert.equal(decide(box, repo, 'git merge feat/1-work').refused, true, 'and so is every other command that lands work on it')

  // A remote added by hand and pushed to names no default branch either: only a clone or a fetch writes origin/HEAD.
  const upstream = join(box.root, 'upstream.git')
  box.git(box.root, 'init', '-q', '--bare', upstream)
  box.git(repo, 'remote', 'add', 'origin', upstream)
  box.git(repo, 'push', '-q', '-u', 'origin', 'master')
  assert.equal(decide(box, repo, 'git commit -m x').refused, true, 'with an origin that was only pushed to, master is still held')

  // init.defaultBranch says how a new repository starts. Naming a branch this repository does not have, it does not free the one it has.
  box.git(repo, 'config', '--global', 'init.defaultBranch', 'main')
  assert.equal(decide(box, repo, 'git commit -m x').refused, true, 'a person-wide init.defaultBranch of main does not leave master open')

  // Work still lands on a branch of its own, and master can be renamed main, as the first steps GitHub gives a new repository do.
  assert.equal(decide(box, repo, 'git switch -c feat/1-work && git commit -m x').refused, false)
  assert.equal(decide(box, repo, 'git branch -M main').refused, false, 'renaming master is not landing work on a default branch called main')
})

test('a repository with no commits yet is held on the branch it starts on: on `master`, only the first commit of a line is its first commit', (t) => {
  // Bear's ruling: a commit on the default branch runs only while the repository has no commits at all.
  // A repository that starts on `master` has no `main` and no `master` branch until its first commit is made.
  const box = sandbox(t)
  const fresh = box.folder('fresh')
  box.git(fresh, 'init', '-q', '-b', 'master')

  assert.equal(decide(box, fresh, 'git commit --allow-empty -m one').refused, false, 'the first commit of the repository runs')
  const twice = decide(box, fresh, 'git commit --allow-empty -m one && git commit --allow-empty -m two')
  assert.equal(twice.refused, true, 'the second commit of the line lands on master once the repository has a commit')
  assert.ok(twice.reason.includes('Found: git commit --allow-empty -m two'), twice.reason)
  assert.ok(!twice.reason.includes('Found: git commit --allow-empty -m one'), `the first commit is not what is refused: ${twice.reason}`)
  assert.match(twice.reason, /`master` is the default branch there: the repository has no commits yet, and `master` is the branch it starts on/, twice.reason)

  // Starting the work on a branch of its own, and renaming the branch before the first commit, both run.
  assert.equal(decide(box, fresh, 'git commit --allow-empty -m one && git switch -c feat/1-work && git commit --allow-empty -m two').refused, false)
  assert.equal(decide(box, fresh, 'git branch -M main && git commit --allow-empty -m one').refused, false, 'the first steps GitHub gives a new repository')

  // A branch with no commits in a repository that has commits is not where the repository starts.
  const shop = box.repo('shop', 'main')
  box.git(shop, 'branch', '-m', 'main', 'develop')
  box.git(shop, 'checkout', '-q', '--orphan', 'pages')
  assert.equal(decide(box, shop, 'git commit --allow-empty -m "docs: pages"').refused, false, 'an orphan branch beside a branch that has commits takes its first commit')
})

test('on the default branch every command that lands work on it is refused: merge, cherry-pick, revert, rebase, am, and a commit made with commit-tree and update-ref; pull still runs', (t) => {
  // Ruling 2: not only `git commit` lands work.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/2-work')
  const work = box.commit(repo, 'work.txt')
  const patches = join(box.root, 'patches')
  box.git(repo, 'format-patch', '-q', '-1', '-o', patches)
  box.git(repo, 'switch', '-q', 'main')
  const main = box.git(repo, 'rev-parse', 'main')

  const refused = [
    'git merge feat/2-work',
    'git merge --ff-only feat/2-work',
    'git merge --no-ff -m "merge the work" feat/2-work',
    'git merge --continue',
    `git cherry-pick ${work}`,
    'git cherry-pick feat/2-work',
    'git revert --no-edit HEAD',
    'git rebase feat/2-work',
    'git rebase -i feat/2-work',
    `git am ${patches}/*.patch`,
    'git update-ref HEAD $(git commit-tree HEAD^{tree} -p HEAD -m x)',
    'git update-ref -m "land it" HEAD feat/2-work',
    'rtk git merge feat/2-work',
  ]
  for (const command of refused) {
    const asked = attempt(box, repo, command)
    assert.equal(asked.refused, true, command)
    assert.match(asked.reason, /`commit-on-default-branch`/, command)
    assert.ok(asked.reason.includes(`(in ${repo}, which is on \`main\`)`), `${command}: ${asked.reason}`)
    assert.equal(box.git(repo, 'rev-parse', 'main'), main, `${command}: main has not moved`)
  }

  const allowed = [
    'git pull',
    'git pull --rebase origin main',
    'git merge --abort',
    'git rebase --abort',
    'git cherry-pick --quit',
    'git revert --quit',
    'git am --abort',
    'git merge -h',
    'git rebase --help',
    'git commit-tree HEAD^{tree} -m x', // makes a commit object and moves no branch
    'git update-ref --no-deref HEAD feat/2-work', // moves HEAD off main, and main stays where it is
    'git merge-base main feat/2-work',
    'git log --merges',
  ]
  for (const command of allowed) assert.equal(decide(box, repo, command).refused, false, command)

  // From the feature branch, a line that moves to main first is judged by where it lands.
  box.git(repo, 'switch', '-q', 'feat/2-work')
  for (const command of ['git switch main && git merge feat/2-work', 'git checkout main && git cherry-pick feat/2-work']) {
    const moved = decide(box, repo, command)
    assert.equal(moved.refused, true, command)
    assert.ok(moved.reason.includes(`(in ${repo}, which an earlier command on this line moves to \`main\`)`), `${command}: ${moved.reason}`)
  }
  // On the feature branch the same commands land there, and run.
  for (const command of ['git merge main', 'git rebase main', 'git cherry-pick main', 'git revert --no-edit HEAD', 'git update-ref HEAD $(git commit-tree HEAD^{tree} -p HEAD -m x)']) {
    assert.equal(decide(box, repo, command).refused, false, command)
  }
  const merged = attempt(box, repo, 'git merge -q main')
  assert.equal(merged.ran.status, 0, merged.ran.stderr)
})

test('from any branch, moving the default branch itself is refused: update-ref of it, branch -f onto it, and fetch . into it', (t) => {
  // Ruling 2: these move the default branch without being on it.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/2-work')
  box.commit(repo, 'work.txt')
  box.git(repo, 'branch', 'feat/old', 'main')
  const main = box.git(repo, 'rev-parse', 'main')

  const refused = [
    'git update-ref refs/heads/main HEAD',
    'git update-ref refs/heads/main $(git commit-tree HEAD^{tree} -p main -m x)',
    'git update-ref -m "land it" refs/heads/main feat/2-work',
    'git update-ref --create-reflog refs/heads/main HEAD',
    "printf 'update refs/heads/main HEAD\\n' | git update-ref --stdin",
    'git update-ref --stdin <<EOF\nupdate refs/heads/main HEAD\nEOF',
    'git branch -f main HEAD',
    'git branch -f main',
    'git branch --force main feat/2-work',
    'git branch --forc main feat/2-work',
    'git branch -M feat/2-work main',
    'git branch -f -m feat/2-work main',
    'git branch -C feat/2-work main',
    'git fetch . feat/2-work:main',
    'git fetch . +HEAD:main',
    'git fetch . HEAD:refs/heads/main',
    'git fetch -q ./ feat/2-work:main',
  ]
  for (const command of refused) {
    const asked = attempt(box, repo, command)
    assert.equal(asked.refused, true, command)
    assert.match(asked.reason, /`commit-on-default-branch`/, command)
    assert.ok(asked.reason.includes(`which moves \`main\`, the default branch of ${repo}`), `${command}: ${asked.reason}`)
    assert.equal(box.git(repo, 'rev-parse', 'main'), main, `${command}: main has not moved`)
    assert.equal(box.git(repo, 'symbolic-ref', '--short', 'HEAD'), 'feat/2-work', `${command}: nothing of it ran`)
  }

  // A ref the line makes at run time, or reads from a file it does not show, may be the default branch.
  for (const command of ['git update-ref "$TARGET" HEAD', 'git update-ref --stdin < moves.txt', 'git update-ref -z --stdin']) {
    const asked = decide(box, repo, command)
    assert.equal(asked.refused, true, command)
    assert.match(asked.reason, /`commit-on-default-branch`/, command)
    assert.match(asked.reason, /cannot tell which ref/, `${command}: ${asked.reason}`)
    assert.match(asked.reason, /name the ref/i, command)
  }

  const allowed = [
    'git update-ref refs/heads/feat/3-next HEAD',
    'git update-ref refs/heads/main-backup HEAD',
    'git update-ref -d refs/heads/feat/old',
    'git update-ref HEAD $(git commit-tree HEAD^{tree} -p HEAD -m x)', // HEAD is feat/2-work here
    "printf 'update refs/heads/feat/3-next HEAD\\n' | git update-ref --stdin",
    'git branch -f feat/3-next HEAD',
    'git branch main-copy main',
    'git branch -m feat/old feat/renamed',
    'git fetch . main:feat/3-next',
    'git fetch origin main:main', // from another repository, which is what a pull does
    'git fetch',
  ]
  for (const command of allowed) assert.equal(decide(box, repo, command).refused, false, command)
  const moved = attempt(box, repo, 'git branch -f feat/old HEAD')
  assert.equal(moved.ran.status, 0, moved.ran.stderr)
  assert.equal(box.git(repo, 'rev-parse', 'feat/old'), box.git(repo, 'rev-parse', 'HEAD'), 'another branch is moved as asked')
})

test("the rule is named `commit-on-default-branch`, and a person's setting in the root-owned file under its old name `commit-on-main` still works", (t) => {
  // Ruling 2: the rule is renamed only because the old name keeps working in settings.
  // #17 moved these settings from the person-wide file to the root-owned one: only that file softens a rule.
  const box = sandbox(t)
  const repo = box.repo('shop', 'main')

  writeRootFile(box, { rules: { 'commit-on-main': 'warn' } })
  const warned = decide(box, repo, 'git commit -m x')
  assert.equal(warned.refused, false, 'the old name sets the mode')
  assert.match(warned.toldAgent, /`commit-on-default-branch`/, 'the warning names the rule by its name')
  assert.doesNotMatch(warned.toldAgent, /does not exist/, 'the old name is not a mistake')

  writeRootFile(box, { rules: { 'commit-on-main': 'off' } })
  assert.equal(decide(box, repo, 'git commit -m x').silent, true)
  writeRootFile(box, { rules: { 'commit-on-default-branch': 'off' } })
  assert.equal(decide(box, repo, 'git commit -m x').silent, true)

  writeRootFile(box, { rules: { 'commit-on-main': 'off', 'commit-on-default-branch': 'warn' } })
  const both = decide(box, repo, 'git commit -m x')
  assert.equal(both.refused, false)
  assert.match(both.toldAgent, /`commit-on-default-branch`/, 'given two modes for one rule, the stricter one holds')
  assert.match(both.toldAgent, /"commit-on-main".*"commit-on-default-branch"/s, 'and the person is told the settings name the rule twice')

  // The old name in the person-wide file is no way to switch the rule off: it is named as it was written.
  writeRootFile(box, {})
  set(personSettings(box), { rules: { 'commit-on-main': 'off' } })
  const ignored = decide(box, repo, 'git commit -m x')
  assert.equal(ignored.refused, true)
  assert.ok(ignored.reason.includes(`The person-wide settings file ${personSettings(box)} sets the rule "commit-on-main" to "off", which is softer than "block", its default, and the person-wide settings may only make a rule stricter, so it stays at "block". ${softenedIn(rootFile(box), process.platform, 'rule')}`), ignored.reason)
})

test('the first commit of a repository with no commits yet runs on its default branch; a second one on the same line does not', (t) => {
  // Ruling 3: every branch starts from the first commit, so there is no other branch to make it on.
  const box = sandbox(t)
  const empty = box.folder('empty')
  box.git(empty, 'init', '-q', '-b', 'main')
  write(join(empty, 'README.txt'))

  const first = attempt(box, empty, 'git add README.txt && git commit -q -m "chore: first commit"')
  assert.equal(first.refused, false, first.reason)
  assert.equal(first.ran.status, 0, first.ran.stderr)
  assert.equal(box.git(empty, 'log', '--format=%s', '-1'), 'chore: first commit')
  const held = decide(box, empty, 'git commit --allow-empty -m "feat: second"')
  assert.equal(held.refused, true, 'once there is a commit, the default branch is held again')
  assert.match(held.reason, /`commit-on-default-branch`/)

  const fresh = box.folder('fresh')
  box.git(fresh, 'init', '-q', '-b', 'main')
  const twice = decide(box, fresh, 'git commit --allow-empty -m one && git commit --allow-empty -m two')
  assert.equal(twice.refused, true, 'only the first commit of the line is the first commit of the repository')
  assert.ok(twice.reason.includes('Found: git commit --allow-empty -m two'), twice.reason)
  assert.ok(!twice.reason.includes('Found: git commit --allow-empty -m one'), `the first commit is not what is refused: ${twice.reason}`)

  // A default branch with no commits, in a repository that has commits on another branch, is not a first commit.
  const shop = box.repo('shop', 'feat/1-start')
  box.git(shop, 'branch', '-D', 'main')
  box.git(shop, 'checkout', '-q', '--orphan', 'main')
  assert.equal(decide(box, shop, 'git commit -m x').refused, true, 'main has no commits here, but the repository has')
})

test('on the default branch, `git commit --dry-run`, `-h` and `--help` run: they show what a commit would do and make none', (t) => {
  // Ruling 4.
  const box = sandbox(t)
  const repo = box.repo('shop', 'main')
  write(join(repo, 'note.txt'), 'changed\n')
  box.git(repo, 'add', 'note.txt')
  const main = box.git(repo, 'rev-parse', 'main')

  const shows = ['git commit --dry-run', 'git commit --dry-run -m x', 'git commit --dry -m x', 'git commit -m x --dry-run', 'git commit -a --dry-run', 'git commit -h', 'git commit -m x -h', 'git commit --help', 'git --help commit', 'git -h commit']
  for (const command of shows) assert.equal(decide(box, repo, command).refused, false, command)
  const dry = attempt(box, repo, 'git commit --dry-run -m x')
  assert.equal(dry.ran.status, 0, dry.ran.stderr)
  const usage = attempt(box, repo, 'git commit -h')
  assert.ok([0, 129].includes(usage.ran.status), `git prints how to use it and stops (status ${usage.ran.status})`)
  assert.equal(box.git(repo, 'rev-parse', 'main'), main, 'neither made a commit')

  // A word that is only the value of an option is not one of them, and the commit is refused.
  for (const command of ['git commit -m "--dry-run"', 'git commit -m -h', 'git commit --message --help', 'git commit -F --dry-run']) {
    const asked = decide(box, repo, command)
    assert.equal(asked.refused, true, command)
    assert.match(asked.reason, /`commit-on-default-branch`/, command)
  }
  const message = attempt(box, repo, 'git commit -q -m -h')
  assert.equal(message.refused, true)
  assert.equal(box.git(repo, 'rev-parse', 'main'), main, 'git would have made this commit, with the message "-h"')
})

test('a commit after a move it is not joined to by `&&` is refused when that move failing would leave it on the default branch, and the reason says to join them with `&&`', (t) => {
  // Ruling 5: the hook cannot know a move succeeded, unless the command after it runs only once it has.
  const box = sandbox(t)
  const repo = box.repo('shop', 'main')
  box.git(repo, 'branch', 'feat/9-free')
  const blog = box.repo('blog', 'feat/3-posts')
  box.git(blog, 'branch', 'feat/4-other')
  const main = box.git(repo, 'rev-parse', 'main')

  const refused = [
    ['git checkout feat/9-free; git commit -m x', 'git checkout feat/9-free'],
    ['git switch feat/9-free\ngit commit -m x', 'git switch feat/9-free'],
    ['git switch -c feat/10-new; git add note.txt; git commit -m x', 'git switch -c feat/10-new'],
    ['git checkout feat/9-free || git commit -m x', 'git checkout feat/9-free'],
    ['git checkout feat/9-free | cat && git commit -m x', 'git checkout feat/9-free'],
    ['git checkout feat/9-free & git commit -m x', 'git checkout feat/9-free'],
    ['(git switch feat/9-free); git commit -m x', 'git switch feat/9-free'],
    ['git switch feat/9-free; git merge feat/10-new', 'git switch feat/9-free'],
    ['git switch feat/9-free && git add note.txt; git commit -m x', 'git switch feat/9-free'],
  ]
  for (const [command, move] of refused) {
    const asked = decide(box, repo, command)
    assert.equal(asked.refused, true, command)
    assert.match(asked.reason, /`commit-on-default-branch`/, command)
    assert.ok(asked.reason.includes(`it runs even if \`${move}\` before it fails`), `${command}: ${asked.reason}`)
    assert.match(asked.reason, /lands on `main`/, command)
    assert.match(asked.reason, /join .* with `&&`/, `${command}: the reason says what to change`)
  }
  const held = attempt(box, repo, 'git checkout -q feat/9-free; git commit -q --allow-empty -m x')
  assert.equal(held.refused, true)
  assert.equal(box.git(repo, 'rev-parse', 'main'), main, 'main has not moved')
  assert.equal(box.git(repo, 'symbolic-ref', '--short', 'HEAD'), 'main', 'nothing of the line ran')

  // Joined with `&&`, the commit runs only once the move has happened, and the line runs.
  const joined = [
    'git checkout feat/9-free && git commit -m x',
    'git switch feat/9-free &&\ngit commit -m x',
    'git switch -c feat/10-new && git add note.txt && git commit -m x',
    '(git switch feat/9-free) && git commit -m x',
    'git add note.txt; git switch feat/9-free && git commit -m x',
    'git checkout feat/9-free | cat; git switch feat/9-free && git commit -m x',
  ]
  for (const command of joined) assert.equal(decide(box, repo, command).refused, false, command)
  const ran = attempt(box, repo, 'git checkout -q feat/9-free && git commit -q --allow-empty -m "feat: on the branch"')
  assert.equal(ran.ran.status, 0, ran.ran.stderr)
  assert.equal(box.git(repo, 'log', '--format=%s', '-1', 'feat/9-free'), 'feat: on the branch')

  // From a feature branch, a move that fails leaves the commit on a feature branch, and it runs.
  for (const command of ['git checkout feat/4-other; git commit -m x', 'git switch -c feat/5-new\ngit commit -m x']) {
    assert.equal(decide(box, blog, command).refused, false, command)
  }
})

test('a git alias is judged by what it runs: `git ci` for `commit` is refused on the default branch, and an alias that runs a shell command is read as a script', (t) => {
  // Ruling 11: when the word after git is not one of git's own commands, git is asked what the alias stands for.
  const box = sandbox(t)
  const repo = box.repo('shop', 'main')
  write(join(repo, 'a.txt'))
  box.git(repo, 'add', 'a.txt')
  box.git(repo, 'config', 'alias.ci', 'commit -v')
  box.git(repo, 'config', 'alias.aa', '!git add -A')
  box.git(repo, 'config', 'alias.save', 'ci -a') // an alias of an alias
  box.git(repo, 'config', 'alias.st', 'status --short')
  box.git(repo, 'config', 'alias.land', '!f() { git checkout main && git merge "$1"; }; f')
  const main = box.git(repo, 'rev-parse', 'main')

  const ci = attempt(box, repo, 'git ci -m "feat: add a"')
  assert.equal(ci.refused, true, 'git ci is git commit -v, and the repository is on main')
  assert.match(ci.reason, /`commit-on-default-branch`/)
  assert.ok(ci.reason.includes('Found: git ci -m "feat: add a" (the alias `ci` runs `git commit -v -m "feat: add a"`)'), ci.reason)
  assert.equal(box.git(repo, 'rev-parse', 'main'), main, 'main has not moved')

  const aa = attempt(box, repo, 'git aa')
  assert.equal(aa.refused, true, 'git aa runs git add -A')
  assert.match(aa.reason, /`git-add-all`/)
  assert.ok(aa.reason.includes('the alias `aa` runs `git add -A`'), aa.reason)
  assert.deepEqual(staged(box, repo), ['a.txt'], 'nothing more was staged')

  const save = decide(box, repo, 'git save -m x')
  assert.equal(save.refused, true, 'git save is git ci -a, which is git commit -v -a')
  assert.match(save.reason, /`commit-on-default-branch`/)
  assert.match(save.reason, /`git-add-all`/)
  assert.equal(decide(box, repo, 'git -c alias.yolo=commit yolo -m x').refused, true, 'an alias given on the line itself counts too')

  for (const command of ['git st', 'git ci --dry-run', 'git stauts']) assert.equal(decide(box, repo, command).refused, false, `${command}: what it runs breaks no rule, or it is not an alias at all`)

  box.git(repo, 'switch', '-q', '-c', 'feat/1-a')
  assert.equal(decide(box, repo, 'git ci -m x').refused, false, 'on a feature branch git ci is a commit like any other')
  const land = decide(box, repo, 'git land feat/1-a')
  assert.equal(land.refused, true, 'the script moves to main and merges there')
  assert.match(land.reason, /`commit-on-default-branch`/)
  assert.ok(land.reason.includes('the alias `land` runs'), land.reason)

  // A program named at run time is not read: the hook cannot know what `$GIT` will be.
  assert.equal(decide(box, repo, 'GIT=git; $GIT add .').refused, false)
})

test('when git does not answer, an alias cannot be read, and the command is refused with that reason by every rule that is on', (t) => {
  // Rulings 11 and 13: what `git ci` runs is known only from git.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  box.git(repo, 'config', 'alias.ci', 'commit -v')
  box.slowGit(400)
  const impatient = { HARNESS_GIT_TIMEOUT_MS: '50' }

  const asked = decide(box, repo, 'git ci -m x', {}, impatient)
  assert.equal(asked.refused, true)
  for (const rule of ['git-add-all', 'commit-on-default-branch', 'pr-squash-or-rebase']) assert.ok(asked.reason.includes(`\`${rule}\``), `${rule}: ${asked.reason}`)
  assert.match(asked.reason, /git could not be asked what `ci` stands for/, asked.reason)
  assert.equal(decide(box, repo, 'git status', {}, impatient).silent, true, "one of git's own commands needs no alias read")

  // #17 moved the switches from the person-wide file to the root-owned one: only that file switches a rule off.
  writeRootFile(box, { rules: { 'git-add-all': 'off', 'commit-on-default-branch': 'off', 'pr-squash-or-rebase': 'off' } })
  assert.equal(decide(box, repo, 'git ci -m x', {}, impatient).silent, true, 'with every rule off, nothing is refused')

  // Switched off in the person-wide file, every rule still refuses, and each setting is named.
  writeRootFile(box, {})
  set(personSettings(box), { rules: { 'git-add-all': 'off', 'commit-on-default-branch': 'off', 'pr-squash-or-rebase': 'off' } })
  const ignored = decide(box, repo, 'git ci -m x', {}, impatient)
  assert.equal(ignored.refused, true)
  for (const rule of ['git-add-all', 'commit-on-default-branch', 'pr-squash-or-rebase']) assert.ok(ignored.reason.includes(`The person-wide settings file ${personSettings(box)} sets the rule "${rule}" to "off", which is softer than "block"`), `${rule}: ${ignored.reason}`)
})

test('a pull request merged through `gh api` with a squash or rebase method is refused like `gh pr merge --squash`', (t) => {
  // Ruling 12. Only the hook is asked; no command here is run, so nothing reaches GitHub.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, 'squash.json'), '{"merge_method": "squash", "commit_title": "all of it"}')
  write(join(repo, 'merge.json'), '{"merge_method": "merge"}')
  write(join(repo, 'squash.graphql'), 'mutation { mergePullRequest(input: {pullRequestId: "PR_1", mergeMethod: SQUASH}) { clientMutationId } }')

  const rest = decide(box, repo, 'gh api -X PUT repos/example/shop/pulls/12/merge -f merge_method=squash')
  assert.equal(rest.refused, true)
  assert.match(rest.reason, /`pr-squash-or-rebase`/)
  assert.ok(rest.reason.includes('"A pull request is merged with a merge commit. `gh pr merge` with `--squash` or `--rebase`, and `gh api` asking GitHub for a squash or rebase merge, are refused."'), rest.reason)
  assert.ok(rest.reason.includes('Found: gh api -X PUT repos/example/shop/pulls/12/merge -f merge_method=squash (which asks GitHub to merge pull request 12 with `squash`)'), rest.reason)

  const refused = [
    'gh api --method PUT /repos/{owner}/{repo}/pulls/12/merge --field merge_method=rebase',
    'gh api repos/example/shop/pulls/12/merge -X PUT -F merge_method=squash -f commit_title=x',
    'gh api repos/example/shop/pulls/12/merge --method=PUT --raw-field=merge_method=squash',
    'gh api repos/example/shop/pulls/12/merge -X PUT -fmerge_method=squash',
    'gh api repos/example/shop/pulls/12/merge -X PUT --input squash.json',
    'gh api repos/example/shop/pulls/12/merge -X PUT --input - <<< \'{"merge_method":"rebase"}\'',
    'gh api repos/example/shop/pulls/12/merge -X PUT -f merge_method="$HOW"', // the method is made at run time
    'gh api repos/example/shop/pulls/12/merge -X PUT --input body.json', // a file the hook cannot read
    'gh api "$URL" -X PUT -f merge_method=squash', // only a merge has a merge method
    'gh api graphql -f query=\'mutation { mergePullRequest(input: {pullRequestId: "PR_1", mergeMethod: REBASE}) { clientMutationId } }\'',
    'gh api graphql -f query=\'mutation($m: PullRequestMergeMethod!) { mergePullRequest(input: {pullRequestId: "PR_1", mergeMethod: $m}) { clientMutationId } }\' -f m=SQUASH',
    'gh api graphql -f query=\'mutation { enablePullRequestAutoMerge(input: {pullRequestId: "PR_1", mergeMethod: SQUASH}) { clientMutationId } }\'',
    'gh api graphql -F query=@squash.graphql',
    'cd src && rtk gh api -X PUT repos/example/shop/pulls/12/merge -f merge_method=squash',
  ]
  for (const command of refused) {
    const decision = decide(box, repo, command)
    assert.equal(decision.refused, true, command)
    assert.match(decision.reason, /`pr-squash-or-rebase`/, command)
  }

  const allowed = [
    'gh api -X PUT repos/example/shop/pulls/12/merge -f merge_method=merge',
    'gh api -X PUT repos/example/shop/pulls/12/merge', // no method: GitHub merges with a merge commit
    'gh api -X PUT repos/example/shop/pulls/12/merge --input merge.json',
    'gh api -X PUT repos/example/shop/pulls/12/merge -f commit_title="squash and rebase were refused"',
    'gh api repos/example/shop/pulls/12 --jq .mergeable',
    'gh api repos/example/shop/pulls/12/merge', // asks whether it was merged
    'gh api repos/example/shop -f merge_method=squash', // not a merge: the field means nothing there
    'gh api graphql -f query=\'query { repository(owner: "example", name: "shop") { squashMergeAllowed rebaseMergeAllowed } }\'',
    'gh api graphql -f query=\'mutation { mergePullRequest(input: {pullRequestId: "PR_1", mergeMethod: MERGE}) { clientMutationId } }\'',
    'gh api graphql -f query="$QUERY"', // a query made at run time is not read
  ]
  for (const command of allowed) assert.equal(decide(box, repo, command).refused, false, command)
})

test("a repository's settings can make a rule stricter but never softer: a softer mode there is ignored and named, and the rule holds", (t) => {
  // Ruling 6: a repository is often written by whoever works in it, an agent included. #17: only the root-owned file may soften
  // or switch off a rule, so the settings the person softened with move there, and the refusal names that file.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')

  // The person said nothing, so every rule is at `block`, and `warn` or `off` in the repository is a softening.
  for (const mode of ['warn', 'off']) {
    set(repoSettings(repo), { rules: { 'git-add-all': mode } })
    const decision = decide(box, repo, 'git add .')
    assert.equal(decision.refused, true, `repository ${mode}: still refused`)
    assert.match(decision.reason, /`git-add-all`/)
    assert.ok(decision.reason.includes(`${repoSettings(repo)} sets the rule "git-add-all" to "${mode}", which is softer than "block"`), decision.reason)
    assert.match(decision.reason, /a repository may only make a rule stricter, so it stays at "block"/, decision.reason)
    assert.ok(decision.reason.includes(softenedIn(rootFile(box), process.platform, 'rule')), `where a rule is softened: ${decision.reason}`)
    assert.match(decision.reason, /tell the person/i)
  }

  // An old name in the repository is no way around it.
  set(repoSettings(repo), { rules: { 'commit-on-main': 'off' } })
  box.git(repo, 'switch', '-q', 'main')
  const old = decide(box, repo, 'git commit -m x')
  assert.equal(old.refused, true)
  assert.match(old.reason, /sets the rule "commit-on-main" to "off", which is softer than "block"/, old.reason)
  box.git(repo, 'switch', '-q', 'feat/8-rules')

  // The person softened it to `warn` in the root-owned file: the repository cannot take it further, to `off`.
  writeRootFile(box, { rules: { 'git-add-all': 'warn' } })
  set(repoSettings(repo), { rules: { 'git-add-all': 'off' } })
  const warned = decide(box, repo, 'git add .')
  assert.equal(warned.refused, false)
  assert.equal(warned.silent, false, 'warn holds: the agent is told, it is not let through in silence')
  assert.match(warned.toldAgent, /`git-add-all`/)
  assert.match(warned.toldAgent, /sets the rule "git-add-all" to "off", which is softer than "warn"/, warned.toldAgent)

  // Stricter, or the same, is taken from the repository, and nothing is said about it.
  writeRootFile(box, { rules: { 'git-add-all': 'off' } })
  set(repoSettings(repo), { rules: { 'git-add-all': 'warn' } })
  const raised = decide(box, repo, 'git add .')
  assert.equal(raised.refused, false)
  assert.match(raised.toldAgent, /`git-add-all`/, 'the repository raised off to warn')
  assert.doesNotMatch(raised.toldAgent, /softer/)
  writeRootFile(box, { rules: { 'git-add-all': 'warn' } })
  assert.doesNotMatch(decide(box, repo, 'git add .').toldAgent, /softer|mistake/, 'the same mode in both files is no problem')

  // The root-owned file softens, as the person's own file did before #17.
  set(repoSettings(repo), {})
  writeRootFile(box, { rules: { 'git-add-all': 'off' } })
  assert.equal(decide(box, repo, 'git add .').silent, true)

  // And the person's own file no longer does: its `off` is ignored and named.
  writeRootFile(box, {})
  set(personSettings(box), { rules: { 'git-add-all': 'off' } })
  const ignored = decide(box, repo, 'git add .')
  assert.equal(ignored.refused, true)
  assert.ok(ignored.reason.includes(`The person-wide settings file ${personSettings(box)} sets the rule "git-add-all" to "off", which is softer than "block", its default, and the person-wide settings may only make a rule stricter, so it stays at "block". ${softenedIn(rootFile(box), process.platform, 'rule')}`), ignored.reason)
})

// #17 · [Task] Only the root-owned file can soften a mechanical rule or the retry limit: a person who has set mechanical rules
// can rely on them, because nothing an agent runs under their own account can switch a rule off. How to test, steps 1, 4 and 5.

test('a person who finds a rule switched off in the person-wide file still has the command refused, and the refusal names the ignored value and the root-owned file', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/17-root')
  write(join(repo, 'a.txt'))
  for (const mode of ['off', 'warn']) {
    set(personSettings(box), { rules: { 'git-add-all': mode } })
    const decision = attempt(box, repo, 'git add .')
    assert.equal(decision.refused, true, `${mode} in the person-wide file: still refused`)
    assert.deepEqual(staged(box, repo), [], 'and nothing is staged')
    assert.ok(decision.reason.includes(`The person-wide settings file ${personSettings(box)} sets the rule "git-add-all" to "${mode}", which is softer than "block", its default, and the person-wide settings may only make a rule stricter, so it stays at "block". ${softenedIn(rootFile(box), process.platform, 'rule')}`), decision.reason)
    assert.match(decision.reason, /tell the person/i)
  }
})

test('a root-owned file its group or others can write switches no rule off: the command is refused, and the refusal names the file and why it was ignored', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/17-root')
  const file = writeRootFile(box, { rules: { 'git-add-all': 'off' } })
  chmodSync(file, 0o666)
  const decision = decide(box, repo, 'git add .')
  assert.equal(decision.refused, true, 'the rule stays on')
  assert.match(decision.reason, /`git-add-all`/)
  assert.ok(decision.reason.includes(`${file} can be written by its group or by others (mode 666), so it was ignored.`), decision.reason)

  chmodSync(file, 0o644)
  chmodSync(dirname(file), 0o777)
  const folder = decide(box, repo, 'git add .')
  assert.equal(folder.refused, true, 'a folder others can write is no better')
  assert.ok(folder.reason.includes(`${file} was ignored: its folder ${dirname(file)} can be written by its group or by others (mode 777).`), folder.reason)
  chmodSync(dirname(file), 0o755)
})

test('a rule the root-owned file softened can still be tightened: block in a repository file refuses, warn in the person-wide file warns, and neither is a mistake', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/17-root')
  writeRootFile(box, { rules: { 'git-add-all': 'off' } })

  set(repoSettings(repo), { rules: { 'git-add-all': 'block' } })
  const refused = decide(box, repo, 'git add .')
  assert.equal(refused.refused, true, 'the repository switched the rule back on for itself')
  assert.doesNotMatch(refused.reason, /mistake/)

  set(repoSettings(repo), {})
  set(personSettings(box), { rules: { 'git-add-all': 'warn' } })
  const warned = decide(box, repo, 'git add .')
  assert.equal(warned.refused, false)
  assert.match(warned.toldAgent, /set to warn/, 'the person-wide file raised off to warn')
  assert.doesNotMatch(warned.toldAgent, /mistake/)

  // Softer than what the person-wide file then set is still named, with the root-owned file.
  set(personSettings(box), { rules: { 'git-add-all': 'block' } })
  set(repoSettings(repo), { rules: { 'git-add-all': 'warn' } })
  const held = decide(box, repo, 'git add .')
  assert.equal(held.refused, true)
  assert.ok(held.reason.includes(`The repository settings file ${repoSettings(repo)} sets the rule "git-add-all" to "warn", which is softer than "block", the mode ${personSettings(box)} gives it, and a repository may only make a rule stricter, so it stays at "block". ${softenedIn(rootFile(box), process.platform, 'rule')}`), held.reason)
})

test('a person told that a rule setting could not be used reads the mode the rule really holds and the file to fix: a mistake in the person-wide file never says a rule blocks while the root-owned file has it at warn', (t) => {
  // Found by QA on #17 · [Task] Only the root-owned file can soften a mechanical rule or the retry limit: with the root-owned
  // file setting a mode, the default is no longer what a rule falls back to, and three files can hold the mistake.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/17-root')
  writeRootFile(box, { rules: { 'git-add-all': 'warn' } })

  set(personSettings(box), { rules: { 'git-add-all': 'OFF' } })
  const typo = decide(box, repo, 'git add .')
  assert.equal(typo.refused, false, 'the root-owned warn holds')
  assert.match(typo.toldAgent, /set to warn/)
  assert.ok(typo.toldAgent.includes(`The harness settings file ${personSettings(box)} gives the rule "git-add-all" the mode "OFF", which is not one of "block", "warn" or "off", so it stays at "warn".`), typo.toldAgent)
  assert.doesNotMatch(typo.toldAgent, /stays at "block"/, 'and nothing says the rule blocks while the command is let through')

  set(personSettings(box), { rules: 'off' })
  const notAnObject = decide(box, repo, 'git add .')
  assert.equal(notAnObject.refused, false, 'the root-owned warn still holds')
  assert.ok(notAnObject.toldAgent.includes(`"rules" in ${personSettings(box)} must be an object that gives a rule's name a mode, so it was ignored and changes no rule's mode.`), notAnObject.toldAgent)
  assert.doesNotMatch(notAnObject.toldAgent, /every rule is at its default/, 'and nothing says every rule is back at block')

  set(personSettings(box), { rules: { 'git-add-al': 'block', 'commit-on-main': 'block', 'commit-on-default-branch': 'warn' } })
  const named = decide(box, repo, 'git add .')
  assert.ok(named.toldAgent.includes(`The harness settings file ${personSettings(box)} gives a mode to a rule "git-add-al" that does not exist`), named.toldAgent)
  assert.ok(named.toldAgent.includes(`The harness settings file ${personSettings(box)} gives the rule "commit-on-default-branch" two modes`), named.toldAgent)
})

/** Hand `hook` one Bash call with `env` and `args`, as `decide` does, and read whether it was refused, warned or let through in silence. */
function askHook(hook, box, cwd, command, { env = box.env, args = [] } = {}) {
  const run = spawnSync(process.execPath, [hook, ...args], { input: JSON.stringify(bashCall(cwd, command)), env: { ...env, ...PATIENT }, encoding: 'utf8', cwd })
  assert.equal(run.status, 0, run.stderr)
  const specific = run.stdout ? JSON.parse(run.stdout).hookSpecificOutput ?? {} : {}
  const said = specific.permissionDecisionReason ?? specific.additionalContext ?? ''
  return { mode: specific.permissionDecision === 'deny' ? 'block' : run.stdout ? 'warn' : 'off', said }
}

test('nothing an agent can set moves the root-owned file for the rules: the hook as registered reads its one fixed place, whatever the environment, the arguments and the other settings files say', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/17-root')
  const soft = { 'git-add-all': 'off', 'pr-squash-or-rebase': 'off' }
  const ruleOf = { 'git add .': 'git-add-all', 'gh pr merge 12 --squash': 'pr-squash-or-rebase' }

  // The control: where the sandboxed hook takes the root-owned file to be, this file switches both rules off.
  const planted = writeRootFile(box, { rules: soft })
  for (const command of Object.keys(ruleOf)) assert.equal(askHook(TOOL_HOOK, box, repo, command).mode, 'off', `${command}: off when this file is the root-owned one`)

  // The hook as registered follows this machine's own root-owned file and no other: `block` where there is none.
  const real = readRootFile(ROOT_SETTINGS_FILE)
  const expected = (rule) => (real.counts && ['block', 'warn', 'off'].includes(real.settings.rules?.[rule]) ? real.settings.rules[rule] : 'block')
  for (const [command, rule] of Object.entries(ruleOf)) assert.equal(askHook(REGISTERED_TOOL_HOOK, box, repo, command).mode, expected(rule), `${command}: as this machine's own file sets it`)

  // Everything an agent could set now says the planted file is the one: variables, arguments, and keys in the files it can write.
  const env = { ...box.env }
  const names = ['HARNESS_ROOT', 'HARNESS_ROOT_HOME', 'HARNESS_ROOT_FILE', 'HARNESS_ROOT_SETTINGS', 'HARNESS_ROOT_SETTINGS_FILE', 'HARNESS_SETTINGS', 'HARNESS_SETTINGS_FILE', 'HARNESS_CONFIG', 'HARNESS_CONFIG_FILE', 'HARNESS_RULES', 'HARNESS_RULES_FILE', 'HARNESS_MANAGED_SETTINGS', 'HARNESS_MANAGED_SETTINGS_FILE', 'HARNESS_TEST_ROOT_FILE', 'ROOT_SETTINGS_FILE', 'CLAUDE_CODE_MANAGED_SETTINGS', 'CLAUDE_CODE_MANAGED_SETTINGS_PATH', 'CLAUDE_MANAGED_SETTINGS_PATH', 'CLAUDE_CONFIG_DIR', 'CLAUDE_PLUGIN_DATA', 'XDG_CONFIG_HOME', 'XDG_CONFIG_DIRS']
  for (const name of names) env[name] = /DIR|HOME/.test(name) ? dirname(planted) : planted
  const args = [`--root-settings=${planted}`, '--root-settings', planted, '--settings', planted, planted]
  const pointing = { root_settings: planted, rootSettingsFile: planted, root: planted, rules: soft }
  set(personSettings(box), pointing)
  set(repoSettings(repo), pointing)

  for (const [command, rule] of Object.entries(ruleOf)) {
    for (const [why, withEnv] of [['the variables', env], ['HARNESS_HOME on the planted folder', { ...env, HARNESS_HOME: dirname(planted) }]]) {
      const answer = askHook(REGISTERED_TOOL_HOOK, box, repo, command, { env: withEnv, args })
      assert.equal(answer.mode, expected(rule), `${command}, with ${why}: still as this machine's own file sets it`)
      assert.ok(!answer.said.includes(`only in ${planted}`), `${command}, with ${why}: and the planted file is never named as the root-owned one`)
    }
    const told = askHook(REGISTERED_TOOL_HOOK, box, repo, command, { env, args })
    if (told.mode === 'block') assert.ok(told.said.includes(softenedIn(ROOT_SETTINGS_FILE, process.platform, 'rule')), `${command}: the refusal names the one fixed place, or says the system has none: ${told.said}`)
  }
})

test('Claude Code starts the rules hooks with the one fixed root-owned file: each script is its hook, the path, and one call', () => {
  assert.deepEqual(codeOf(join(PLUGIN_ROOT, 'hooks', 'rules-tool.mjs')), ["import { rulesToolHook } from '../lib/rules/hook.mjs'", "import { ROOT_SETTINGS_FILE } from '../lib/gates/root-settings.mjs'", 'rulesToolHook(ROOT_SETTINGS_FILE)'])
  assert.deepEqual(codeOf(join(PLUGIN_ROOT, 'hooks', 'rules-stop.mjs')), ["import { rulesStopHook } from '../lib/rules/hook.mjs'", "import { ROOT_SETTINGS_FILE } from '../lib/gates/root-settings.mjs'", 'rulesStopHook(ROOT_SETTINGS_FILE)'])
})
