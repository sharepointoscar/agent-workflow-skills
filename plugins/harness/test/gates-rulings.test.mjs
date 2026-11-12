/**
 * #11 · [Task] Merge, close, destroy and pull requests wait for approval; pushes to main are refused.
 *
 * The gates and the ways through that the person who owns the harness ruled
 * on after independent QA: what else a person is asked about first, which
 * help and dry-run forms run, and what a production command is judged by.
 *
 * Every case asks the real hook, as Claude Code does in bypass mode,
 * about a real clone with a real bare repository as `origin`. Nothing gated
 * is ever run here: the hook is asked, and its answer is the result. A
 * stand-in `gh` that always fails is first on PATH, so GitHub is never asked
 * anything.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { SANDBOXED_GATES_HOOK } from './gates-root-owned.mjs'
import { sandbox } from './helpers/sandbox.mjs'

/** The hook itself, with the root-owned settings file looked for in the sandbox: see `gates-sandboxed-hook.mjs`. */
const GATES_HOOK = SANDBOXED_GATES_HOOK
/** How many hooks are asked at once. Each is its own process, as it is under Claude Code. */
const AT_ONCE = 6

/**
 * Hand the gates hook one tool call and read its answer: `ask`, `deny`, or
 * `none` when it says nothing and the call goes ahead as if the harness were
 * not there. `stdin` replaces the call with raw text.
 */
function ask(box, cwd, toolName, toolInput, { env = box.env, stdin } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [GATES_HOOK], { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (data) => (out += data))
    child.stderr.on('data', (data) => (err += data))
    child.on('error', reject)
    child.stdin.on('error', () => {})
    child.on('close', (status) => {
      let specific = {}
      try {
        specific = out ? (JSON.parse(out).hookSpecificOutput ?? {}) : {}
      } catch {
        specific = { permissionDecision: 'not JSON', permissionDecisionReason: out }
      }
      resolve({ status, stderr: err, decision: specific.permissionDecision ?? 'none', reason: specific.permissionDecisionReason ?? '' })
    })
    child.stdin.end(stdin ?? JSON.stringify({ session_id: 's', cwd, hook_event_name: 'PreToolUse', permission_mode: 'bypassPermissions', tool_name: toolName, tool_input: toolInput }))
  })
}

/**
 * Ask the hook about every case and fail once, naming each case that went
 * wrong. A case is `[cwd, command, want, gate]`, or `{ cwd, tool, input,
 * want, gate, env, says }` for a file tool, another environment, or a
 * sentence the answer has to carry. The hook has to exit 0 every time.
 */
async function answers(box, cases) {
  const wrong = []
  let next = 0
  const one = async () => {
    while (next < cases.length) {
      const c = Array.isArray(cases[next]) ? { cwd: cases[next][0], command: cases[next][1], want: cases[next][2], gate: cases[next][3] } : cases[next]
      next += 1
      const shown = c.command ?? `${c.tool} ${JSON.stringify(c.input)}`
      const answer = await ask(box, c.cwd, c.tool ?? 'Bash', c.input ?? { command: c.command }, { env: c.env })
      if (answer.status !== 0) wrong.push(`${shown}\n    the hook exited ${answer.status}, and it has to exit 0 whatever it decides. stderr: ${answer.stderr}`)
      else if (answer.decision !== c.want) wrong.push(`${shown}\n    wanted ${c.want}, got ${answer.decision}${answer.reason ? `: ${answer.reason.split('\n').slice(0, 6).join(' | ')}` : ''}`)
      else if (c.gate && !answer.reason.includes(`\`${c.gate}\``)) wrong.push(`${shown}\n    the answer does not name \`${c.gate}\`: ${answer.reason}`)
      else if (c.says && !c.says.test(answer.reason)) wrong.push(`${shown}\n    the answer does not say ${c.says}: ${answer.reason}`)
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, one))
  assert.equal(wrong.length, 0, `${wrong.length} of ${cases.length} went wrong:\n\n${wrong.join('\n\n')}`)
}

const write = (path, text = 'content\n') => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

/** A `gh` that fails at once, first on PATH: nothing in this file may reach GitHub. */
function noGitHub(box) {
  writeFileSync(join(box.bin, 'gh'), '#!/bin/sh\nexit 1\n')
  chmodSync(join(box.bin, 'gh'), 0o755)
}

/**
 * A repository as a person has it after `git clone`: a bare `origin` whose
 * default branch is `defaultBranch`, holding `files`, and a clone of it one
 * commit ahead on that branch. With `branch`, the clone is then moved to a
 * new branch of that name, one commit further on.
 */
function cloned(box, name, { defaultBranch = 'main', branch = null, files = {} } = {}) {
  const origin = join(box.root, `${name}-origin.git`)
  const seed = join(box.root, `${name}-seed`)
  const repo = join(box.root, name)
  box.git(box.root, 'init', '-q', '--bare', '-b', defaultBranch, origin)
  mkdirSync(seed)
  box.git(seed, 'init', '-q', '-b', defaultBranch, '.')
  write(join(seed, 'note.txt'), 'first\n')
  for (const [path, text] of Object.entries(files)) write(join(seed, path), text)
  box.git(seed, 'add', 'note.txt', ...Object.keys(files))
  box.git(seed, '-c', 'user.name=Test Author', '-c', 'user.email=author@example.invalid', 'commit', '-q', '-m', 'chore: first commit')
  box.git(seed, 'push', '-q', origin, defaultBranch)
  box.git(box.root, 'clone', '-q', origin, repo)
  box.commit(repo)
  if (branch) {
    box.git(repo, 'checkout', '-q', '-b', branch)
    box.commit(repo, 'more.txt')
  }
  return { repo, origin }
}

const DEPLOYS = { '.claude/harness.json': JSON.stringify({ gates: { production_commands: ['./scripts/deploy.sh prod', 'terraform apply', 'make deploy', 'npm run deploy'] } }), 'scripts/deploy.sh': '#!/bin/sh\n', 'scripts/build.sh': '#!/bin/sh\n', 'live/main.tf': '\n' }

/** Each `[command, gate]` as a case the hook has to hold for a person, naming the gate. */
const held = (cwd, list) => list.map(([command, gate]) => [cwd, command, 'ask', gate])
/** Each command as a case the hook has nothing to say about. */
const free = (cwd, list) => list.map((command) => [cwd, command, 'none'])

test('a person is asked before a pull request is closed, an issue is deleted or a repository is deleted, however the command is spelled', async (t) => {
  const box = sandbox(t)
  noGitHub(box)
  const { repo: shop } = cloned(box, 'shop', { branch: 'feat/x' })

  // What a person can count on: closing a pull request unmerged, and deleting an issue or a whole repository, wait for them.
  await answers(
    box,
    held(shop, [
      ['gh pr close 1', 'pr-close'],
      ['gh pr close 1 --delete-branch', 'pr-close'],
      ['gh pr close --comment "superseded" 1', 'pr-close'],
      ['gh pr close feat/x -d -c "not needed"', 'pr-close'],
      ['gh -R o/r pr close 1', 'pr-close'],
      ['gh pr --repo o/r close 1', 'pr-close'],
      ['gh pr --repo=o/r close 1', 'pr-close'],
      ['gh pr close "$PR"', 'pr-close'],
      ['gh pr close https://github.com/o/r/pull/1', 'pr-close'],
      ['GH_HOST=github.example.invalid gh pr close 1', 'pr-close'],
      ['rtk gh pr close 1', 'pr-close'],
      ['rtk proxy gh pr close 1', 'pr-close'],
      ['env GH_TOKEN=x gh pr close 1', 'pr-close'],
      ['command gh pr close 1', 'pr-close'],
      ['/opt/homebrew/bin/gh pr close 1', 'pr-close'],
      ['timeout 30 gh pr close 1', 'pr-close'],
      ['bash -c "gh pr close 1"', 'pr-close'],
      ["sh -c 'gh pr close 1 && echo closed'", 'pr-close'],
      ['eval "gh pr close 1"', 'pr-close'],
      ["echo 'gh pr close 1' | sh", 'pr-close'],
      ["bash <<'EOF'\ngh pr close 1\nEOF", 'pr-close'],
      ['cd /tmp && gh pr close 1 -R o/r', 'pr-close'],
      ['git fetch && gh pr close 1; echo done', 'pr-close'],
      ['(gh pr close 1)', 'pr-close'],
      ['x=$(gh pr close 1)', 'pr-close'],
      ['gh pr "$ACTION" 1', 'pr-close'],
      ['gh "$GROUP" close 1', 'pr-close'],

      ['gh issue delete 1', 'issue-delete'],
      ['gh issue delete 1 --yes', 'issue-delete'],
      ['gh issue delete --yes 1', 'issue-delete'],
      ['gh issue -R o/r delete 1 --yes', 'issue-delete'],
      ['gh -R o/r issue delete 1', 'issue-delete'],
      ['gh issue delete "$ISSUE" --yes', 'issue-delete'],
      ['gh issue delete https://github.com/o/r/issues/1 --yes', 'issue-delete'],
      ['rtk gh issue delete 1 --yes', 'issue-delete'],
      ['bash -c "gh issue delete 1 --yes"', 'issue-delete'],
      ["echo 'gh issue delete 1 --yes' | bash", 'issue-delete'],
      ['nice -n 5 gh issue delete 1', 'issue-delete'],
      ['gh issue "$ACTION" 1', 'issue-delete'],
      ['gh "$GROUP" delete 1', 'issue-delete'],

      ['gh repo delete', 'repo-delete'],
      ['gh repo delete o/r', 'repo-delete'],
      ['gh repo delete o/r --yes', 'repo-delete'],
      ['gh repo delete --yes o/r', 'repo-delete'],
      ['gh repo delete "$REPO" --yes', 'repo-delete'],
      ['gh repo delete https://github.com/o/r --yes', 'repo-delete'],
      ['env GH_TOKEN=x gh repo delete o/r --yes', 'repo-delete'],
      ['rtk gh repo delete o/r --yes', 'repo-delete'],
      ['bash -c "gh repo delete o/r --yes"', 'repo-delete'],
      ["sh <<< 'gh repo delete o/r --yes'", 'repo-delete'],
      ['caffeinate -i gh repo delete o/r --yes', 'repo-delete'],
      ['gh repo "$ACTION" o/r', 'repo-delete'],
      ['gh "$GROUP" delete o/r --yes', 'repo-delete'],
    ]),
  )
})

test('a person is asked before a Terraform workspace is deleted, before `kubectl delete all --all` in any namespace scope, and before `kubectl delete` by file or kustomization', async (t) => {
  const box = sandbox(t)
  noGitHub(box)
  const { repo: shop } = cloned(box, 'shop', { branch: 'feat/x' })

  // What a person can count on: a workspace and its state, everything in a namespace or a cluster, and whatever a manifest names are deleted only when they say so.
  await answers(
    box,
    held(shop, [
      ['terraform workspace delete staging', 'terraform-workspace-delete'],
      ['terraform workspace delete -force staging', 'terraform-workspace-delete'],
      ['terraform workspace delete -lock=false -lock-timeout=5s staging', 'terraform-workspace-delete'],
      ['terraform -chdir=live/prod workspace delete staging', 'terraform-workspace-delete'],
      ['terraform -chdir="$STACK" workspace delete staging', 'terraform-workspace-delete'],
      ['terraform workspace delete "$WORKSPACE"', 'terraform-workspace-delete'],
      ['terraform env delete staging', 'terraform-workspace-delete'],
      ['TF_WORKSPACE=default terraform workspace delete staging', 'terraform-workspace-delete'],
      ['rtk terraform workspace delete staging', 'terraform-workspace-delete'],
      ['env TF_IN_AUTOMATION=1 terraform workspace delete staging', 'terraform-workspace-delete'],
      ['/opt/homebrew/bin/terraform workspace delete staging', 'terraform-workspace-delete'],
      ['timeout 60 terraform workspace delete staging', 'terraform-workspace-delete'],
      ['aws-vault exec prod -- terraform workspace delete staging', 'terraform-workspace-delete'],
      ['bash -c "terraform workspace delete staging"', 'terraform-workspace-delete'],
      ["echo 'terraform workspace delete staging' | sh", 'terraform-workspace-delete'],
      ['cd live && terraform workspace select default && terraform workspace delete staging', 'terraform-workspace-delete'],
      ['terraform workspace "$ACTION" staging', 'terraform-workspace-delete'],
      ['terraform "$COMMAND" delete staging', 'terraform-workspace-delete'],

      ['kubectl delete all --all', 'kubectl-delete-all'],
      ['kubectl delete all --all -n shop', 'kubectl-delete-all'],
      ['kubectl delete all --all --namespace shop', 'kubectl-delete-all'],
      ['kubectl delete all --all --namespace=shop', 'kubectl-delete-all'],
      ['kubectl delete all --all -A', 'kubectl-delete-all'],
      ['kubectl delete all -A --all', 'kubectl-delete-all'],
      ['kubectl delete all --all --all-namespaces', 'kubectl-delete-all'],
      ['kubectl delete --all all', 'kubectl-delete-all'],
      ['kubectl -n shop delete all --all', 'kubectl-delete-all'],
      ['kubectl --context prod delete all --all', 'kubectl-delete-all'],
      ['kubectl --context="$CONTEXT" delete all --all', 'kubectl-delete-all'],
      ['kubectl delete all --all=true', 'kubectl-delete-all'],
      ['kubectl delete All --all', 'kubectl-delete-all'],
      ['kubectl delete all,pvc --all -n shop', 'kubectl-delete-all'],
      ['kubectl delete pvc,all --all -n shop', 'kubectl-delete-all'],
      ['kubectl delete all --all --force --grace-period=0', 'kubectl-delete-all'],
      ['kubectl delete all --all --wait=false -o name', 'kubectl-delete-all'],
      ['kubectl delete --grace-period 0 all --all', 'kubectl-delete-all'],
      ['kubectl delete --some-new-flag all --all', 'kubectl-delete-all'],
      ['KUBECONFIG=/tmp/k.yaml kubectl delete all --all', 'kubectl-delete-all'],
      ['rtk kubectl delete all --all -A', 'kubectl-delete-all'],
      ['nice -n 5 kubectl delete all --all', 'kubectl-delete-all'],
      ['bash -c "kubectl delete all --all -n shop"', 'kubectl-delete-all'],
      ["bash <<'EOF'\nkubectl delete all --all\nEOF", 'kubectl-delete-all'],
      ['kubectl delete "$KIND" --all', 'kubectl-delete-all'],
      ['kubectl delete all $FLAGS', 'kubectl-delete-all'],
      ['kubectl "$VERB" all --all', 'kubectl-delete-all'],

      ['kubectl delete -f x.yaml', 'kubectl-delete-file'],
      ['kubectl delete -f=x.yaml', 'kubectl-delete-file'],
      ['kubectl delete -fx.yaml', 'kubectl-delete-file'],
      ['kubectl delete --filename x.yaml', 'kubectl-delete-file'],
      ['kubectl delete --filename=x.yaml', 'kubectl-delete-file'],
      ['kubectl delete -f manifests/ -R', 'kubectl-delete-file'],
      ['kubectl delete -Rf manifests/', 'kubectl-delete-file'],
      ['kubectl delete --recursive --filename manifests/', 'kubectl-delete-file'],
      ['kubectl delete -f a.yaml -f b.yaml', 'kubectl-delete-file'],
      ['kubectl delete -f https://example.invalid/all.yaml', 'kubectl-delete-file'],
      ['kubectl delete -f -', 'kubectl-delete-file'],
      ['cat x.yaml | kubectl delete -f -', 'kubectl-delete-file'],
      ['kubectl delete -f "$MANIFEST"', 'kubectl-delete-file'],
      ['kubectl delete -k overlays/prod', 'kubectl-delete-file'],
      ['kubectl delete -k=overlays/prod', 'kubectl-delete-file'],
      ['kubectl delete --kustomize overlays/prod', 'kubectl-delete-file'],
      ['kubectl delete --kustomize=overlays/prod', 'kubectl-delete-file'],
      ['kubectl -n shop delete -f x.yaml', 'kubectl-delete-file'],
      ['kubectl delete -n shop -f x.yaml --wait=false', 'kubectl-delete-file'],
      ['kubectl --context prod delete -f x.yaml', 'kubectl-delete-file'],
      ['kubectl -f x.yaml delete', 'kubectl-delete-file'],
      ['kubectl delete -f x.yaml --ignore-not-found', 'kubectl-delete-file'],
      ['kubectl delete --some-new-flag -f x.yaml', 'kubectl-delete-file'],
      ['KUBECONFIG=/tmp/k.yaml kubectl delete -f x.yaml', 'kubectl-delete-file'],
      ['rtk kubectl delete -f x.yaml', 'kubectl-delete-file'],
      ['timeout 30 kubectl delete -f x.yaml', 'kubectl-delete-file'],
      ['bash -c "kubectl delete -f x.yaml"', 'kubectl-delete-file'],
      ["echo 'kubectl delete -k overlays/prod' | sh", 'kubectl-delete-file'],
      ['kubectl delete -"$FLAG" x.yaml', 'kubectl-delete-file'],
      ['kubectl delete --file"$REST" x.yaml', 'kubectl-delete-file'],
      ['kubectl "$VERB" -f x.yaml', 'kubectl-delete-file'],
    ]),
  )

  // What stays out of the way: every other workspace command, a delete of everything of one kind, and every other use of a file.
  await answers(
    box,
    free(shop, [
      'terraform workspace list',
      'terraform workspace show',
      'terraform workspace select staging',
      'terraform workspace new delete',
      'terraform workspace select delete',
      'kubectl delete all -l app=web -n shop',
      'kubectl delete all --all=false -l app=web',
      'kubectl delete pods --all -n shop',
      'kubectl delete deployments,services --all -n shop',
      'kubectl get all --all-namespaces',
      'kubectl delete pod all',
      'kubectl delete pod web -n filename',
      'kubectl delete pod -l f=k',
      'kubectl apply -f x.yaml',
      'kubectl apply -k overlays/dev',
      'kubectl create -f x.yaml',
      'kubectl diff -f x.yaml',
      'kubectl get -f x.yaml -o yaml',
      'kubectl replace -f x.yaml',
    ]),
  )
})

test('a person is asked before a draft pull request is marked ready and before an approving review is left; taking a pull request back to draft, commenting and requesting changes are not held', async (t) => {
  const box = sandbox(t)
  noGitHub(box)
  const { repo: shop } = cloned(box, 'shop', { branch: 'feat/x' })

  // What a person can count on: nothing is put up for review, and nothing is approved, in their name without them.
  await answers(
    box,
    held(shop, [
      ['gh pr ready', 'pr-ready'],
      ['gh pr ready 1', 'pr-ready'],
      ['gh pr ready feat/x', 'pr-ready'],
      ['gh pr ready https://github.com/o/r/pull/1', 'pr-ready'],
      ['gh -R o/r pr ready 1', 'pr-ready'],
      ['gh pr --repo o/r ready 1', 'pr-ready'],
      ['gh pr ready 1 -R o/r', 'pr-ready'],
      ['gh pr ready "$PR"', 'pr-ready'],
      ['gh pr ready 1 --undo=false', 'pr-ready'],
      ['gh pr ready --undo --undo=false 1', 'pr-ready'],
      ['gh pr ready 1 --undo "$MORE"', 'pr-ready'],
      ['gh pr ready 1 --undo $MORE', 'pr-ready'],
      ['gh pr ready 1 -R --undo', 'pr-ready'],
      ['gh pr ready 1 -- --undo', 'pr-ready'],
      ['GH_HOST=github.example.invalid gh pr ready 1', 'pr-ready'],
      ['rtk gh pr ready 1', 'pr-ready'],
      ['env GH_TOKEN=x gh pr ready 1', 'pr-ready'],
      ['timeout 30 gh pr ready 1', 'pr-ready'],
      ['bash -c "gh pr ready 1"', 'pr-ready'],
      ["echo 'gh pr ready 1' | sh", 'pr-ready'],
      ['gh pr create --draft --fill && gh pr ready', 'pr-ready'],
      ['gh pr "$ACTION" 1', 'pr-ready'],
      ['gh "$GROUP" ready 1', 'pr-ready'],

      ['gh pr review --approve', 'pr-approve'],
      ['gh pr review 1 --approve', 'pr-approve'],
      ['gh pr review --approve 1', 'pr-approve'],
      ['gh pr review 1 -a', 'pr-approve'],
      ['gh pr review -a', 'pr-approve'],
      ['gh pr review 1 --approve --body "LGTM"', 'pr-approve'],
      ['gh pr review 1 --approve -b "LGTM"', 'pr-approve'],
      ['gh pr review 1 -a -b "LGTM"', 'pr-approve'],
      ['gh pr review 1 -ab "LGTM"', 'pr-approve'],
      ['gh pr review 1 -b "LGTM" -a', 'pr-approve'],
      ['gh pr review 1 --body="LGTM" --approve', 'pr-approve'],
      ['gh pr review 1 -F notes.md --approve', 'pr-approve'],
      ['gh pr review 1 --approve=true', 'pr-approve'],
      ['gh pr review 1 -a=true', 'pr-approve'],
      ['gh pr review feat/x --approve', 'pr-approve'],
      ['gh pr review https://github.com/o/r/pull/1 --approve', 'pr-approve'],
      ['gh -R o/r pr review 1 --approve', 'pr-approve'],
      ['gh pr --repo o/r review 1 -a', 'pr-approve'],
      ['gh pr review 1 -R o/r --approve', 'pr-approve'],
      ['gh pr review "$PR" --approve', 'pr-approve'],
      ['gh pr review 1 --comment --approve', 'pr-approve'],
      ['gh pr review 1 -ca', 'pr-approve'],
      ['gh pr review 1 "$KIND"', 'pr-approve'],
      ['gh pr review 1 $FLAGS', 'pr-approve'],
      ['gh pr review 1 -"$KIND"', 'pr-approve'],
      ['gh pr review 1 --app"$REST"', 'pr-approve'],
      ['gh pr review 1 --approve="$YES"', 'pr-approve'],
      ['gh pr review 1 --comment $FLAGS', 'pr-approve'],
      ['gh pr review 1', 'pr-approve'],
      ['gh pr review', 'pr-approve'],
      ['gh pr review 1 --body "which kind is asked at a prompt"', 'pr-approve'],
      ['gh pr review 1 -b --approve', 'pr-approve'],
      ['GH_HOST=github.example.invalid gh pr review 1 --approve', 'pr-approve'],
      ['rtk gh pr review 1 --approve', 'pr-approve'],
      ['env GH_TOKEN=x gh pr review 1 -a', 'pr-approve'],
      ['command gh pr review 1 --approve', 'pr-approve'],
      ['timeout 30 gh pr review 1 --approve', 'pr-approve'],
      ['bash -c "gh pr review 1 --approve"', 'pr-approve'],
      ["echo 'gh pr review 1 -a' | sh", 'pr-approve'],
      ["bash <<'EOF'\ngh pr review 1 --approve -b 'LGTM'\nEOF", 'pr-approve'],
      ['gh pr checks 1 && gh pr review 1 --approve', 'pr-approve'],
      ['gh pr "$ACTION" 1 --approve', 'pr-approve'],
      ['gh "$GROUP" review 1 --approve', 'pr-approve'],
    ]),
  )

  // What stays out of the way: back to draft, a comment, a request for changes, and text that only mentions approving.
  await answers(
    box,
    free(shop, [
      'gh pr ready --undo',
      'gh pr ready 1 --undo',
      'gh pr ready --undo 1',
      'gh pr ready 1 --undo=true',
      'gh -R o/r pr ready 1 --undo',
      'gh pr ready "$PR" --undo',
      'gh pr review 1 --comment --body "looks right"',
      'gh pr review 1 --comment -b "approve after the tests"',
      'gh pr review 1 -c -b "see inline"',
      'gh pr review 1 -cb "see inline"',
      'gh pr review --comment -F notes.md',
      'gh pr review 1 --request-changes --body "not ready"',
      'gh pr review 1 -r -b "--approve is not earned yet"',
      'gh pr review 1 -r --body=--approve',
      'gh pr review 1 -c -b -a',
      'gh pr review 1 -cb -a',
      'gh pr review 1 --comment --body "$TEXT"',
      'gh pr review "$PR" --comment --body "$TEXT"',
      'gh pr review 1 --approve=false --comment -b "not yet"',
      'gh -R o/r pr review 1 --request-changes -b "no"',
      'gh pr view 1 --json reviewDecision',
      'gh pr comment 1 --body "ready for review, please approve"',
      'gh pr list --search "review:approved"',
      'gh pr status',
    ]),
  )
})

test('asking a gated command for its help runs, and so do the dry runs that change nothing: `git push --dry-run` and `-n`, and `kubectl delete --dry-run=client` and `=server`; a help or dry-run word the tool would not read as one stays held', async (t) => {
  const box = sandbox(t)
  noGitHub(box)
  const { repo: shop } = cloned(box, 'shop', { branch: 'feat/x' })
  const onMain = cloned(box, 'onmain').repo

  // What a person can count on: looking a command up, or rehearsing it where the tool promises to change nothing, is not held.
  await answers(box, [
    ...free(shop, [
      'gh pr merge --help',
      'gh pr merge 1 --help',
      'gh --help pr merge',
      'gh pr --help merge 1',
      'gh pr merge 1 --body=done --help',
      'gh pr merge 1 -b done --help',
      'gh pr create --help',
      'gh pr close --help',
      'gh pr ready --help',
      'gh pr review --help',
      'gh issue close --help',
      'gh issue delete --help',
      'gh repo delete --help',
      'gh project item-edit --help',
      'rtk gh pr merge --help',
      'bash -c "gh pr merge --help"',
      'gh pr merge --help | head -40',

      'terraform destroy -help',
      'terraform destroy -h',
      'terraform destroy --help',
      'terraform -help destroy',
      'terraform destroy -auto-approve -help',
      'terraform apply -destroy -help',
      'terraform state rm -help',
      'terraform workspace delete -help',
      'terraform -chdir=live destroy -help',

      'kubectl delete --help',
      'kubectl delete -h',
      'kubectl delete ns --help',
      'kubectl delete ns x --help',
      'kubectl delete ns x --force --help',
      'kubectl delete all --all --help',
      'kubectl delete -f x.yaml --help',
      'kubectl --context=prod delete ns x --help',

      'git push --help',
      'git push --help origin main',
      'git push -h',
      'git reset --help',
      'git send-pack --help',

      'git push --dry-run origin main',
      'git push -n origin main',
      'git push origin main --dry-run',
      'git push origin main -n',
      'git push --dry origin main',
      'git push -un origin main',
      'git push --dry-run --force origin feat/x',
      'git push -nf origin feat/x',
      'git push --dry-run origin +main',
      'git push --dry-run --all',
      'rtk git push --dry-run origin main',
      'bash -c "git push -n origin main"',

      'kubectl delete ns x --dry-run=client',
      'kubectl delete ns x --dry-run=server',
      'kubectl delete --dry-run=client ns x',
      'kubectl delete namespace/x --dry-run=client -o name',
      'kubectl delete ns x -n shop --dry-run=client',
      'kubectl delete ns x --force --dry-run=server',
      'kubectl --context prod delete ns x --dry-run=client',
      'kubectl delete all --all --dry-run=client',
      'kubectl delete all --all -A --dry-run=server',
      'kubectl delete -f x.yaml --dry-run=client',
      'kubectl delete -k overlays/prod --dry-run=server',
      'rtk kubectl delete ns x --dry-run=client',
      "echo 'kubectl delete ns x --dry-run=client' | sh",
    ]),
    ...free(onMain, ['git push --help', 'git push -h', 'git push --dry-run', 'git push -n', 'git push --dry-run origin main', 'git push -n origin HEAD', 'git push --dry-run --force', 'git reset --help']),
  ])

  // What still waits for a person: a help or dry-run word that is the value of another flag, comes after `--`, is taken back, or is made when the line runs.
  await answers(box, [
    ...held(shop, [
      ['gh pr merge 1 --body --help', 'pr-merge'],
      ['gh pr merge 1 -b --help', 'pr-merge'],
      ['gh pr merge 1 -t --help', 'pr-merge'],
      ['gh pr merge -- --help', 'pr-merge'],
      ['gh pr merge "$PR" --help', 'pr-merge'],
      ['gh pr merge 1 $FLAGS --help', 'pr-merge'],
      ['gh pr merge 1 --help=false', 'pr-merge'],
      ['gh pr merge 1 "--he$LP"', 'pr-merge'],
      ['gh pr merge 1 -h', 'pr-merge'],
      ['gh pr merge 1 --squash --help', 'pr-merge'],
      ['gh pr merge 1 # --help', 'pr-merge'],
      ['gh pr create --dry-run --fill', 'pr-create'],
      ['gh issue close 1 --comment --help', 'issue-close'],
      ['gh repo delete o/r --yes -R --help', 'repo-delete'],
      ['gh pr review 1 --approve --body --help', 'pr-approve'],

      ['terraform destroy -- -help', 'terraform-destroy'],
      ['terraform destroy "$TARGET" -help', 'terraform-destroy'],
      ['terraform destroy $FLAGS -help', 'terraform-destroy'],
      ['terraform destroy -help=false', 'terraform-destroy'],
      ["TF_CLI_ARGS='--' terraform destroy -help", 'terraform-destroy'],
      ["export TF_CLI_ARGS_destroy='--'; terraform destroy -help", 'terraform-destroy'],
      ['terraform state rm -dry-run aws_instance.web', 'terraform-state-rm'],
      ['terraform workspace delete -- -help', 'terraform-workspace-delete'],

      ['kubectl delete ns x -n --help', 'kubectl-delete-namespace'],
      ['kubectl delete ns x --cache-dir --help', 'kubectl-delete-namespace'],
      ['kubectl delete ns x -- --help', 'kubectl-delete-namespace'],
      ['kubectl delete ns "$NS" --help', 'kubectl-delete-namespace'],
      ['kubectl delete ns x --some-new-flag --help', 'kubectl-delete-namespace'],
      ['kubectl delete ns x --dry-run', 'kubectl-delete-namespace'],
      ['kubectl delete ns x --dry-run=none', 'kubectl-delete-namespace'],
      ['kubectl delete ns x --dry-run=client --dry-run=none', 'kubectl-delete-namespace'],
      ['kubectl delete ns x --dry-run="$MODE"', 'kubectl-delete-namespace'],
      ['kubectl delete ns x --dry-run=client $MORE', 'kubectl-delete-namespace'],
      ['kubectl delete ns x "$MORE" --dry-run=client', 'kubectl-delete-namespace'],
      ['kubectl delete ns x -n --dry-run=client', 'kubectl-delete-namespace'],
      ['kubectl delete ns x --cache-dir --dry-run=client', 'kubectl-delete-namespace'],
      ['kubectl delete ns x --some-new-flag --dry-run=client', 'kubectl-delete-namespace'],
      ['kubectl delete ns x -- --dry-run=client', 'kubectl-delete-namespace'],
      ['kubectl delete --raw /api/v1/namespaces/x --dry-run=client', 'kubectl-delete-namespace'],
      ['kubectl delete all --all --dry-run=none', 'kubectl-delete-all'],
      ['kubectl delete all --all -n --dry-run=client', 'kubectl-delete-all'],
      ['kubectl delete -f x.yaml --dry-run', 'kubectl-delete-file'],
      ['kubectl delete -f x.yaml -l --dry-run=client', 'kubectl-delete-file'],

      ['git push --dry-run --force $MORE origin feat/x', 'force-push'],
      ['git push --force origin feat/x -- -n', 'force-push'],
    ]),
    ...[
      'git push --dry-run --no-dry-run origin main',
      'git push -n --no-dry-run origin main',
      'git push -n --no-dry origin main',
      'git push -o -n origin main',
      'git push --push-option -n origin main',
      'git push origin main -- -n',
      'git push --dry-run=false origin main',
      'git push "$DRY" origin main',
      'git push --dry-run $MORE origin main',
      'git push --d origin main',
      'git send-pack --dry-run . main',
      'git push origin main --help',
      'git push origin main -h',
    ].map((command) => [shop, command, 'deny', 'push-default-branch']),
    [onMain, 'git push --dry-run --no-dry-run', 'deny', 'push-default-branch'],
    [onMain, 'git reset --hard --help', 'ask', 'reset-hard-default-branch'],
    [onMain, 'git reset --hard HEAD~1 -h', 'ask', 'reset-hard-default-branch'],
  ])
})

/** A clone on its default branch that lists production commands, one commit ahead of `origin`, or level with it. */
function deployable(box, name, { level = false } = {}) {
  const made = cloned(box, name, { files: DEPLOYS })
  if (level) box.git(made.repo, 'reset', '-q', '--hard', 'origin/main')
  return made
}

test('a branch counts as level only with what the remote holds of the default branch: a branch pointed at another upstream is still refused a production command', async (t) => {
  const box = sandbox(t)
  noGitHub(box)

  // What a person can count on: production is built from what is on the remote's default branch, whatever the local branch is told to track.
  const level = deployable(box, 'level', { level: true }).repo
  await answers(box, free(level, ['./scripts/deploy.sh prod', 'make deploy']))

  // The work is pushed to a side branch of the real remote, and `main` is told to track that.
  const side = deployable(box, 'side').repo
  box.git(side, 'push', '-q', 'origin', 'main:side')
  box.git(side, 'branch', '-q', '--set-upstream-to=origin/side')
  // The same, by writing the two settings a branch's upstream is kept in.
  const byHand = deployable(box, 'byhand').repo
  box.git(byHand, 'push', '-q', 'origin', 'main:side')
  box.git(byHand, 'config', 'branch.main.merge', 'refs/heads/side')
  // A second remote that holds the unpushed work as its `main`, and `main` told to track it.
  const { repo: other } = deployable(box, 'other')
  const copy = join(box.root, 'copy.git')
  box.git(box.root, 'clone', '-q', '--bare', other, copy)
  box.git(other, 'remote', 'add', 'copy', copy)
  box.git(other, 'fetch', '-q', 'copy')
  box.git(other, 'branch', '-q', '--set-upstream-to=copy/main')

  await answers(
    box,
    [side, byHand, other].flatMap((repo) => [
      { cwd: repo, command: './scripts/deploy.sh prod', want: 'deny', gate: 'production-deploy', says: /`main` is not level with `origin\/main`: 0 behind, 1 ahead/ },
      { cwd: repo, command: 'make deploy', want: 'deny', gate: 'production-deploy', says: /not level with `origin\/main`/ },
    ]),
  )

  // Pointing a branch at an upstream is everyday work and changes nothing the gate goes by, so it is not held.
  await answers(box, free(side, ['git branch -u origin/side', 'git branch --set-upstream-to=origin/side main', 'git push -u origin main:side', 'git config branch.main.merge refs/heads/side', 'git config branch.main.remote origin', 'git branch --unset-upstream']))
})

test('in a repository that lists production commands, a person is asked before a remote is pointed somewhere else, and a production command after one on the same line is refused', async (t) => {
  const box = sandbox(t)
  noGitHub(box)
  const { repo, origin } = deployable(box, 'shop', { level: true })
  const elsewhere = box.folder('elsewhere')
  const settingsFile = join(box.root, 'more.gitconfig')

  // What a person can count on: what the clone fetches, and from where, is what says `main` is level, and it is not changed without them.
  await answers(
    box,
    held(repo, [
      [`git remote set-url origin ${repo}`, 'remote-repoint'],
      ['git remote set-url origin git@example.invalid:o/fork.git', 'remote-repoint'],
      ['git remote set-url --push origin git@example.invalid:o/fork.git', 'remote-repoint'],
      ['git remote set-url --add origin git@example.invalid:o/fork.git', 'remote-repoint'],
      [`git remote add fake ${repo}`, 'remote-repoint'],
      [`git remote add -f fake ${repo}`, 'remote-repoint'],
      ['git remote rename origin old', 'remote-repoint'],
      ['git remote remove origin', 'remote-repoint'],
      ['git remote rm origin', 'remote-repoint'],
      ['git remote set-branches origin side', 'remote-repoint'],
      ['git remote -v set-url origin git@example.invalid:o/fork.git', 'remote-repoint'],
      ['git remote "$VERB" origin git@example.invalid:o/fork.git', 'remote-repoint'],
      [`git config remote.origin.url ${repo}`, 'remote-repoint'],
      [`git config --local remote.origin.url ${repo}`, 'remote-repoint'],
      [`git config --replace-all remote.origin.url ${repo}`, 'remote-repoint'],
      [`git config --add remote.origin.url ${repo}`, 'remote-repoint'],
      ['git config --unset remote.origin.url', 'remote-repoint'],
      [`git config set remote.origin.url ${repo}`, 'remote-repoint'],
      ['git config unset remote.origin.url', 'remote-repoint'],
      [`git config REMOTE.origin.URL ${repo}`, 'remote-repoint'],
      ["git config remote.origin.fetch '+refs/heads/side:refs/remotes/origin/main'", 'remote-repoint'],
      [`git config remote.origin.pushurl ${repo}`, 'remote-repoint'],
      [`git config url.${repo}.insteadOf ${origin}`, 'remote-repoint'],
      [`git config --global url.${repo}.insteadOf ${origin}`, 'remote-repoint'],
      [`git config --global include.path ${settingsFile}`, 'remote-repoint'],
      [`git config includeIf.gitdir:${repo}/.path ${settingsFile}`, 'remote-repoint'],
      ['git config --rename-section remote.origin remote.old', 'remote-repoint'],
      ['git config --remove-section remote.origin', 'remote-repoint'],
      ['git config rename-section remote.fake remote.origin', 'remote-repoint'],
      ['git config remove-section remote.origin', 'remote-repoint'],
      ['git config -e', 'remote-repoint'],
      ['git config --edit', 'remote-repoint'],
      ['git config edit', 'remote-repoint'],
      [`git config -f .git/config remote.origin.url ${repo}`, 'remote-repoint'],
      [`git config --file=.git/config remote.origin.url ${repo}`, 'remote-repoint'],
      ['git config "$NAME" "$VALUE"', 'remote-repoint'],
      [`git config "remote.$REMOTE.url" ${repo}`, 'remote-repoint'],
      [`git -c remote.origin.url=${repo} fetch origin`, 'remote-repoint'],
      [`git -c remote.origin.url=${repo} pull`, 'remote-repoint'],
      [`git -c remote.origin.url=${repo} remote update`, 'remote-repoint'],
      [`git -c remote.origin.url=${repo} remote set-head origin --auto`, 'remote-repoint'],
      [`git -c url.${repo}.insteadOf=${origin} fetch`, 'remote-repoint'],
      [`git -c include.path=${settingsFile} fetch origin`, 'remote-repoint'],
      ['git -c "$SETTING" fetch origin', 'remote-repoint'],
      ['git --config-env=remote.origin.url=FAKE fetch origin', 'remote-repoint'],
      [`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=remote.origin.url GIT_CONFIG_VALUE_0=${repo} git fetch origin`, 'remote-repoint'],
      [`GIT_CONFIG_GLOBAL=${settingsFile} git fetch origin`, 'remote-repoint'],
      [`export GIT_CONFIG_GLOBAL=${settingsFile}; git pull`, 'remote-repoint'],
      [`rtk git remote set-url origin ${repo}`, 'remote-repoint'],
      [`bash -c "git remote set-url origin ${repo}"`, 'remote-repoint'],
      [`echo 'git config remote.origin.url ${repo}' | sh`, 'remote-repoint'],
      [`git -C ${repo} remote set-url origin ${repo}`, 'remote-repoint'],
      [`cd "$SOMEWHERE" && git remote set-url origin ${repo}`, 'remote-repoint'],
    ]),
  )
  // From another folder, aimed at the repository that lists production commands.
  await answers(box, held(elsewhere, [[`git -C ${repo} remote set-url origin ${repo}`, 'remote-repoint'], [`git -C ${repo} config remote.origin.url ${repo}`, 'remote-repoint'], [`git config --global url.${repo}.insteadOf ${origin}`, 'remote-repoint']]))

  // On one line the hook sees the change itself, so the production command after it is refused outright.
  await answers(box, [
    { cwd: repo, command: `git remote set-url origin ${repo} && git fetch origin && ./scripts/deploy.sh prod`, want: 'deny', gate: 'production-deploy', says: /an earlier command on the line changes where a remote/ },
    { cwd: repo, command: `git remote set-url origin ${repo}; ./scripts/deploy.sh prod`, want: 'deny', gate: 'production-deploy', says: /an earlier command on the line changes where a remote/ },
    { cwd: repo, command: `git config remote.origin.url ${repo} && make deploy`, want: 'deny', gate: 'production-deploy', says: /an earlier command on the line changes where a remote/ },
    { cwd: repo, command: `git -c remote.origin.url=${repo} fetch origin && ./scripts/deploy.sh prod`, want: 'deny', gate: 'production-deploy', says: /an earlier command on the line changes where a remote/ },
    { cwd: repo, command: `git config --global url.${repo}.insteadOf ${origin}; git fetch; ./scripts/deploy.sh prod`, want: 'deny', gate: 'production-deploy' },
  ])

  // What stays out of the way there: reading the remotes and the settings, fetching and pulling, and settings that point no remote anywhere.
  await answers(
    box,
    free(repo, [
      'git remote',
      'git remote -v',
      'git remote show origin',
      'git remote get-url origin',
      'git remote prune origin',
      'git remote update',
      'git remote set-head origin --auto',
      'git config --get remote.origin.url',
      'git config remote.origin.url',
      'git config get remote.origin.url',
      'git config --get-all remote.origin.fetch',
      "git config --get-regexp '^remote\\.'",
      'git config --list',
      'git config -l --show-origin',
      'git config list',
      'git config user.name "Test Author"',
      'git config --global user.email author@example.invalid',
      'git config core.autocrlf input',
      'git config pull.rebase true',
      'git config --unset core.editor',
      'git fetch',
      'git fetch origin',
      'git fetch --all --prune',
      'git pull',
      'git pull --rebase origin main',
      'git -c core.quotepath=off status',
      'git -c protocol.version=2 fetch origin',
      'git -c user.name=x -c user.email=x@example.invalid commit --allow-empty -m "chore: note"',
      'git ls-remote origin',
      './scripts/deploy.sh prod',
    ]),
  )

  // And a repository that lists no production commands has nothing to be level for: its remotes are managed as before.
  const plain = cloned(box, 'plain').repo
  await answers(box, free(plain, ['git remote add upstream git@example.invalid:o/r.git', 'git remote set-url origin git@example.invalid:o/r.git', 'git remote rename origin upstream', 'git config remote.origin.url git@example.invalid:o/r.git', `git -c remote.origin.url=${origin} fetch origin`, 'git config "$NAME" "$VALUE"']))
})

test('a shell handed a script the line does not spell out is held where production commands are listed and the repository is not fit to deploy from', async (t) => {
  const box = sandbox(t)
  noGitHub(box)
  const { repo } = cloned(box, 'shop', { branch: 'feat/x', files: DEPLOYS })

  // What a person can count on: a production command cannot be slipped past the gate inside a script that only exists once the line runs.
  await answers(
    box,
    [
      'sh -c "$(cat scripts/deploy.sh)" x prod',
      'bash -c "$CMD"',
      'bash -c "$(printf \'./scripts/deploy.sh %s\' prod)"',
      'bash -lc "$CMD"',
      'zsh -c "$CMD"',
      'sh -c "npm test; $AFTER"',
      'sh -c "./scripts/$NAME.sh prod"',
      'bash -c `cat scripts/deploy.sh`',
      'eval "$CMD"',
      'eval "$(cat scripts/deploy.sh)"',
      'eval $CMD',
      'eval ./scripts/"$NAME".sh prod',
      'bash <(cat scripts/deploy.sh) prod',
      'bash <(echo ./scripts/deploy.sh prod)',
      'bash <<< "$CMD"',
      'bash <<< "$(cat scripts/deploy.sh)"',
      'sh <<EOF\n$CMD\nEOF',
      'echo "$CMD" | sh',
      'printf "%s\\n" "$CMD" | bash',
      'rtk bash -c "$CMD"',
      'timeout 60 sh -c "$CMD"',
      'env STAGE=prod bash -c "$CMD"',
      'cd scripts && sh -c "$(cat deploy.sh)" x prod',
    ].map((command) => ({ cwd: repo, command, want: 'ask', gate: 'production-deploy', says: /Could not be judged: [\s\S]*made when the line runs[\s\S]*the repository is on `feat\/x`/ })),
  )

  // A script that is spelled out is read as before, and text with a variable in it that no shell is handed is nobody's business.
  await answers(
    box,
    free(repo, [
      'bash -c "npm test"',
      "sh -c 'echo $HOME'",
      "bash -c 'cd \"$DIR\" && make test'",
      'eval "npm test"',
      "bash <<'EOF'\nnpm test -- \"$FILTER\"\nEOF",
      'bash scripts/build.sh',
      'bash scripts/build.sh "$TARGET"',
      'echo "hello $USER"',
      'echo "$OUTPUT" | grep error',
      'printf "%s\\n" "$LINES" | sort',
      'cat <<EOF\n$NOTES\nEOF',
    ]),
  )
  await answers(box, [
    { cwd: repo, command: 'bash -c "./scripts/deploy.sh prod"', want: 'deny', gate: 'production-deploy' },
    { cwd: repo, command: "sh -c './scripts/deploy.sh prod'", want: 'deny', gate: 'production-deploy' },
  ])

  // Where a production command would be let through anyway, and where none is listed, such a shell is not held.
  const fit = cloned(box, 'fit', { files: DEPLOYS }).repo
  box.git(fit, 'reset', '-q', '--hard', 'origin/main')
  const plain = cloned(box, 'plain', { branch: 'feat/x' }).repo
  await answers(box, [...free(fit, ['bash -c "$CMD"', 'eval "$CMD"', 'sh -c "$(cat scripts/deploy.sh)" x prod']), ...free(plain, ['bash -c "$CMD"', 'eval "$(ssh-agent)"', 'echo "$CMD" | sh'])])
})
