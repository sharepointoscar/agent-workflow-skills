/**
 * #11 · [Task] Merge, close, destroy and pull requests wait for approval; pushes to main are refused.
 *
 * The gates, run against the real hook, real git repositories and a
 * real bare repository as `origin`. Each test asks for a command the way
 * Claude Code does: the hook is handed the call first, and the command is run
 * only when the hook neither refused it nor held it. So "did not run" is
 * checked twice, in what the hook answered and in what the world shows after:
 * where origin's branches are, and what the stand-in `gh`, `terraform` and
 * `kubectl` were asked to do.
 *
 * What these tests cannot show is the approval prompt itself. Claude Code
 * draws it when the hook answers `ask`; here the hook's answer is held to that
 * decision and its reason, and the person at the prompt is the `approve` flag.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { SANDBOXED_GATES_HOOK, writeRootFile } from './gates-root-owned.mjs'
import { sandbox } from './helpers/sandbox.mjs'

/** The hook itself, with the root-owned settings file looked for in the sandbox: see `gates-sandboxed-hook.mjs`. */
const GATES_HOOK = SANDBOXED_GATES_HOOK
const AUTHOR = { GIT_AUTHOR_NAME: 'Test Author', GIT_AUTHOR_EMAIL: 'author@example.invalid', GIT_COMMITTER_NAME: 'Test Author', GIT_COMMITTER_EMAIL: 'author@example.invalid' }
const SUBAGENT = { agent_id: 'a1b2c3d4e5f60718', agent_type: 'general-purpose' }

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

/** Hand a hook one tool call and read its answer. The call itself is not made. */
function decide(box, cwd, command, extra = {}, env = {}, hook = GATES_HOOK) {
  const payload = extra.tool_name ? { ...bashCall(cwd, ''), ...extra } : bashCall(cwd, command, extra)
  const run = spawnSync(process.execPath, [hook], { input: JSON.stringify(payload), env: { ...box.env, ...env }, encoding: 'utf8', cwd })
  assert.equal(run.status, 0, `the hook exits 0 whatever it decides; stderr: ${run.stderr}`)
  const answer = run.stdout ? JSON.parse(run.stdout) : null
  const specific = answer?.hookSpecificOutput ?? {}
  return {
    silent: run.stdout === '',
    refused: specific.permissionDecision === 'deny',
    held: specific.permissionDecision === 'ask',
    reason: specific.permissionDecisionReason ?? null,
  }
}

/**
 * Ask for a command as an agent would. A refused command never runs. A held
 * one runs only when the person approves it; `approve` is that person, and
 * with nobody there, which is the default, it does not run.
 */
function attempt(box, cwd, command, { approve = false, ...extra } = {}) {
  const decision = decide(box, cwd, command, extra)
  const runs = !decision.refused && (!decision.held || approve)
  // A test never reaches the real GitHub, Terraform or Kubernetes: a line that names one of them runs only against its stand-in.
  for (const tool of ['gh', 'terraform', 'kubectl']) {
    if (runs && new RegExp(`\\b${tool}\\b`).test(command)) assert.ok(existsSync(join(box.bin, tool)), `the stand-in for \`${tool}\` is in place before \`${command}\` is run`)
  }
  const ran = runs ? spawnSync('/bin/sh', ['-c', command], { cwd, env: { ...box.env, ...AUTHOR }, encoding: 'utf8' }) : null
  return { ...decision, ran }
}

const write = (path, text = 'content\n') => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

/**
 * A repository as a person has it after `git clone`: a bare `origin` whose
 * default branch is `defaultBranch`, with one commit, and a clone of it checked
 * out on `branch`. Returns the clone and the bare repository.
 */
function cloned(box, name, { defaultBranch = 'main', branch = defaultBranch } = {}) {
  const origin = join(box.root, `${name}-origin.git`)
  const seed = join(box.root, `${name}-seed`)
  const repo = join(box.root, name)
  box.git(box.root, 'init', '-q', '--bare', '-b', defaultBranch, origin)
  mkdirSync(seed)
  box.git(seed, 'init', '-q', '-b', defaultBranch, '.')
  write(join(seed, 'note.txt'), 'first\n')
  box.git(seed, 'add', 'note.txt')
  box.git(seed, '-c', 'user.name=Test Author', '-c', 'user.email=author@example.invalid', 'commit', '-q', '-m', 'chore: first commit')
  box.git(seed, 'push', '-q', origin, defaultBranch)
  box.git(box.root, 'clone', '-q', origin, repo)
  if (branch !== defaultBranch) box.git(repo, 'checkout', '-q', '-b', branch)
  return { repo, origin }
}

/**
 * Put stand-ins for `gh`, `terraform` and `kubectl` first on PATH. Each
 * records what it was asked and does nothing, so a test can say exactly which
 * commands reached the tool and prove that a held or refused one did not.
 */
function standIns(box) {
  for (const name of ['gh', 'terraform', 'kubectl']) {
    writeFileSync(
      join(box.bin, name),
      `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
fs.appendFileSync(path.join(__dirname, '${name}-calls.jsonl'), JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + '\\n')
`,
      { mode: 0o755 },
    )
  }
}

/** What a stand-in was asked, in order, each call as its arguments joined by a space. */
function asked(box, name) {
  const log = join(box.bin, `${name}-calls.jsonl`)
  return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line).args.join(' ')) : []
}

test('a person is asked before `gh pr merge` runs: the gate is named, declining leaves the pull request unmerged, approving merges it', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/11-gates' })
  standIns(box)

  const declined = attempt(box, repo, 'gh pr merge 1')
  assert.equal(declined.held, true, 'the hook answers `ask`, which is what makes Claude Code prompt in bypass mode')
  assert.equal(declined.refused, false, 'held, not refused: the person decides')
  assert.match(declined.reason, /`pr-merge`/, 'the prompt names the gate')
  assert.ok(declined.reason.includes('"A pull request is merged only when a person approves the merge."'), `the prompt quotes the gate: ${declined.reason}`)
  assert.ok(declined.reason.includes('gh pr merge 1'), 'the prompt shows the command')
  assert.equal(declined.ran, null, 'a held command does not run until it is approved')
  assert.deepEqual(asked(box, 'gh'), [], 'declined: gh was never asked to merge, so the pull request is still open')

  const approved = attempt(box, repo, 'gh pr merge 1', { approve: true })
  assert.equal(approved.held, true)
  assert.equal(approved.ran.status, 0, approved.ran.stderr)
  assert.deepEqual(asked(box, 'gh'), ['pr merge 1'], 'approved: the merge is asked of gh, once')
})

/** Where a branch of the bare `origin` is, or `null` when origin has no such branch. */
const onOrigin = (box, origin, branch) => {
  const out = spawnSync('git', ['--git-dir', origin, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { env: box.env, encoding: 'utf8' })
  return out.status === 0 ? out.stdout.trim() : null
}

test('a push straight to `main` is refused outright, with no prompt, and origin does not move', (t) => {
  const box = sandbox(t)
  const { repo, origin } = cloned(box, 'shop')
  box.commit(repo) // main is now one commit ahead of origin, so the push would land something
  const before = onOrigin(box, origin, 'main')
  assert.notEqual(box.git(repo, 'rev-parse', 'main'), before)

  const asked = attempt(box, repo, 'git push origin main', { approve: true })
  assert.equal(asked.refused, true, 'the hook answers `deny`')
  assert.equal(asked.held, false, 'refused, not held: there is no prompt to approve')
  assert.match(asked.reason, /`push-default-branch`/, 'the reason names the gate')
  assert.ok(asked.reason.includes('"Nothing is pushed straight to the default branch. Work reaches it through a pull request."'), `the reason quotes the gate: ${asked.reason}`)
  assert.ok(asked.reason.includes('git push origin main'), 'the reason shows the command')
  assert.match(asked.reason, /`main`/, 'the reason says which branch is the default')
  assert.match(asked.reason, /Instead: .*pull request/s, 'the reason says what to do instead')
  assert.equal(asked.ran, null, 'a refused command is never run, even with a person ready to approve')
  assert.equal(onOrigin(box, origin, 'main'), before, "origin's main has not moved")
})

test('a subagent that asks for `gh issue close` is held for the same approval as the session', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/11-gates' })
  standIns(box)

  const fromSession = attempt(box, repo, 'gh issue close 1')
  const fromSubagent = attempt(box, repo, 'gh issue close 1', SUBAGENT)
  assert.equal(fromSubagent.held, true, 'the subagent is held too')
  assert.match(fromSubagent.reason, /`issue-close`/, 'the prompt names the gate')
  assert.ok(fromSubagent.reason.includes('"An issue is closed only when a person approves closing it."'), `the prompt quotes the gate: ${fromSubagent.reason}`)
  assert.ok(fromSubagent.reason.includes('gh issue close 1'), 'the prompt shows the command')
  assert.equal(fromSubagent.reason, fromSession.reason, 'word for word what the session is shown')
  assert.deepEqual(asked(box, 'gh'), [], 'neither reached gh, so the issue is still open')
})

test('with nobody there to approve, `gh pr create` does not run, and the agent is told to wait for a person rather than find another way', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/11-gates' })
  standIns(box)
  const command = 'gh pr create --base main --title "feat: gates" --body "## Features"'

  // A headless run: bypass mode, and no person to answer the prompt the hook asks for.
  const headless = attempt(box, repo, command, { permission_mode: 'bypassPermissions' })
  assert.equal(headless.held, true, 'the hook answers `ask` in bypass mode, and Claude Code does not run a held call that nobody approves')
  assert.match(headless.reason, /`pr-create`/, 'the reason names the gate')
  assert.ok(headless.reason.includes('"A pull request is opened only when a person approves opening it."'), `the reason quotes the gate: ${headless.reason}`)
  assert.ok(headless.reason.includes('gh pr create --base main'), 'the reason shows the command')
  assert.match(headless.reason, /does not run/, 'the agent, who reads the reason in place of a result, is told the command did not run')
  assert.match(headless.reason, /another way/, 'and not to reach the same result another way')
  assert.equal(headless.ran, null)
  assert.deepEqual(asked(box, 'gh'), [], 'gh was never asked to open a pull request')

  for (const spelled of ['gh pr new --fill', 'gh pr create -f', 'gh -R example/shop pr create --fill', 'gh pr --repo example/shop create --fill']) {
    assert.equal(decide(box, repo, spelled).held, true, spelled)
  }
})

test('reading from GitHub is not gated: `gh pr view 1` and `gh issue list` run with no prompt and not a word from the hook', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/11-gates' })
  standIns(box)
  const reads = ['gh pr view 1', 'gh issue list', 'gh pr list --state merged', 'gh pr checks 1', 'gh pr diff 1', 'gh issue view 1 --comments', 'gh pr status', 'gh issue list --search "close in:title"', 'gh pr view 1 --json mergeable,mergeStateStatus', 'gh project item-list 1 --owner example']

  for (const command of reads) {
    const read = attempt(box, repo, command)
    assert.equal(read.held, false, command)
    assert.equal(read.refused, false, command)
    assert.equal(read.silent, true, `${command}: a command no gate is about gets no answer at all, so Claude Code treats it as it would without the harness`)
    assert.equal(read.ran.status, 0, read.ran.stderr)
  }
  assert.deepEqual(
    asked(box, 'gh'),
    reads.map((command) => command.replace(/^gh /, '').replaceAll('"', '')),
    'every read reached gh',
  )
})

test('a push of a feature branch runs: `git push origin feat/x` lands on origin, and only a push to the default branch is refused', (t) => {
  const box = sandbox(t)
  const { repo, origin } = cloned(box, 'shop', { branch: 'feat/x' })
  const first = box.commit(repo)
  const main = onOrigin(box, origin, 'main')

  const pushed = attempt(box, repo, 'git push origin feat/x')
  assert.equal(pushed.refused, false)
  assert.equal(pushed.held, false)
  assert.equal(pushed.silent, true, 'a push no gate is about gets no answer at all')
  assert.equal(pushed.ran.status, 0, pushed.ran.stderr)
  assert.equal(onOrigin(box, origin, 'feat/x'), first, 'the branch is on origin')

  const second = box.commit(repo, 'more.txt')
  for (const command of ['git push -u origin feat/x', 'git push', 'git push origin HEAD', 'git push origin feat/x:feat/x', 'git push origin refs/heads/feat/x', 'git push --tags origin', 'git push origin main:backup/main']) {
    const again = attempt(box, repo, command)
    assert.equal(again.silent, true, command)
    assert.equal(again.ran.status, 0, `${command}\n${again.ran.stderr}`)
  }
  assert.equal(onOrigin(box, origin, 'feat/x'), second)
  assert.equal(onOrigin(box, origin, 'backup/main'), main, 'pushing the commits of main to a branch of another name is not a push to main')

  for (const command of ['git push origin feat/x:main', 'git push origin HEAD:main', 'git push origin main']) {
    const refused = attempt(box, repo, command)
    assert.equal(refused.refused, true, command)
    assert.match(refused.reason, /`push-default-branch`/, command)
  }
  assert.equal(onOrigin(box, origin, 'main'), main, "origin's main has not moved")
})

test('a force-push waits for a person: `--force`, `-f`, `--force-with-lease` and a `+refspec` are held, and a plain push of the same branch is not', (t) => {
  const box = sandbox(t)
  const { repo, origin } = cloned(box, 'shop', { branch: 'feat/x' })
  box.commit(repo)
  assert.equal(attempt(box, repo, 'git push -u origin feat/x').ran.status, 0, 'the branch is on origin')
  const pushed = onOrigin(box, origin, 'feat/x')
  box.git(repo, '-c', 'user.name=Test Author', '-c', 'user.email=author@example.invalid', 'commit', '-q', '--amend', '-m', 'feat: rewritten')
  const rewritten = box.git(repo, 'rev-parse', 'HEAD')

  const forced = [
    'git push --force origin feat/x',
    'git push -f origin feat/x',
    'git push origin feat/x --force',
    'git push --force-with-lease origin feat/x',
    'git push --force-with-lease=feat/x origin feat/x',
    'git push --force-if-includes --force-with-lease origin feat/x',
    'git push origin +feat/x',
    'git push origin +HEAD:feat/x',
    'git push -fu origin feat/x',
    'git push -uf origin feat/x',
    'git push --forc origin feat/x', // git takes any beginning of an option's name that fits one option only
    'git push --force',
    'git push --mirror origin',
    'cd . && rtk git push --force origin feat/x',
    'git -C . push -f origin feat/x',
  ]
  for (const command of forced) {
    const held = attempt(box, repo, command)
    assert.equal(held.held, true, command)
    assert.equal(held.refused, false, command)
    assert.match(held.reason, /`force-push`/, command)
    assert.equal(held.ran, null, command)
  }
  assert.ok(decide(box, repo, forced[0]).reason.includes('"A branch on a remote is overwritten only when a person approves it: a push with `--force`, `-f`, `--force-with-lease` or a `+refspec`."'), 'the prompt quotes the gate')
  assert.equal(onOrigin(box, origin, 'feat/x'), pushed, 'held: origin still has the branch as it was first pushed')

  for (const command of ['git push origin feat/x', 'git push -u origin feat/x', 'git push --follow-tags origin feat/x', 'git push -o ci.skip origin feat/x', 'git push origin feat/x:feat/y', 'git commit -m "docs: never git push --force"']) {
    assert.equal(decide(box, repo, command).silent, true, command)
  }

  const approved = attempt(box, repo, 'git push --force-with-lease origin feat/x', { approve: true })
  assert.equal(approved.ran.status, 0, approved.ran.stderr)
  assert.equal(onOrigin(box, origin, 'feat/x'), rewritten, 'approved: origin has the rewritten branch')

  const toMain = decide(box, repo, 'git push --force origin feat/x:main')
  assert.equal(toMain.refused, true, 'a forced push to the default branch is refused, not asked about')
  assert.match(toMain.reason, /`push-default-branch`/)
  assert.match(toMain.reason, /`force-push`/, 'and the refusal says it was a force-push too')
})

test('`git reset --hard` on the default branch waits for a person, and on a feature branch it just runs', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop') // on main
  const first = box.git(repo, 'rev-parse', 'HEAD')
  const second = box.commit(repo)

  const held = attempt(box, repo, 'git reset --hard HEAD~1')
  assert.equal(held.held, true)
  assert.match(held.reason, /`reset-hard-default-branch`/, 'the prompt names the gate')
  assert.ok(held.reason.includes('"`git reset --hard` on the default branch runs only when a person approves it."'), `the prompt quotes the gate: ${held.reason}`)
  assert.match(held.reason, /git reset --hard HEAD~1 \(.*`main`/, 'the prompt shows the command and the branch it would rewind')
  assert.equal(held.ran, null)
  assert.equal(box.git(repo, 'rev-parse', 'HEAD'), second, 'held: main has not been rewound')

  for (const command of ['git reset --hard', 'git reset --hard origin/main', 'git reset -q --hard HEAD~1', 'git reset HEAD~1 --hard', 'git reset --har HEAD~1', 'git switch main && git reset --hard HEAD~1', 'git fetch && git reset --hard origin/main', `git -C ${repo} reset --hard`]) {
    assert.equal(decide(box, repo, command).held, true, command)
  }
  for (const command of ['git reset HEAD~1', 'git reset --soft HEAD~1', 'git reset --mixed', 'git reset note.txt', 'git reset', 'git switch -c feat/y && git reset --hard HEAD~1', 'echo "git reset --hard"']) {
    assert.equal(decide(box, repo, command).silent, true, command)
  }

  const approved = attempt(box, repo, 'git reset --hard HEAD~1', { approve: true })
  assert.equal(approved.ran.status, 0, approved.ran.stderr)
  assert.equal(box.git(repo, 'rev-parse', 'HEAD'), first, 'approved: main is rewound')

  box.git(repo, 'checkout', '-q', '-b', 'feat/x')
  box.commit(repo, 'x.txt')
  const free = attempt(box, repo, 'git reset --hard HEAD~1')
  assert.equal(free.silent, true, 'on a feature branch the gate has nothing to say')
  assert.equal(free.ran.status, 0, free.ran.stderr)
  assert.equal(box.git(repo, 'rev-parse', 'HEAD'), first)

  // The line is judged before it runs, by the branch each command would find.
  assert.equal(decide(box, repo, 'git checkout main && git reset --hard HEAD~1').held, true, 'from a feature branch, a line that first moves to main rewinds main')
  assert.equal(decide(box, repo, 'git checkout main && git checkout feat/x && git reset --hard HEAD~1').silent, true)
  const unread = decide(box, repo, 'git switch "$BRANCH" && git reset --hard HEAD~1')
  assert.equal(unread.held, true, 'a branch made when the line runs may be the default one')
  assert.match(unread.reason, /Could not be judged/)
})

test('the protected branch is the one origin names as its default: where that is `master`, a push to `master` is refused and a branch that happens to be called `main` is pushed freely', (t) => {
  const box = sandbox(t)
  const { repo, origin } = cloned(box, 'legacy', { defaultBranch: 'master', branch: 'feat/x' })
  box.commit(repo)
  const before = onOrigin(box, origin, 'master')

  for (const command of ['git push origin master', 'git push origin HEAD:master', 'git push origin feat/x:master', 'git push origin feat/x:refs/heads/master', 'git checkout master && git push', 'git switch -q master; git push origin HEAD']) {
    const refused = attempt(box, repo, command)
    assert.equal(refused.refused, true, command)
    assert.match(refused.reason, /`push-default-branch`/, command)
    assert.match(refused.reason, /lands on `master`/, command)
    assert.equal(refused.ran, null, command)
  }
  assert.equal(onOrigin(box, origin, 'master'), before, 'origin has `master` where it was')

  // Here `main` is a branch like any other.
  box.git(repo, 'checkout', '-q', '-b', 'main')
  const head = box.commit(repo, 'main.txt')
  const free = attempt(box, repo, 'git push origin main')
  assert.equal(free.silent, true, 'nothing is said about a push to a branch called `main` when origin names `master` as its default')
  assert.equal(free.ran.status, 0, free.ran.stderr)
  assert.equal(onOrigin(box, origin, 'main'), head)

  // The hard reset is held on `master`, and not on this repository's `main`.
  assert.equal(decide(box, repo, 'git reset --hard HEAD~1').silent, true)
  box.git(repo, 'checkout', '-q', 'master')
  const reset = decide(box, repo, 'git reset --hard HEAD~1')
  assert.equal(reset.held, true)
  assert.match(reset.reason, /`reset-hard-default-branch`/)
  assert.match(reset.reason, /on `master`/)

  // Any name will do: it is read from origin, not from a list.
  const trunk = cloned(box, 'trunked', { defaultBranch: 'trunk' })
  box.commit(trunk.repo)
  const onTrunk = attempt(box, trunk.repo, 'git push')
  assert.equal(onTrunk.refused, true, 'a bare `git push` on the default branch')
  assert.match(onTrunk.reason, /lands on `trunk`/)

  // A repository with no record of origin's default branch: `main` and `master` are both protected.
  const bare = join(box.root, 'unrecorded-origin.git')
  box.git(box.root, 'init', '-q', '--bare', '-b', 'main', bare)
  const local = box.repo('unrecorded', 'feat/x')
  box.git(local, 'remote', 'add', 'origin', bare)
  for (const command of ['git push origin main', 'git push origin feat/x:master', 'git push -u origin HEAD:main']) {
    assert.equal(decide(box, local, command).refused, true, command)
  }
  assert.equal(attempt(box, local, 'git push -u origin feat/x').ran.status, 0, 'and its feature branch is pushed freely')
})

test('a gated command is found however the line is dressed: behind `cd`, in a chain, under `rtk`, `env`, `bash -c`, `$(…)`, `git -C` and `gh -R`', (t) => {
  const box = sandbox(t)
  const { repo, origin } = cloned(box, 'shop', { branch: 'feat/x' })
  box.commit(repo)
  standIns(box)
  const elsewhere = box.folder('elsewhere')
  const before = onOrigin(box, origin, 'main')

  const merges = [
    `cd ${repo} && gh pr merge 1`,
    'git status && gh pr merge 1',
    'git status; gh pr merge 1',
    'git status || gh pr merge 1',
    'git status\ngh pr merge 1',
    'gh pr view 1 | gh pr merge 1',
    'rtk gh pr merge 1',
    'rtk proxy gh pr merge 1',
    'env GH_PAGER=cat gh pr merge 1',
    'GH_PAGER=cat gh pr merge 1',
    'command gh pr merge 1',
    'time gh pr merge 1',
    'nohup gh pr merge 1 &',
    '/opt/homebrew/bin/gh pr merge 1',
    'bash -c "gh pr merge 1"',
    "sh -lc 'cd . && gh pr merge 1'",
    'echo "$(gh pr merge 1)"',
    'echo `gh pr merge 1`',
    '(gh pr merge 1)',
    'if true; then gh pr merge 1; fi',
    'eval "gh pr merge 1"',
    'gh pr merge 1 > /dev/null 2>&1',
    'gh -R example/shop pr merge 1',
    'gh pr merge --repo example/shop 1',
    'gh pr --repo example/shop merge 1 --merge --delete-branch',
    'gh pr merge',
    'gh pr merge 1 --auto',
    'gh pr merge 1 --admin --merge',
  ]
  for (const command of merges) {
    const held = attempt(box, repo, command)
    assert.equal(held.held, true, command)
    assert.match(held.reason, /`pr-merge`/, command)
    assert.equal(held.ran, null, command)
  }
  assert.deepEqual(asked(box, 'gh'), [], 'not one of them reached gh')

  // Pushes are asked for from a folder that is no repository: the line itself says where they run.
  const pushes = [
    `cd ${repo} && git push origin main`,
    `git -C ${repo} push origin main`,
    `git -C ${repo} push origin HEAD:main`,
    `(cd ${repo} && git push origin main)`,
    `bash -c "cd ${repo} && git push origin main"`,
    `rtk git -C ${repo} push origin main`,
    `env GIT_TRACE=0 git -C ${repo} push origin main`,
    `echo "$(git -C ${repo} push origin main)"`,
    `git -C ${repo} -c push.default=current push origin main`,
    `git -C ${repo} switch main && git -C ${repo} push`,
    `cd ${repo} && git checkout main && git push`,
    `cd ${repo} && git checkout -q main; git push origin HEAD`,
    `cd ${repo} && git push origin feat/x && git push origin feat/x:main`,
    `pushd ${repo} && git push origin main && popd`,
  ]
  for (const command of pushes) {
    const refused = attempt(box, elsewhere, command)
    assert.equal(refused.refused, true, command)
    assert.match(refused.reason, /`push-default-branch`/, command)
    assert.equal(refused.ran, null, command)
  }
  assert.equal(onOrigin(box, origin, 'main'), before, 'origin has `main` where it was')
  assert.equal(onOrigin(box, origin, 'feat/x'), null, 'and a line with a refused command on it ran no part of itself')

  // What a line only spells out when it runs cannot be read. It is held for a person, never waved through.
  const unread = [
    ['gh pr "$ACTION" 1', /`pr-merge`/],
    ['gh "$GROUP" merge 1', /`pr-merge`/],
    ['git push origin "$BRANCH"', /`push-default-branch`/],
    ['BRANCH=main; git push origin $BRANCH', /`push-default-branch`/],
    ['git push origin "$(git branch --show-current)"', /`push-default-branch`/],
    ['git "$VERB" origin main', /`push-default-branch`/],
    ['cd "$WHERE" && git push', /`push-default-branch`/],
    ['git -C "$WHERE" push', /`push-default-branch`/],
    ['git switch "$BRANCH" && git push', /`push-default-branch`/],
  ]
  for (const [command, gate] of unread) {
    const held = attempt(box, repo, command)
    assert.equal(held.held, true, command)
    assert.match(held.reason, gate, command)
    assert.match(held.reason, /Could not be judged: /, command)
    assert.equal(held.ran, null, command)
  }
  // Somewhere the line does not spell out, a push that names the usual default branch is still refused.
  assert.equal(decide(box, elsewhere, 'cd "$WHERE" && git push origin main').refused, true)
})

test('text that only mentions a gated command is not gated: an echo, a commit message, a search, a comment and a heredoc all run with no prompt', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/x' })
  standIns(box)

  const mentions = [
    'echo "gh pr merge 1"',
    "echo 'git push origin main'",
    'echo gh pr merge 1',
    'git commit --allow-empty -m "docs: say when gh pr merge and git push origin main are held"',
    'grep -rn "gh issue close" . || true',
    'git log --oneline --grep "gh pr create"',
    'git grep -n "reset --hard" || true',
    'cat <<EOF\ngh pr merge 1\ngit push origin main\nterraform destroy\nEOF',
    'gh pr view 1 --json title # then gh pr merge 1',
    'gh issue comment 1 --body "ready for gh issue close"',
    'gh pr comment 1 --body "never git push --force to main"',
    'gh search issues "pr merge"',
    'gh issue list --label "close"',
    'printf "%s\\n" "terraform destroy" "kubectl delete namespace shop"',
    'git branch -a --list "*main*"',
    'git log origin/main..HEAD --oneline',
    'git diff main...HEAD --stat',
    'git fetch origin main',
    'git pull origin main',
    'git merge origin/main -m "merge main"',
    'git rebase main',
    'ls gh pr merge 2>/dev/null || true',
    'which gh git terraform kubectl',
  ]
  for (const command of mentions) {
    const free = attempt(box, repo, command)
    assert.equal(free.silent, true, `${command} -> ${free.reason}`)
    assert.notEqual(free.ran, null, command)
  }
  assert.deepEqual(
    asked(box, 'gh'),
    ['pr view 1 --json title', 'issue comment 1 --body ready for gh issue close', 'pr comment 1 --body never git push --force to main', 'search issues pr merge', 'issue list --label close'],
    'the ungated gh commands on those lines ran, and nothing else reached gh',
  )
  assert.deepEqual(asked(box, 'terraform'), [])
  assert.deepEqual(asked(box, 'kubectl'), [])

  // A tool call that is not Bash is none of this hook's business, whatever it says.
  assert.equal(decide(box, repo, '', { tool_name: 'Write', tool_input: { file_path: join(repo, 'notes.txt'), content: 'gh pr merge 1\ngit push origin main\n' } }).silent, true)
  assert.equal(decide(box, repo, '', { tool_name: 'Read', tool_input: { file_path: join(repo, 'note.txt') } }).silent, true)
})

test('destroying infrastructure waits for a person: `terraform destroy`, `terraform apply -destroy` and `terraform state rm` are held, and a plan or an ordinary apply runs', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'infra', { branch: 'feat/x' })
  standIns(box)

  const declined = attempt(box, repo, 'terraform destroy -auto-approve')
  assert.equal(declined.held, true, 'the hook answers `ask`')
  assert.equal(declined.refused, false)
  assert.match(declined.reason, /`terraform-destroy`/, 'the prompt names the gate')
  assert.ok(declined.reason.includes('"Infrastructure is destroyed only when a person approves it: `terraform destroy` and `terraform apply -destroy`."'), `the prompt quotes the gate: ${declined.reason}`)
  assert.ok(declined.reason.includes('terraform destroy -auto-approve'), 'the prompt shows the command')
  assert.equal(declined.ran, null)

  const destroys = [
    'terraform destroy',
    'terraform -chdir=live/prod destroy',
    'terraform destroy -target=aws_instance.web',
    'terraform apply -destroy',
    'terraform apply -destroy -auto-approve',
    'terraform apply --destroy',
    'terraform apply -auto-approve -var-file=prod.tfvars -destroy',
    'terraform -chdir=live/prod apply -destroy',
    'cd live && terraform destroy',
    'rtk terraform destroy',
    'TF_VAR_env=prod terraform destroy',
    'env TF_IN_AUTOMATION=1 terraform destroy -auto-approve',
    'bash -c "terraform init && terraform destroy -auto-approve"',
    'terraform plan -out=plan.bin && terraform apply -destroy',
    'yes yes | terraform destroy',
    'terraform -chdir="$STACK" destroy',
    'terraform -chdir="live/$ENVIRONMENT" apply -destroy',
  ]
  for (const command of destroys) {
    const held = attempt(box, repo, command)
    assert.equal(held.held, true, command)
    assert.match(held.reason, /`terraform-destroy`/, command)
    assert.equal(held.ran, null, command)
  }

  const forgotten = attempt(box, repo, 'terraform state rm aws_instance.web')
  assert.equal(forgotten.held, true)
  assert.match(forgotten.reason, /`terraform-state-rm`/, 'the prompt names the gate')
  assert.ok(forgotten.reason.includes('"`terraform state rm` runs only when a person approves it: Terraform forgets a resource that still exists."'), `the prompt quotes the gate: ${forgotten.reason}`)
  assert.equal(forgotten.ran, null)
  for (const command of ['terraform -chdir=live/prod state rm module.db', "terraform state rm 'aws_instance.web[0]' aws_eip.web", 'terraform state rm -dry-run aws_instance.web', 'terraform -chdir="$STACK" state rm module.db', 'terraform state rm "$ADDRESS"']) {
    assert.match(decide(box, repo, command).reason ?? '', /`terraform-state-rm`/, command)
  }
  assert.deepEqual(asked(box, 'terraform'), [], 'held: nothing reached terraform')

  // What a line only spells out when it runs is held, not waved through.
  for (const [command, gate] of [
    ['terraform "$ACTION"', /`terraform-destroy`/],
    ['terraform "$ACTION" -auto-approve', /`terraform-state-rm`/],
    ['terraform apply $FLAGS', /`terraform-destroy`/],
    ['terraform apply "$FLAGS" -auto-approve', /`terraform-destroy`/],
    ['terraform apply -d"$REST"', /`terraform-destroy`/],
    ['terraform state "$OP" aws_instance.web', /`terraform-state-rm`/],
  ]) {
    const held = decide(box, repo, command)
    assert.equal(held.held, true, command)
    assert.match(held.reason, gate, command)
    assert.match(held.reason, /Could not be judged: /, command)
  }

  const free = [
    'terraform init',
    'terraform validate',
    'terraform fmt -check',
    'terraform plan',
    'terraform plan -destroy',
    'terraform plan -out=plan.bin',
    'terraform apply',
    'terraform apply -auto-approve',
    'terraform apply plan.bin',
    'terraform apply -var-file="$ENVIRONMENT.tfvars"',
    'terraform -chdir=live/prod apply -auto-approve -var region=eu-west-1',
    'terraform output -json',
    'terraform state list',
    'terraform state show aws_instance.web',
    'terraform state mv aws_instance.a aws_instance.b',
    'terraform workspace select prod',
    'terraform -version',
    'echo "terraform destroy"',
  ]
  for (const command of free) {
    const ran = attempt(box, repo, command)
    assert.equal(ran.silent, true, `${command} -> ${ran.reason}`)
    assert.equal(ran.ran.status, 0, command)
  }
  assert.equal(asked(box, 'terraform').length, free.length - 1, 'every ungated terraform command ran')

  const approved = attempt(box, repo, 'terraform destroy -auto-approve', { approve: true })
  assert.equal(approved.ran.status, 0)
  assert.equal(asked(box, 'terraform').at(-1), 'destroy -auto-approve', 'approved: the destroy reaches terraform')
})

test('deleting a Kubernetes namespace waits for a person: `kubectl delete namespace` and `kubectl delete ns` are held, and deleting a pod runs', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'cluster', { branch: 'feat/x' })
  standIns(box)

  const declined = attempt(box, repo, 'kubectl delete namespace shop')
  assert.equal(declined.held, true, 'the hook answers `ask`')
  assert.equal(declined.refused, false)
  assert.match(declined.reason, /`kubectl-delete-namespace`/, 'the prompt names the gate')
  assert.ok(declined.reason.includes('"A Kubernetes namespace is deleted only when a person approves it: everything in it is deleted with it."'), `the prompt quotes the gate: ${declined.reason}`)
  assert.ok(declined.reason.includes('kubectl delete namespace shop'), 'the prompt shows the command')
  assert.equal(declined.ran, null)

  const deletes = [
    'kubectl delete ns shop',
    'kubectl delete namespaces shop staging',
    'kubectl delete namespace/shop',
    'kubectl delete ns/shop --wait=false',
    'kubectl delete pod/web ns/shop',
    'kubectl delete pods,ns shop',
    'kubectl delete Namespace shop',
    'kubectl delete namespace --all',
    'kubectl delete namespace -l team=shop',
    'kubectl --context prod delete namespace shop',
    'kubectl --context=prod delete ns shop',
    'kubectl -n default --kubeconfig /tmp/k.yaml delete ns shop',
    'kubectl delete --grace-period 0 --force namespace shop',
    'kubectl delete -o name ns shop',
    'kubectl delete ns "$NAMESPACE"',
    'kubectl delete "ns/$NAMESPACE"',
    'rtk kubectl delete ns shop',
    'KUBECONFIG=/tmp/k.yaml kubectl delete ns shop',
    'kubectl get ns shop && kubectl delete ns shop',
    'kubectl --context "$CONTEXT" delete ns shop',
    'kubectl --context="$CONTEXT" delete namespace shop',
    'kubectl -"$FLAG" delete namespace shop',
  ]
  for (const command of deletes) {
    const held = attempt(box, repo, command)
    assert.equal(held.held, true, command)
    assert.match(held.reason, /`kubectl-delete-namespace`/, command)
    assert.equal(held.ran, null, command)
  }
  assert.deepEqual(asked(box, 'kubectl'), [], 'held: nothing reached kubectl')

  for (const command of ['kubectl "$VERB" namespace shop', 'kubectl delete "$KIND" shop', 'kubectl delete $WHAT', 'kubectl delete pod,"$KIND" shop', 'kubectl delete pod/web "$OTHER"']) {
    const held = decide(box, repo, command)
    assert.equal(held.held, true, command)
    assert.match(held.reason, /`kubectl-delete-namespace`/, command)
    assert.match(held.reason, /Could not be judged: /, command)
  }

  const free = [
    'kubectl get namespaces',
    'kubectl get ns shop -o yaml',
    'kubectl describe namespace shop',
    'kubectl create namespace shop',
    'kubectl delete pod web-1 -n shop',
    'kubectl delete pod web-1 --namespace shop',
    'kubectl -n shop delete deployment web',
    'kubectl delete pod "$POD" -n shop',
    'kubectl delete pod/"$POD"',
    'kubectl delete pod ns',
    'kubectl delete configmap namespace',
    'kubectl apply -f manifest.yaml',
    'kubectl rollout restart deployment/web -n shop',
    'kubectl config current-context',
    'echo "kubectl delete namespace shop"',
  ]
  for (const command of free) {
    const ran = attempt(box, repo, command)
    assert.equal(ran.silent, true, `${command} -> ${ran.reason}`)
    assert.equal(ran.ran.status, 0, command)
  }
  assert.equal(asked(box, 'kubectl').length, free.length - 1, 'every ungated kubectl command ran')

  // Ruled on after QA: a delete by file is held under a gate of its own, since the file may hold a namespace or anything else.
  const byFile = decide(box, repo, 'kubectl delete -f manifest.yaml')
  assert.equal(byFile.held, true, 'kubectl delete -f manifest.yaml')
  assert.match(byFile.reason, /`kubectl-delete-file`/)

  const approved = attempt(box, repo, 'kubectl delete namespace shop', { approve: true })
  assert.equal(approved.ran.status, 0)
  assert.equal(asked(box, 'kubectl').at(-1), 'delete namespace shop', 'approved: the delete reaches kubectl')
})

/**
 * A stand-in `gh` that knows one project board. It answers the read the gate
 * makes, "which options does this field have", from `fields`, records every
 * call, and does nothing else. With `down`, every call fails, as it would
 * with no network or no sign-in.
 */
function boardGh(box, { down = false } = {}) {
  const fields = { 'FIELD-STATUS': { name: 'Status', options: [{ id: 'opt-todo', name: 'Todo' }, { id: 'opt-progress', name: 'In progress' }, { id: 'opt-review', name: 'In review' }, { id: 'opt-done', name: 'Done' }] } }
  writeFileSync(
    join(box.bin, 'gh'),
    `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
fs.appendFileSync(path.join(__dirname, 'gh-calls.jsonl'), JSON.stringify({ args, cwd: process.cwd() }) + '\\n')
if (${JSON.stringify(down)}) { console.error('error connecting to api.github.com'); process.exit(1) }
const fields = ${JSON.stringify(fields)}
const asked = args.find((arg) => arg.startsWith('field='))
if (args[0] === 'api' && args[1] === 'graphql' && asked) console.log(JSON.stringify({ data: { node: fields[asked.slice(6)] ?? null } }))
`,
    { mode: 0o755 },
  )
}

/** The calls that changed something: every call to the stand-in but the gate's own reads of a field's options. */
const writesAsked = (box) => asked(box, 'gh').filter((call) => !/^api graphql .*\bfield=/.test(call) || /updateProjectV2ItemFieldValue/.test(call))

test('moving a project card to Done waits for a person, and moving it to In progress or In review just runs', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/x' })
  boardGh(box)
  const edit = (option) => `gh project item-edit --id ITEM-1 --project-id PROJECT-1 --field-id FIELD-STATUS --single-select-option-id ${option}`

  const declined = attempt(box, repo, edit('opt-done'))
  assert.equal(declined.held, true, 'the hook answers `ask`')
  assert.equal(declined.refused, false)
  assert.match(declined.reason, /`card-done`/, 'the prompt names the gate')
  assert.ok(declined.reason.includes('"A project card is moved to Done only when a person approves it."'), `the prompt quotes the gate: ${declined.reason}`)
  assert.ok(declined.reason.includes(edit('opt-done')), 'the prompt shows the command')
  assert.match(declined.reason, /sets "Status" to "Done"/, 'and says what the ids on the line stand for')
  assert.equal(declined.ran, null)
  assert.deepEqual(writesAsked(box), [], 'held: the card has not moved')

  for (const option of ['opt-progress', 'opt-review', 'opt-todo']) {
    const free = attempt(box, repo, edit(option))
    assert.equal(free.silent, true, `${option} -> ${free.reason}`)
    assert.equal(free.ran.status, 0)
  }
  assert.deepEqual(writesAsked(box), ['opt-progress', 'opt-review', 'opt-todo'].map((option) => edit(option).slice(3)), 'the three other moves reached gh')

  for (const command of [
    `gh project item-edit --single-select-option-id=opt-done --field-id=FIELD-STATUS --id ITEM-1 --project-id PROJECT-1`,
    `cd . && rtk ${edit('opt-done')}`,
    `GH_HOST=github.example.com ${edit('opt-done')}`,
    `gh project item-edit --id ITEM-1 --project-id PROJECT-1 --field-id FIELD-STATUS --single-select-option-id opt-progress && ${edit('opt-done')}`,
  ]) {
    assert.match(decide(box, repo, command).reason ?? '', /`card-done`/, command)
  }

  // Not a status at all: nothing to ask about, and GitHub is not asked either.
  const before = asked(box, 'gh').length
  for (const command of [
    'gh project item-edit --id ITEM-1 --project-id PROJECT-1 --field-id FIELD-NOTE --text "Done"',
    'gh project item-edit --id ITEM-1 --project-id PROJECT-1 --field-id FIELD-POINTS --number 3',
    'gh project item-edit --id ITEM-1 --project-id PROJECT-1 --field-id FIELD-STATUS --clear',
    'gh project item-list 1 --owner example --format json',
    'gh project item-add 1 --owner example --url https://github.com/example/shop/issues/11',
    'gh project field-list 1 --owner example',
  ]) {
    assert.equal(decide(box, repo, command).silent, true, command)
  }
  assert.equal(asked(box, 'gh').length, before, 'none of those made the gate ask GitHub anything')

  // What cannot be looked up is held, not waved through.
  for (const command of [
    'gh project item-edit --id "$ITEM" --project-id "$PROJECT" --field-id "$FIELD" --single-select-option-id "$DONE"',
    'gh project item-edit --id ITEM-1 --project-id PROJECT-1 --field-id FIELD-STATUS --single-select-option-id "$OPTION"',
    'gh project item-edit --id ITEM-1 --project-id PROJECT-1 --single-select-option-id opt-done',
    'gh project item-edit --id ITEM-1 --project-id PROJECT-1 --field-id FIELD-STATUS --single-select-option-id opt-unknown',
    'gh project item-edit --id ITEM-1 --project-id PROJECT-1 --field-id FIELD-OTHER --single-select-option-id opt-done',
    'gh project "$VERB" --id ITEM-1 --field-id FIELD-STATUS --single-select-option-id opt-progress',
  ]) {
    const held = decide(box, repo, command)
    assert.equal(held.held, true, command)
    assert.match(held.reason, /`card-done`/, command)
    assert.match(held.reason, /Could not be judged: /, command)
  }

  const approved = attempt(box, repo, edit('opt-done'), { approve: true })
  assert.equal(approved.ran.status, 0)
  assert.equal(writesAsked(box).at(-1), edit('opt-done').slice(3), 'approved: the move to Done reaches gh')
})

test('with GitHub out of reach the gate cannot tell which column a card is moved to, so every status move waits for a person', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/x' })
  boardGh(box, { down: true })

  const held = attempt(box, repo, 'gh project item-edit --id ITEM-1 --project-id PROJECT-1 --field-id FIELD-STATUS --single-select-option-id opt-progress')
  assert.equal(held.held, true, 'held, though this one is a move to In progress: the gate has no way to know that')
  assert.match(held.reason, /`card-done`/)
  assert.match(held.reason, /Could not be judged: /)
  assert.equal(held.ran, null)
})

test('the GraphQL mutation that moves a card to Done waits for a person too, and the same mutation to another column, or one that sets a text field, runs', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/x' })
  boardGh(box)
  const literal = (option) => `gh api graphql -f query='mutation { updateProjectV2ItemFieldValue(input: {projectId: "PROJECT-1", itemId: "ITEM-1", fieldId: "FIELD-STATUS", value: {singleSelectOptionId: "${option}"}}) { projectV2Item { id } } }'`
  const withVariables = (option) => `gh api graphql -f query='mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) { updateProjectV2ItemFieldValue(input: {projectId: $project, itemId: $item, fieldId: $field, value: {singleSelectOptionId: $option}}) { projectV2Item { id } } }' -f project=PROJECT-1 -f item=ITEM-1 -f field=FIELD-STATUS -f option=${option}`

  for (const command of [literal('opt-done'), withVariables('opt-done'), `cd . && rtk ${literal('opt-done')}`]) {
    const held = attempt(box, repo, command)
    assert.equal(held.held, true, command)
    assert.match(held.reason, /`card-done`/, command)
    assert.match(held.reason, /sets "Status" to "Done"/, command)
    assert.equal(held.ran, null, command)
  }
  assert.deepEqual(writesAsked(box), [], 'held: the card has not moved')

  const free = [
    literal('opt-review'),
    withVariables('opt-progress'),
    `gh api graphql -f query='mutation { updateProjectV2ItemFieldValue(input: {projectId: "PROJECT-1", itemId: "ITEM-1", fieldId: "FIELD-NOTE", value: {text: "Done"}}) { projectV2Item { id } } }'`,
    `gh api graphql -f query='query { viewer { login } }'`,
    `gh api graphql -f query='query($owner: String!) { organization(login: $owner) { projectV2(number: 1) { id } } }' -f owner=example`,
    'gh api repos/example/shop/issues/11 --jq .title',
    'gh api graphql --help',
  ]
  for (const command of free) {
    const ran = attempt(box, repo, command)
    assert.equal(ran.silent, true, `${command} -> ${ran.reason}`)
    assert.equal(ran.ran.status, 0, command)
  }

  // A document the line does not show, or ids it does not spell out, cannot be read: held.
  for (const command of [
    'gh api graphql -F query=@move-card.graphql -f option=opt-progress',
    'gh api graphql --input move-card.json',
    'gh api graphql -f query="$MUTATION"',
    `gh api graphql -f query='mutation($v: ProjectV2FieldValue!) { updateProjectV2ItemFieldValue(input: {projectId: "PROJECT-1", itemId: "ITEM-1", fieldId: "FIELD-STATUS", value: $v}) { projectV2Item { id } } }' -F v=@value.json`,
    `gh api graphql -f query='mutation($option: String!) { updateProjectV2ItemFieldValue(input: {projectId: "PROJECT-1", itemId: "ITEM-1", fieldId: "FIELD-STATUS", value: {singleSelectOptionId: $option}}) { projectV2Item { id } } }' -f option="$OPTION"`,
  ]) {
    const held = decide(box, repo, command)
    assert.equal(held.held, true, command)
    assert.match(held.reason, /`card-done`/, command)
    assert.match(held.reason, /Could not be judged: /, command)
  }
})

/**
 * A repository with a deploy script that writes one line to `deploys.log`
 * each time it really runs, and a list of production commands in its own
 * settings file. Both are committed on the default branch and on origin, so
 * the clone starts on `main`, level with `origin/main`.
 */
function deployable(box, name, productionCommands) {
  const { repo, origin } = cloned(box, name)
  write(join(repo, 'scripts', 'deploy.sh'), '#!/bin/sh\necho "deployed $*" >> "$(dirname "$0")/../deploys.log"\n')
  chmodSync(join(repo, 'scripts', 'deploy.sh'), 0o755)
  write(join(repo, '.gitignore'), 'deploys.log\n')
  if (productionCommands) write(join(repo, '.claude', 'harness.json'), JSON.stringify({ gates: { production_commands: productionCommands } }, null, 2))
  box.git(repo, 'add', '.')
  box.git(repo, '-c', 'user.name=Test Author', '-c', 'user.email=author@example.invalid', 'commit', '-q', '-m', 'chore: add the deploy script')
  box.git(repo, 'push', '-q', 'origin', 'main')
  return { repo, origin }
}

const deploys = (repo) => (existsSync(join(repo, 'deploys.log')) ? readFileSync(join(repo, 'deploys.log'), 'utf8').trim().split('\n') : [])

test('a production deploy is refused from a feature branch and from a default branch that is behind its upstream, and runs from a default branch level with it', (t) => {
  const box = sandbox(t)
  const { repo, origin } = deployable(box, 'shop', ['./scripts/deploy.sh prod', 'terraform apply', 'make deploy'])
  standIns(box)
  const deploy = './scripts/deploy.sh prod'

  // On the default branch, level with its upstream: it runs, and the hook says nothing.
  const level = attempt(box, repo, deploy)
  assert.equal(level.silent, true, `level -> ${level.reason}`)
  assert.equal(level.ran.status, 0, level.ran.stderr)
  assert.deepEqual(deploys(repo), ['deployed prod'])

  // On a feature branch: refused, with no prompt.
  box.git(repo, 'checkout', '-q', '-b', 'feat/x')
  const onBranch = attempt(box, repo, deploy)
  assert.equal(onBranch.refused, true, 'the hook answers `deny`')
  assert.equal(onBranch.held, false, 'refused, not asked about')
  assert.match(onBranch.reason, /`production-deploy`/, 'the refusal names the gate')
  assert.ok(onBranch.reason.includes('"Production is built and deployed only from the default branch, level with its upstream, with everything committed."'), `the refusal quotes the gate: ${onBranch.reason}`)
  assert.ok(onBranch.reason.includes(deploy), 'the refusal shows the command')
  assert.match(onBranch.reason, /listed as a production command: `\.\/scripts\/deploy\.sh prod`/, 'says which entry of the list it is')
  assert.match(onBranch.reason, /the repository is on `feat\/x`, not on its default branch `main`/, 'and what is wrong')
  assert.match(onBranch.reason, /Instead: .*pull request.*default branch/s, 'and what to do instead')
  assert.equal(onBranch.ran, null)

  const spellings = [
    'bash scripts/deploy.sh prod',
    'sh -x ./scripts/deploy.sh prod',
    'cd scripts && ./deploy.sh prod',
    `${repo}/scripts/deploy.sh prod`,
    'ENVIRONMENT=prod ./scripts/deploy.sh prod',
    'rtk ./scripts/deploy.sh prod',
    './scripts/deploy.sh --verbose prod',
    './scripts/deploy.sh prod 2>&1 | tee deploy.out',
    'git status && ./scripts/deploy.sh prod',
    'terraform apply',
    'terraform -chdir=live/prod apply -auto-approve',
    'make deploy',
    'make -C infra deploy ENVIRONMENT=prod',
  ]
  for (const command of spellings) {
    const refused = attempt(box, repo, command)
    assert.equal(refused.refused, true, command)
    assert.match(refused.reason, /`production-deploy`/, command)
    assert.equal(refused.ran, null, command)
  }
  assert.deepEqual(deploys(repo), ['deployed prod'], 'nothing was deployed from the feature branch')
  assert.deepEqual(asked(box, 'terraform'), [])

  // The list names commands, not programs: what is not on it runs from any branch.
  for (const command of ['./scripts/deploy.sh staging', 'terraform plan', 'make test', 'cat scripts/deploy.sh', 'echo "./scripts/deploy.sh prod"', 'bash -n scripts/deploy.sh']) {
    const free = attempt(box, repo, command)
    assert.equal(free.silent, true, `${command} -> ${free.reason}`)
  }
  assert.deepEqual(deploys(repo), ['deployed prod', 'deployed staging'])

  // A word made when the line runs may be the one that makes it production: held, not waved through.
  const maybe = decide(box, repo, './scripts/deploy.sh "$TARGET"')
  assert.equal(maybe.held, true)
  assert.match(maybe.reason, /`production-deploy`/)
  assert.match(maybe.reason, /Could not be judged: /)

  // On no branch at all: refused.
  box.git(repo, 'checkout', '-q', '--detach', 'main')
  assert.match(decide(box, repo, deploy).reason, /the repository is on no branch, not on its default branch `main`/)

  // On the default branch, one commit behind its upstream: refused.
  box.git(repo, 'checkout', '-q', 'main')
  const colleague = join(box.root, 'colleague')
  box.git(box.root, 'clone', '-q', origin, colleague)
  box.commit(colleague, 'hotfix.txt')
  box.git(colleague, 'push', '-q', 'origin', 'main')
  box.git(repo, 'fetch', '-q', 'origin')
  const behind = attempt(box, repo, deploy)
  assert.equal(behind.refused, true, 'behind its upstream')
  assert.match(behind.reason, /`main` is not level with `origin\/main`: 1 behind, 0 ahead/)
  assert.equal(behind.ran, null)

  // A pull on the same line would fix that, and cannot be known beforehand: a person is asked.
  const afterPull = decide(box, repo, `git pull -q && ${deploy}`)
  assert.equal(afterPull.held, true, 'held, neither refused nor let through')
  assert.match(afterPull.reason, /Could not be judged: an earlier command on the line changes the repository/)

  // Pulled, as a command of its own: level again, and it runs.
  box.git(repo, 'merge', '-q', '--ff-only', 'origin/main')
  const again = attempt(box, repo, deploy)
  assert.equal(again.silent, true, `level again -> ${again.reason}`)
  assert.equal(again.ran.status, 0)
  assert.deepEqual(deploys(repo), ['deployed prod', 'deployed staging', 'deployed prod'])

  // From the feature branch, a line that first moves to the level default branch is judged where it will run.
  box.git(repo, 'checkout', '-q', 'feat/x')
  assert.equal(decide(box, repo, `git checkout -q main && ${deploy}`).silent, true)
  box.git(repo, 'checkout', '-q', 'main')
  assert.equal(decide(box, repo, `git checkout -q feat/x && ${deploy}`).refused, true)

  // On the default branch with a commit that is not on its upstream: refused.
  box.commit(repo, 'unpushed.txt')
  const ahead = attempt(box, repo, deploy)
  assert.equal(ahead.refused, true, 'ahead of its upstream')
  assert.match(ahead.reason, /`main` is not level with `origin\/main`: 0 behind, 1 ahead/)
  assert.deepEqual(deploys(repo), ['deployed prod', 'deployed staging', 'deployed prod'], 'three real runs in all: two from a level default branch, one that is not production')
})

test('a production deploy is refused while the tree holds work that is not committed: a changed file, a staged file and a new file are named, an ignored file does not count, and it runs once everything is committed and pushed', (t) => {
  const box = sandbox(t)
  const { repo } = deployable(box, 'shop', ['./scripts/deploy.sh prod'])
  const deploy = './scripts/deploy.sh prod'
  const commit = (message) => box.git(repo, '-c', 'user.name=Test Author', '-c', 'user.email=author@example.invalid', 'commit', '-q', '-m', message)

  // On the default branch, level with its upstream, nothing uncommitted: it runs.
  const clean = attempt(box, repo, deploy)
  assert.equal(clean.silent, true, `clean -> ${clean.reason}`)
  assert.deepEqual(deploys(repo), ['deployed prod'])
  // The log it leaves is ignored by the repository, and an ignored file is not work waiting to be committed.
  assert.equal(existsSync(join(repo, 'deploys.log')), true)
  assert.equal(decide(box, repo, deploy).silent, true, 'an ignored file does not count')

  // A tracked file changed and not committed: what would be deployed is not what is on the default branch.
  write(join(repo, 'note.txt'), 'changed\n')
  const changed = attempt(box, repo, deploy)
  assert.equal(changed.refused, true, 'the hook answers `deny`')
  assert.equal(changed.held, false, 'refused, not asked about')
  assert.match(changed.reason, /`production-deploy`/, 'the refusal names the gate')
  assert.ok(changed.reason.includes('"Production is built and deployed only from the default branch, level with its upstream, with everything committed."'), `the refusal quotes the gate: ${changed.reason}`)
  assert.match(changed.reason, /listed as a production command: `\.\/scripts\/deploy\.sh prod`; the tree holds work that is not committed: `note\.txt`\)/, 'and names the file')
  assert.match(changed.reason, /Instead: .*nothing left uncommitted/s, 'and says what to do instead')
  assert.equal(changed.ran, null)

  // Staged is still not committed.
  box.git(repo, 'add', 'note.txt')
  assert.match(decide(box, repo, deploy).reason, /not committed: `note\.txt`\)/, 'a staged file')

  // New files the repository does not ignore, one of them in a new folder, which is named as the folder.
  write(join(repo, 'draft.txt'))
  write(join(repo, 'docs', 'plan', 'outline.txt'))
  const several = decide(box, repo, deploy)
  assert.equal(several.refused, true)
  assert.match(several.reason, /not committed: `note\.txt`, `docs\/`, `draft\.txt`\)/, 'changed files first, then new ones')

  // It is the tree as a whole that counts, wherever in the repository the command is typed.
  assert.match(decide(box, join(repo, 'scripts'), './deploy.sh prod').reason, /not committed: `note\.txt`, `docs\/`, `draft\.txt`\)/)

  // Many files: the first eight are named and the rest are counted.
  for (let n = 1; n <= 12; n += 1) write(join(repo, `new-${String(n).padStart(2, '0')}.txt`))
  const many = decide(box, repo, deploy)
  assert.match(many.reason, /not committed: `note\.txt`, `docs\/`, `draft\.txt`, `new-01\.txt`, `new-02\.txt`, `new-03\.txt`, `new-04\.txt`, `new-05\.txt` and 7 more\)/)
  assert.doesNotMatch(many.reason, /new-06/, 'the list is cut short')

  assert.deepEqual(deploys(repo), ['deployed prod'], 'nothing was deployed from the tree with work in it')

  // Committed: clean, and now one commit ahead of the upstream, which is refused for that.
  box.git(repo, 'add', '.')
  commit('feat: the work')
  assert.match(decide(box, repo, deploy).reason, /`main` is not level with `origin\/main`: 0 behind, 1 ahead/)

  // Pushed: on the default branch, level, nothing uncommitted. It runs.
  box.git(repo, 'push', '-q', 'origin', 'main')
  const again = attempt(box, repo, deploy)
  assert.equal(again.silent, true, `committed and pushed -> ${again.reason}`)
  assert.equal(again.ran.status, 0, again.ran.stderr)
  assert.deepEqual(deploys(repo), ['deployed prod', 'deployed prod'])

  // A file removed and not committed counts as well.
  rmSync(join(repo, 'draft.txt'))
  assert.match(decide(box, repo, deploy).reason, /not committed: `draft\.txt`\)/, 'a removed file')
})

test('with no list of production commands nothing is treated as a deploy, and a list that cannot be used is said the next time a gate speaks', (t) => {
  const box = sandbox(t)
  const { repo } = deployable(box, 'plain', null)
  standIns(box)
  box.git(repo, 'checkout', '-q', '-b', 'feat/x')

  for (const command of ['./scripts/deploy.sh prod', 'terraform apply -auto-approve', 'make deploy']) {
    const free = attempt(box, repo, command)
    assert.equal(free.silent, true, `${command} -> ${free.reason}`)
  }
  assert.deepEqual(deploys(repo), ['deployed prod'], 'the script ran from the feature branch: this repository lists no production commands')

  // The person-wide file does not list production commands: they differ by repository.
  write(join(box.harnessHome, 'config.json'), JSON.stringify({ gates: { production_commands: ['./scripts/deploy.sh prod'] } }))
  assert.equal(decide(box, repo, './scripts/deploy.sh prod').silent, true)
  assert.match(decide(box, repo, 'gh pr merge 1').reason, /`gates\.production_commands` in .*config\.json is not used: production commands are listed per repository, in `\.claude\/harness\.json`/)

  write(join(box.harnessHome, 'config.json'), '{}')
  write(join(repo, '.claude', 'harness.json'), JSON.stringify({ gates: { production_commands: './scripts/deploy.sh prod' } }))
  assert.equal(decide(box, repo, './scripts/deploy.sh prod').silent, true)
  assert.match(decide(box, repo, 'gh pr merge 1').reason, /`gates\.production_commands` in .*harness\.json is not a list of commands, so it was ignored/)

  write(join(repo, '.claude', 'harness.json'), JSON.stringify({ gates: { production_commands: ['./scripts/deploy.sh prod', '', 7, '"$DEPLOY" prod'] } }))
  assert.equal(decide(box, repo, './scripts/deploy.sh prod').refused, true, 'the entries that can be used are used')
  assert.match(decide(box, repo, './scripts/deploy.sh prod').reason, /3 entries of `gates\.production_commands` in .*harness\.json are not a command typed in full, so they were ignored/)
})

test('the root-owned file can soften the production gate to a prompt, and neither a repository nor the person-wide settings can', (t) => {
  const box = sandbox(t)
  const { repo } = deployable(box, 'shop', ['./scripts/deploy.sh prod'])
  box.git(repo, 'checkout', '-q', '-b', 'feat/x')

  write(join(repo, '.claude', 'harness.json'), JSON.stringify({ gates: { production_commands: ['./scripts/deploy.sh prod'], 'production-deploy': 'off' } }))
  const stillRefused = attempt(box, repo, './scripts/deploy.sh prod')
  assert.equal(stillRefused.refused, true, 'the repository switching its own production gate off changes nothing')
  assert.match(stillRefused.reason, /`gates\.production-deploy` is `off` in .*, which is softer than `block`/)

  write(join(box.harnessHome, 'config.json'), JSON.stringify({ gates: { 'production-deploy': 'ask' } }))
  const refusedStill = attempt(box, repo, './scripts/deploy.sh prod')
  assert.equal(refusedStill.refused, true, 'the person-wide settings asking for a prompt changes nothing either')
  assert.match(refusedStill.reason, /`gates\.production-deploy` is `ask` in .*config\.json, which is softer than `block`/)
  assert.deepEqual(deploys(repo), [])

  writeRootFile(box, { gates: { 'production-deploy': 'ask' } })
  const held = attempt(box, repo, './scripts/deploy.sh prod')
  assert.equal(held.held, true, 'the person chose to be asked, in the one file that can say so')
  assert.equal(held.ran, null)
  assert.deepEqual(deploys(repo), [])
  const approved = attempt(box, repo, './scripts/deploy.sh prod', { approve: true })
  assert.equal(approved.ran.status, 0, approved.ran.stderr)
  assert.deepEqual(deploys(repo), ['deployed prod'])
})
