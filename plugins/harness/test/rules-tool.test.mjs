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
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

const TOOL_HOOK = join(PLUGIN_ROOT, 'hooks', 'rules-tool.mjs')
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

/** Hand the hook one call and read its answer. The command itself is not run. */
function decide(box, cwd, command, extra = {}, env = {}) {
  const payload = extra.tool_name ? { ...bashCall(cwd, ''), ...extra } : bashCall(cwd, command, extra)
  const hook = spawnSync(process.execPath, [TOOL_HOOK], { input: JSON.stringify(payload), env: { ...box.env, ...env }, encoding: 'utf8', cwd })
  assert.equal(hook.status, 0, `the hook exits 0 whatever it decides; stderr: ${hook.stderr}`)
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
    assert.ok(asked.reason.includes('"Files are added by explicit path. `git add .`, `git add -A` and `git add --all` are refused."'), `the reason quotes the rule: ${asked.reason}`)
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

  const allowed = ['git add a.txt', 'git add src/', 'git add -u', 'git add -p a.txt', 'git add -N a.txt', 'git add "$FILE"', 'git add *.txt', 'git add -- a.txt', 'git add ..hidden', 'git add .a', 'git status', 'git diff .', 'git log -A1 .', 'git commit -m "x" .']
  for (const command of allowed) assert.equal(decide(box, repo, command).refused, false, command)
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
  assert.match(onMain.reason, /`commit-on-main`/, 'the reason names the rule')
  assert.ok(onMain.reason.includes('"No commit is made on `main`. Work is committed on a branch of its own."'), `the reason quotes the rule: ${onMain.reason}`)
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
