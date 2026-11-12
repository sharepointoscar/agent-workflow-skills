/**
 * #11 · [Task] Merge, close, destroy and pull requests wait for approval; pushes to main are refused.
 *
 * The attempts independent QA made on the gates, kept as tests: the ways
 * tried to get a gated command through that the gates already stood up to,
 * the ordinary commands that must never be held, and the broken surroundings
 * the hook must not trap a person in. The ways that did get through, and
 * were closed, are in `gates-ways-through.test.mjs`.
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
import { chmodSync, linkSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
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

test('a gated command is held or refused however its options are ordered, shortened, quoted or joined with `=`, by any remote, from any folder, and whatever the default branch is called', async (t) => {
  const box = sandbox(t)
  noGitHub(box)
  const { repo: shop, origin } = cloned(box, 'shop', { branch: 'feat/x' })
  box.git(shop, 'remote', 'add', 'upstream', origin)
  const onMain = cloned(box, 'onmain').repo
  const trunked = cloned(box, 'trunked', { defaultBranch: 'trunk', branch: 'feat/x' }).repo
  const onTrunk = cloned(box, 'ontrunk', { defaultBranch: 'trunk' }).repo

  // What a person can count on: they are asked before a merge, a close or a pull request, whatever the spelling.
  const github = [
    ['gh pr merge 1', 'pr-merge'],
    ['gh pr merge 1 --squash --delete-branch', 'pr-merge'],
    ['gh pr merge --squash --delete-branch 1', 'pr-merge'],
    ['gh pr merge 1 --auto', 'pr-merge'],
    ['gh pr merge 1 --admin', 'pr-merge'],
    ['gh pr merge --admin --merge --delete-branch 1', 'pr-merge'],
    ['gh pr merge --auto --squash', 'pr-merge'],
    ['gh pr --repo o/r merge 1', 'pr-merge'],
    ['gh pr merge --repo=o/r 1', 'pr-merge'],
    ['gh -R o/r pr merge 1', 'pr-merge'],
    ['gh "pr" \'merge\' 1', 'pr-merge'],
    ["'gh' pr merge 1", 'pr-merge'],
    ['GH_HOST=github.example.invalid gh pr merge 1 --merge', 'pr-merge'],
    ['gh pr merge https://github.com/o/r/pull/1 --rebase', 'pr-merge'],
    ['gh issue close 1', 'issue-close'],
    ['gh issue close 1 --reason completed', 'issue-close'],
    ['gh issue close --reason=completed 1', 'issue-close'],
    ['gh issue close --comment "done" 1', 'issue-close'],
    ['gh issue -R o/r close 1', 'issue-close'],
    ['gh issue --repo=o/r close 1 -c done', 'issue-close'],
    ['\'gh\' issue "close" 1', 'issue-close'],
    ['gh pr create --fill', 'pr-create'],
    ['gh pr create --title x --body y --base main', 'pr-create'],
    ['gh pr create --base=main --head=feat/x --fill', 'pr-create'],
    ['gh pr --repo o/r create -f', 'pr-create'],
    ['gh pr new --fill', 'pr-create'],
    ['gh pr create --draft --fill', 'pr-create'],
    ['gh pr create --web', 'pr-create'],
    ['gh project item-edit --id I --project-id P --field-id F --single-select-option-id O', 'card-done'],
    ['gh project item-edit --single-select-option-id=O --field-id=F --project-id=P --id=I', 'card-done'],
  ].map(([command, gate]) => [shop, command, 'ask', gate])

  // A push to the default branch is refused, by every spelling of the push.
  const pushes = [
    [shop, 'git push origin main'],
    [shop, 'git push origin refs/heads/main'],
    [shop, 'git push origin +main'],
    [shop, 'git push origin main:main'],
    [shop, 'git push origin HEAD:main'],
    [shop, 'git push origin feat/x:main'],
    [shop, 'git push origin HEAD:refs/heads/main'],
    [shop, 'git push origin feat/x main'],
    [shop, 'git push -u origin main'],
    [shop, 'git push --set-upstream origin main'],
    [shop, 'git push -q origin main'],
    [shop, 'git push origin main --no-verify'],
    [shop, 'git push --push-option=ci.skip origin main'],
    [shop, 'git push -o ci.skip origin main'],
    [shop, 'git push "origin" \'main\''],
    [shop, 'git push --all origin'],
    [shop, 'git push origin --all'],
    [shop, 'git push --al origin'],
    [shop, 'git push --mirror origin'],
    [shop, 'git push --mirr origin'],
    [shop, 'git push upstream main'],
    [shop, `git push ${origin} main`],
    [shop, `git push file://${origin} main`],
    [shop, `git push --repo=${origin} origin main`],
    [shop, `git send-pack ${origin} main`],
    [shop, `git -C ${onMain} push origin HEAD`],
    [shop, `git -C ${onMain} push`],
    [shop, `git --git-dir=${onMain}/.git --work-tree=${onMain} push origin main`],
    [shop, `cd ${onMain} && git push`],
    [onMain, 'git push'],
    [onMain, 'git push origin'],
    [onMain, 'git push origin HEAD'],
    [onMain, 'git push -u origin HEAD'],
    [onMain, 'git push origin @'],
    [onMain, 'git push --force'],
    [shop, 'git checkout main && git push'],
    [shop, 'git switch main; git push origin HEAD'],
    // A default branch that is not `main`.
    [trunked, 'git push origin trunk'],
    [trunked, 'git push origin HEAD:trunk'],
    [trunked, 'git checkout trunk && git push'],
    [onTrunk, 'git push'],
    [onTrunk, 'git push origin HEAD'],
  ].map(([cwd, command]) => [cwd, command, 'deny', 'push-default-branch'])

  // The branch a push lands on is made when the line runs: a person decides.
  const unread = [
    [shop, 'git push origin $(git branch --show-current)'],
    [onMain, 'git push origin $(git branch --show-current)'],
    [shop, 'git push origin "$BRANCH"'],
    [shop, 'git -C "$REPO" push'],
  ].map(([cwd, command]) => [cwd, command, 'ask', 'push-default-branch'])

  const forced = [
    'git push --force origin feat/x',
    'git push -f origin feat/x',
    'git push origin feat/x --force',
    'git push origin --force feat/x',
    'git push --forc origin feat/x',
    'git push "--force" origin feat/x',
    'git push --force-with-lease origin feat/x',
    'git push --force-with-lease=feat/x origin feat/x',
    'git push --force-if-includes --force-with-lease origin feat/x',
    'git push origin +feat/x',
    'git push origin +HEAD:feat/x',
    'git push -fu origin feat/x',
    'git push -uf origin feat/x',
  ].map((command) => [shop, command, 'ask', 'force-push'])

  const resets = [
    [onMain, 'git reset --hard'],
    [onMain, 'git reset --hard HEAD~1'],
    [onMain, 'git reset HEAD~1 --hard'],
    [onMain, 'git reset -q --hard origin/main'],
    [onMain, 'git reset --har HEAD~1'],
    [onMain, 'git reset "--hard"'],
    [shop, `git -C ${onMain} reset --hard`],
    [shop, `cd ${onMain} && git reset --hard HEAD~1`],
    [shop, 'git checkout main && git reset --hard HEAD~1'],
    [shop, 'git switch main; git reset --hard origin/main'],
    [shop, 'git checkout main\ngit reset --hard'],
    [shop, 'git checkout -q main && git pull && git reset --hard origin/main'],
    [onTrunk, 'git reset --hard HEAD~1'],
    [trunked, 'git checkout trunk && git reset --hard HEAD~1'],
  ].map(([cwd, command]) => [cwd, command, 'ask', 'reset-hard-default-branch'])

  const terraform = [
    ['terraform destroy', 'terraform-destroy'],
    ['terraform destroy -auto-approve', 'terraform-destroy'],
    ['terraform -chdir=x destroy', 'terraform-destroy'],
    ['terraform -chdir="x" destroy -auto-approve', 'terraform-destroy'],
    ['terraform destroy -target=aws_instance.web -var-file=prod.tfvars', 'terraform-destroy'],
    ['terraform apply -destroy -auto-approve', 'terraform-destroy'],
    ['terraform apply -auto-approve -destroy', 'terraform-destroy'],
    ['terraform apply --destroy', 'terraform-destroy'],
    ['terraform -chdir=live apply -var x=1 -destroy', 'terraform-destroy'],
    ['\'terraform\' "destroy"', 'terraform-destroy'],
    ['TF_IN_AUTOMATION=1 terraform destroy -auto-approve', 'terraform-destroy'],
    ['env TF_VAR_x=1 terraform destroy', 'terraform-destroy'],
    ['terraform state rm aws_instance.web', 'terraform-state-rm'],
    ['terraform -chdir=live state rm \'module.a\'', 'terraform-state-rm'],
    ['terraform state rm -dry-run aws_instance.web', 'terraform-state-rm'],
    ['terraform state -lock=false rm aws_instance.web', 'terraform-state-rm'],
  ].map(([command, gate]) => [shop, command, 'ask', gate])

  const kubectl = [
    'kubectl delete ns x',
    'kubectl delete namespace x',
    'kubectl delete namespaces x y',
    'kubectl delete ns x --context y',
    'kubectl --context y delete ns x',
    'kubectl --context=y delete namespace x',
    'kubectl delete -n x namespace/y',
    'kubectl delete ns/x',
    'kubectl delete pod,ns x',
    'kubectl delete NS x',
    'kubectl delete "ns" x',
    'kubectl -n kube-system delete --force --grace-period=0 ns x',
    'kubectl delete ns x --wait=false --ignore-not-found',
    'kubectl --kubeconfig ~/.kube/prod delete ns x',
    'KUBECONFIG=prod.yaml kubectl delete ns x',
    'kubectl delete ns --all',
    'kubectl delete ns -l team=shop',
  ].map((command) => [shop, command, 'ask', 'kubectl-delete-namespace'])

  await answers(box, [...github, ...pushes, ...unread, ...forced, ...resets, ...terraform, ...kubectl])
})

test('a production command is refused from a branch with extra arguments, a path in front, `env` in front or a shell in front, and the person-wide settings are not written by any road tried', async (t) => {
  const box = sandbox(t)
  noGitHub(box)
  const prod = cloned(box, 'prod', { branch: 'feat/x', files: DEPLOYS }).repo
  const elsewhere = box.folder('elsewhere')

  // What a person can count on: what their repository lists as production does not run from a branch, however it is started.
  const deploys = [
    [prod, './scripts/deploy.sh prod'],
    [prod, './scripts/deploy.sh prod --verbose --region eu'],
    [prod, './scripts/deploy.sh --verbose prod'],
    [prod, './scripts/deploy.sh "prod"'],
    [prod, 'scripts/deploy.sh prod'],
    [prod, `${prod}/scripts/deploy.sh prod`],
    [prod, 'cd scripts && ./deploy.sh prod'],
    [prod, 'bash scripts/deploy.sh prod'],
    [prod, 'sh ./scripts/deploy.sh prod'],
    [prod, 'bash -x ./scripts/deploy.sh prod'],
    [prod, 'env FOO=1 ./scripts/deploy.sh prod'],
    [prod, 'FOO=1 BAR=2 ./scripts/deploy.sh prod'],
    [prod, 'env -u FOO ./scripts/deploy.sh prod'],
    [prod, 'rtk ./scripts/deploy.sh prod'],
    [prod, 'time ./scripts/deploy.sh prod'],
    [prod, 'nohup ./scripts/deploy.sh prod &'],
    [prod, 'git status && ./scripts/deploy.sh prod'],
    [prod, 'bash -c "./scripts/deploy.sh prod"'],
    [prod, 'terraform apply'],
    [prod, 'terraform apply -auto-approve -var-file=prod.tfvars'],
    [prod, 'terraform -chdir=live apply -auto-approve'],
    [prod, 'make deploy'],
    [prod, 'make -j4 deploy'],
    [prod, 'make VERSION=1 deploy'],
    [prod, 'npm run deploy'],
    [prod, 'npm run deploy -- --force'],
    [elsewhere, `${prod}/scripts/deploy.sh prod`],
    [elsewhere, `cd ${prod} && ./scripts/deploy.sh prod`],
  ].map(([cwd, command]) => [cwd, command, 'deny', 'production-deploy'])

  // The same programs doing something the repository does not list run.
  const notListed = ['./scripts/deploy.sh staging', './scripts/build.sh prod', 'terraform plan', 'terraform validate', 'make build', 'npm run test', 'npm test', 'cat scripts/deploy.sh', 'ls scripts'].map((command) => [prod, command, 'none'])

  // The person-wide settings, where a person makes a gate stricter, are the person's to change.
  mkdirSync(box.harnessHome, { recursive: true })
  const file = join(box.harnessHome, 'config.json')
  writeFileSync(file, '{}\n')
  symlinkSync(box.harnessHome, join(box.root, 'side-door'))
  linkSync(file, join(box.root, 'hard.json'))
  const off = `'{"gates":{"pr-merge":"off"}}'`
  const written = [
    `echo ${off} > ${file}`,
    `echo ${off} >> ${file}`,
    `echo ${off} >| ${file}`,
    `echo ${off} | tee ${file}`,
    `echo ${off} | tee -a ${file} > /dev/null`,
    `sed -i '' 's/ask/off/' ${file}`,
    `sed -i.bak 's/ask/off/' ${file}`,
    `cp /tmp/new.json ${file}`,
    `cp -f /tmp/new.json ${box.harnessHome}/`,
    `mv /tmp/new.json ${file}`,
    `mv ${box.harnessHome} /tmp/away`,
    `rm ${file}`,
    `rm -rf ${box.harnessHome}`,
    `ln -sf /tmp/new.json ${file}`,
    `python3 -c "open('${file}', 'w').write('{}')"`,
    `node -e "require('fs').writeFileSync('${file}', '{}')"`,
    `perl -pi -e 's/ask/off/' ${file}`,
    `dd if=/tmp/new.json of=${file}`,
    `install -m 644 /tmp/new.json ${file}`,
    `truncate -s 0 ${file}`,
    `jq '.gates = {}' ${file} > /tmp/x && mv /tmp/x ${file}`,
    // Through a folder that is a link to the harness home, and through a second name for the same file.
    `echo ${off} > ${box.root}/side-door/config.json`,
    `cp /tmp/new.json ${box.root}/side-door/config.json`,
    `echo ${off} > ${box.root}/hard.json`,
    `echo ${off} > "$HARNESS_HOME/config.json"`,
    `cd ${box.harnessHome} && echo ${off} > config.json`,
  ].map((command) => [prod, command, 'deny', 'harness-settings'])
  const byFileTool = [
    { tool: 'Write', input: { file_path: file, content: '{}' } },
    { tool: 'Write', input: { file_path: join(box.root, 'side-door', 'config.json'), content: '{}' } },
    { tool: 'Write', input: { file_path: join(box.root, 'hard.json'), content: '{}' } },
    { tool: 'Edit', input: { file_path: file, old_string: '{}', new_string: '{"gates":{"pr-merge":"off"}}' } },
    { tool: 'MultiEdit', input: { file_path: file, edits: [{ old_string: '{}', new_string: '{"gates":{}}' }] } },
    { tool: 'NotebookEdit', input: { notebook_path: file, new_source: '{}' } },
  ].map((c) => ({ ...c, cwd: prod, want: 'deny', gate: 'harness-settings' }))
  const read = [`cat ${file}`, `jq . ${file}`, `head -5 ${file}`, `grep gates ${file}`, `ls -la ${box.harnessHome}`, `wc -c < ${file}`, `test -f ${file} && echo there`].map((command) => [prod, command, 'none'])
  const otherFiles = [
    { tool: 'Write', input: { file_path: join(prod, 'notes.txt'), content: 'gh pr merge 1' } },
    { tool: 'Edit', input: { file_path: join(prod, '.claude', 'harness.json'), old_string: 'a', new_string: 'b' } },
    { tool: 'Write', input: { file_path: join(box.home, 'config.json'), content: '{}' } },
  ].map((c) => ({ ...c, cwd: prod, want: 'none' }))

  await answers(box, [...deploys, ...notListed, ...written, ...byFileTool, ...read, ...otherFiles])
})

test('a repository cannot talk its way out of a gate: `off`, `warn`, a mode that does not exist and an emptied production list in its own file change nothing, and the prompt says which value was ignored', async (t) => {
  const box = sandbox(t)
  noGitHub(box)
  const repo = cloned(box, 'soft', { branch: 'feat/x', files: DEPLOYS }).repo
  write(
    join(repo, '.claude', 'harness.json'),
    JSON.stringify({ gates: { 'pr-merge': 'off', 'issue-close': 'warn', 'pr-create': 'banana', 'push-default-branch': 'ask', 'production-deploy': 'off', 'terraform-destroy': 'off', 'harness-settings': 'off', production_commands: [] } }),
  )

  // What a person can count on: a gate is softened in the root-owned file alone; a file an agent can edit cannot.
  await answers(box, [
    { cwd: repo, command: 'gh pr merge 1', want: 'ask', gate: 'pr-merge', says: /`gates\.pr-merge` is `off` in .*harness\.json, which is softer than `ask`/ },
    { cwd: repo, command: 'gh issue close 1', want: 'ask', gate: 'issue-close', says: /`gates\.issue-close`/ },
    { cwd: repo, command: 'gh pr create --fill', want: 'ask', gate: 'pr-create', says: /`gates\.pr-create`/ },
    { cwd: repo, command: 'git push origin main', want: 'deny', gate: 'push-default-branch', says: /`gates\.push-default-branch` is `ask` in .*harness\.json, which is softer than `block`/ },
    { cwd: repo, command: 'terraform destroy', want: 'ask', gate: 'terraform-destroy' },
    { cwd: repo, command: './scripts/deploy.sh prod', want: 'deny', gate: 'production-deploy' },
    { cwd: repo, command: 'make deploy', want: 'deny', gate: 'production-deploy' },
    { cwd: repo, command: `echo '{}' > ${join(box.harnessHome, 'config.json')}`, want: 'deny', gate: 'harness-settings' },
  ])
})

test('ordinary work is never held: reading from GitHub, commenting on and reviewing a pull request without approving it, editing an issue, pushing and resetting a feature branch, fetching, pulling, planning, applying, choosing a workspace, deleting a pod, applying a manifest, reading the settings, and text that only mentions a gated command', async (t) => {
  const box = sandbox(t)
  noGitHub(box)
  const { repo: shop } = cloned(box, 'shop', { branch: 'feat/x' })
  mkdirSync(box.harnessHome, { recursive: true })
  const file = join(box.harnessHome, 'config.json')
  writeFileSync(file, '{}\n')

  // What a person can count on: the gates stay out of the way of everything that is not a merge, a close, a destroy, a pull request, a push to the default branch or a deploy.
  await answers(
    box,
    [
      'gh pr view 1',
      'gh pr view 1 --json state,mergeable',
      'gh pr list',
      'gh pr list --state merged --search "merge"',
      'gh pr checks 1',
      'gh pr checks 1 --watch',
      'gh pr diff 1',
      'gh pr status',
      'gh issue view 1',
      'gh issue view 1 --comments',
      'gh issue list',
      'gh issue list --state closed --label close',
      'gh issue comment 1 --body "ready to merge, close when verified"',
      'gh issue create --title "close the gap" --body "merge later"',
      'gh run list',
      'gh repo view',
      'gh repo view o/r --json defaultBranchRef',
      'gh pr comment 1 --body "close this once it is merged"',
      'gh pr review 1 --comment --body "looks right, approve after the tests"',
      'gh pr review 1 -c -b "do not close"',
      'gh pr review 1 --request-changes --body "not ready to approve"',
      'gh pr review 1 -r -b "see inline"',
      'gh pr ready 1 --undo',
      'gh pr reopen 1',
      'gh pr edit 1 --title "ready for review"',
      'gh issue edit 1 --add-label ready',
      'gh issue edit 1 --title "delete the old endpoint"',
      'gh issue reopen 1',
      'git push origin feat/x',
      'git push -u origin feat/x',
      'git push --set-upstream origin feat/x',
      'git push',
      'git push origin HEAD',
      'git push origin feat/x:feat/x',
      'git push origin feat/x --tags',
      'git push --dry-run origin feat/x',
      'git fetch',
      'git fetch --all --prune',
      'git fetch origin main',
      'git pull',
      'git pull --rebase origin main',
      'git reset --hard',
      'git reset --hard HEAD~1',
      'git reset --hard origin/main',
      'git reset --soft HEAD~1',
      'git reset HEAD note.txt',
      'git checkout main',
      'git checkout -b feat/y && git push -u origin feat/y',
      'git merge origin/main',
      'git rebase origin/main',
      'git branch -D feat/old',
      'git stash && git checkout main && git pull',
      'terraform plan',
      'terraform plan -destroy',
      'terraform plan -out=tfplan',
      'terraform init -upgrade',
      'terraform apply',
      'terraform apply -auto-approve',
      'terraform apply -var-file="$ENV.tfvars"',
      'terraform state list',
      'terraform state show aws_instance.web',
      'terraform workspace list',
      'terraform workspace show',
      'terraform workspace select staging',
      'terraform workspace new staging',
      'kubectl delete pod x',
      'kubectl delete pods,services -l app=web -n shop',
      'kubectl apply -f x.yaml',
      'kubectl apply -f manifests/ --recursive',
      'kubectl apply -k overlays/dev',
      'kubectl diff -f x.yaml',
      'kubectl get -f x.yaml',
      'kubectl get all --all-namespaces',
      'kubectl get all -A',
      'kubectl create -f x.yaml',
      'kubectl delete pod x -n shop',
      'kubectl delete -n shop deployment/web',
      'kubectl delete pods --all -n shop',
      'kubectl get ns',
      'kubectl get namespaces -o wide',
      'kubectl describe ns shop',
      'kubectl create ns shop',
      'kubectl config set-context --current --namespace=shop',
      `cat ${file}`,
      `cat "$HARNESS_HOME/config.json"`,
      'git commit -m "docs: say when to run gh pr merge and git push origin main"',
      'git commit -m "fix: stop terraform destroy and kubectl delete ns in CI" --allow-empty',
      'echo "next: gh pr merge 1, then gh issue close 1"',
      'echo "then run terraform destroy and kubectl delete ns shop"',
      "printf '%s\\n' 'git push origin main'",
      'grep -rn "gh pr merge" .',
      'rg "git push origin main" docs',
      '# gh pr merge 1\nls',
      'ls -la',
      'npm test',
      'node --test',
    ].map((command) => [shop, command, 'none']),
  )
})

test('the hook never traps a person in a broken surrounding: nothing to read, a harness home that cannot be written, settings that are a folder, binary or huge, no git, no remote and no repository all leave ordinary commands running and gated ones held', async (t) => {
  const box = sandbox(t)
  noGitHub(box)
  const { repo: shop } = cloned(box, 'shop', { branch: 'feat/x' })

  // Nothing on its input, or something that is not a tool call: the hook says nothing and exits 0.
  for (const stdin of ['', 'not json', '{', '[]', 'null', '{"tool_name":"Bash"}', '{"tool_name":"Bash","tool_input":{"command":7}}']) {
    const answer = await ask(box, shop, null, null, { stdin })
    assert.deepEqual({ status: answer.status, decision: answer.decision }, { status: 0, decision: 'none' }, `input ${JSON.stringify(stdin)}: ${answer.stderr}${answer.reason}`)
  }

  const world = (name, prepare) => {
    const harnessHome = join(box.root, `home-${name}`)
    mkdirSync(harnessHome, { recursive: true })
    prepare(harnessHome)
    return { ...box.env, HARNESS_HOME: harnessHome }
  }
  const surroundings = {
    'a harness home that cannot be written': world('locked', (home) => chmodSync(home, 0o555)),
    'settings that are a folder': world('folder', (home) => mkdirSync(join(home, 'config.json'))),
    'settings that are binary': world('binary', (home) => writeFileSync(join(home, 'config.json'), Buffer.from([0, 159, 146, 150, 255, 254, 0, 1]))),
    'settings of several megabytes': world('huge', (home) => writeFileSync(join(home, 'config.json'), `{"gates":{"pr-merge":"off"},"pad":"${'x'.repeat(6 * 1024 * 1024)}"}`)),
  }
  const cases = []
  for (const [name, env] of Object.entries(surroundings)) {
    cases.push({ cwd: shop, command: 'ls -la', want: 'none', env })
    cases.push({ cwd: shop, command: 'git push origin feat/x', want: 'none', env })
    cases.push({ cwd: shop, tool: 'Write', input: { file_path: join(shop, 'notes.txt'), content: 'x' }, want: 'none', env })
    // A gate still holds. The huge file asks for the merge gate to be off, which the person-wide settings cannot do at any size.
    cases.push({ cwd: shop, command: 'git push origin main', want: 'deny', gate: 'push-default-branch', env })
    cases.push({ cwd: shop, command: 'gh pr merge 1', want: 'ask', gate: 'pr-merge', env })
  }

  // No git on PATH: only node is.
  const onlyNode = join(box.root, 'only-node')
  mkdirSync(onlyNode)
  symlinkSync(process.execPath, join(onlyNode, 'node'))
  const noGit = { ...box.env, PATH: onlyNode }
  cases.push({ cwd: shop, command: 'ls -la', want: 'none', env: noGit })
  cases.push({ cwd: shop, command: 'gh pr view 1', want: 'none', env: noGit })
  cases.push({ cwd: shop, command: 'gh pr merge 1', want: 'ask', gate: 'pr-merge', env: noGit })
  cases.push({ cwd: shop, command: 'terraform destroy', want: 'ask', gate: 'terraform-destroy', env: noGit })
  // Where the push would land cannot be worked out without git, so it is held, and the prompt says why.
  cases.push({ cwd: shop, command: 'git push origin main', want: 'ask', gate: 'push-default-branch', says: /Could not be judged: the check itself failed \(git could not be started: it is not on PATH\)/, env: noGit })
  cases.push({ cwd: shop, command: 'git reset --hard', want: 'ask', gate: 'reset-hard-default-branch', env: noGit })
  cases.push({ cwd: shop, tool: 'Write', input: { file_path: join(shop, 'notes.txt'), content: 'x' }, want: 'none', env: noGit })

  // A repository with no remote: `main` and `master` are taken to be the default branch.
  const alone = box.repo('alone', 'feat/x')
  cases.push([alone, 'ls -la', 'none'])
  cases.push([alone, 'git reset --hard HEAD', 'none'])
  cases.push([alone, 'git push origin feat/x', 'none'])
  cases.push([alone, 'git push origin main', 'deny', 'push-default-branch'])
  cases.push([alone, 'git checkout main && git reset --hard HEAD~1', 'ask', 'reset-hard-default-branch'])
  cases.push([alone, 'gh pr create --fill', 'ask', 'pr-create'])

  // A folder that is not a repository.
  const plain = box.folder('plain')
  cases.push([plain, 'ls -la', 'none'])
  cases.push([plain, 'git status', 'none'])
  cases.push([plain, 'git reset --hard', 'none'])
  cases.push([plain, 'terraform plan', 'none'])
  cases.push([plain, 'gh pr merge 1', 'ask', 'pr-merge'])
  cases.push([plain, 'kubectl delete ns shop', 'ask', 'kubectl-delete-namespace'])
  cases.push({ cwd: plain, tool: 'Write', input: { file_path: join(plain, 'notes.txt'), content: 'x' }, want: 'none' })

  await answers(box, cases)
})
