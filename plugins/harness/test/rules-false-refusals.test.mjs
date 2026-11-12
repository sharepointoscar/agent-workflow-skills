/**
 * #8 · [Task] Mechanical rules are refused at the tool call and at the end of a turn.
 *
 * The other side of every refusal: the commands and messages of an ordinary
 * working day, which no rule is about and which must go through untouched. A
 * person who meets a refusal for `git pull` or `sudo ls` switches the rules
 * off, and then nothing is held. Each one is handed to the real hook script in
 * a real repository, on a feature branch and on the default branch, and the
 * hook must say nothing at all: no refusal and no warning.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox, stopPayload } from './helpers/sandbox.mjs'

const TOOL_HOOK = join(PLUGIN_ROOT, 'hooks', 'rules-tool.mjs')
const STOP_HOOK = join(PLUGIN_ROOT, 'hooks', 'rules-stop.mjs')
const SESSION = '11111111-2222-4333-8444-555555555555'
/** On a busy machine git can be slow; the rule is what is tested here, not the machine. */
const PATIENT = { HARNESS_GIT_TIMEOUT_MS: '60000' }

/** What the tool hook answers to a Bash call for `command` in `cwd`. The command itself is never run. */
function ask(box, cwd, command) {
  const payload = { session_id: SESSION, transcript_path: join(cwd, 'none.jsonl'), cwd, permission_mode: 'bypassPermissions', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: 'toolu_under_test' }
  const hook = spawnSync(process.execPath, [TOOL_HOOK], { input: JSON.stringify(payload), env: { ...box.env, ...PATIENT }, encoding: 'utf8', cwd })
  assert.equal(hook.status, 0, `the hook exits 0 whatever it decides; stderr: ${hook.stderr}`)
  const answer = hook.stdout ? JSON.parse(hook.stdout) : null
  return { silent: hook.stdout === '', refused: answer?.hookSpecificOutput?.permissionDecision === 'deny', said: answer?.hookSpecificOutput?.permissionDecisionReason ?? answer?.systemMessage ?? null }
}

/** What the stop hook answers to a turn that ends in `cwd` with `message` as its last message. */
function endTurn(box, cwd, message) {
  const payload = stopPayload({ sessionId: SESSION, transcriptPath: join(box.projects, 'project', `${SESSION}.jsonl`), cwd, lastMessage: message })
  const hook = spawnSync(process.execPath, [STOP_HOOK], { input: JSON.stringify(payload), env: { ...box.env, ...PATIENT }, encoding: 'utf8', cwd })
  assert.equal(hook.status, 0, `the hook exits 0 whatever it decides; stderr: ${hook.stderr}`)
  const answer = hook.stdout ? JSON.parse(hook.stdout) : null
  return { silent: hook.stdout === '', sentBack: answer?.decision === 'block', said: answer?.reason ?? answer?.systemMessage ?? null }
}

/** A hook that broke also says nothing, so silence proves a rule only when the hook wrote down no failure. */
function hookFailures(box) {
  const log = join(box.harnessHome, 'logs', 'errors.log')
  return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []
}

/** The commands of an ordinary day that are the same on any branch. */
const ANYWHERE = [
  'git add src/x.js',
  'git add -p',
  'git add -N src/x.js',
  'git add src/ docs/*.md',
  'git status',
  'git pull',
  'git pull --rebase origin main',
  'git fetch',
  'git fetch origin main:main',
  'git stash',
  'git stash -u && git pull && git stash pop',
  'git log --oneline -5',
  'git diff --stat',
  'git checkout -b x && git commit -m y',
  'git switch -c feat/9-next && git add src/x.js && git commit -m "feat: next"',
  'git commit --dry-run',
  'git branch -d feat/old',
  'gh pr merge 1 --merge',
  'gh pr merge 1 --merge --admin --delete-branch',
  'gh pr list -s open',
  'gh pr view 1 --json state -q .state',
  'gh api repos/o/r/pulls',
  'gh api repos/o/r/pulls/1/merge -X PUT -f merge_method=merge',
  'sudo ls',
  'find . -name x',
  'find . -name "*.orig" -exec rm {} \\;',
  'xargs echo',
  'git ls-files -m | xargs wc -l',
  'echo "git add -A"',
  'echo "git commit -am x && gh pr merge 1 --squash" > notes.txt',
]

/** The commands that land work, which run on a branch of their own. */
const ON_A_FEATURE_BRANCH = [
  'git commit -m "fix: a"',
  'git commit -m "add -A support"',
  'git commit -m "docs: what -a and --all do" -m "git add . and git commit -a are refused"',
  'git commit -m "$(cat <<\'EOF\'\nfeat: add -A support\n\nNames git add . and git commit -a, and closes #12.\nEOF\n)"',
  'git commit --amend --no-edit',
  'git add src/x.js && git commit -m "feat: x" && git push -u origin HEAD',
  'git merge main',
  'git rebase main',
  'git cherry-pick 1a2b3c4',
  'git revert --no-edit HEAD',
]

test('the commands of an ordinary day are not refused, on a feature branch or on the default branch', (t) => {
  const box = sandbox(t)
  const feature = box.repo('shop', 'feat/8-rules')
  const onDefault = box.repo('docs', 'main')
  for (const repo of [feature, onDefault]) {
    mkdirSync(join(repo, 'src'))
    writeFileSync(join(repo, 'src', 'x.js'), 'export const x = 1\n')
  }

  // The hook does refuse here, so its silence below is an answer and not a hook that never speaks.
  assert.equal(ask(box, feature, 'git add .').refused, true, 'on the feature branch `git add .` is refused')
  assert.equal(ask(box, onDefault, 'git commit -m "fix: a"').refused, true, 'on the default branch a commit is refused')

  for (const [where, repo, commands] of [['a feature branch', feature, [...ANYWHERE, ...ON_A_FEATURE_BRANCH]], ['the default branch', onDefault, ANYWHERE]]) {
    for (const command of commands) {
      const answer = ask(box, repo, command)
      assert.equal(answer.refused, false, `on ${where}, \`${command}\` was refused: ${answer.said}`)
      assert.equal(answer.silent, true, `on ${where}, \`${command}\` drew a warning: ${answer.said}`)
    }
  }
  assert.deepEqual(hookFailures(box), [], 'the hook judged every one of them: none was let through because the hook broke')
})

/** Last messages that name an issue the way a person can read it, or do not name one at all. */
const MESSAGES = [
  'Done: #12 · Upload endpoint — a person can upload several files at once.',
  'Fixed in #12 · Upload endpoint, and PR #14 · Upload endpoint: several files at once is open for review.',
  'I ran `gh issue view #12` and then `#12` came back closed.',
  'The command was:\n\n```sh\ngh issue close #12\n```\n\nNothing else changed.',
  '## Fixes\n\n- The upload no longer drops the second file.\n\nCloses #12',
  '## Fixes\n\n- The upload no longer drops the second file.\n\nFixes #12\nResolves #13',
  '| Issue | Title | Description | Status |\n|---|---|---|---|\n| #12 | Upload endpoint | a person uploads several files at once | In review |',
  'Task 16 · #8 · [Task] Mechanical rules are refused at the tool call: a person sees a banned command refused with the reason.',
  'All 199 tests pass and `git status --short` is empty.',
]

test('a last message that names an issue with its title, in code, or on a closing line ends the turn with nothing said', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')

  // The hook does send a turn back here, so its silence below is an answer.
  assert.equal(endTurn(box, repo, 'fixed #12').sentBack, true, 'a bare number is sent back')

  for (const message of MESSAGES) {
    const answer = endTurn(box, repo, message)
    assert.equal(answer.sentBack, false, `sent back for ${JSON.stringify(message)}: ${answer.said}`)
    assert.equal(answer.silent, true, `something was said about ${JSON.stringify(message)}: ${answer.said}`)
  }
  assert.deepEqual(hookFailures(box), [], 'the hook judged every one of them: none ended because the hook broke')
})
