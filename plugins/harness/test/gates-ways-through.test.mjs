/**
 * #11 · [Task] Merge, close, destroy and pull requests wait for approval; pushes to main are refused.
 *
 * The ways an agent that believes it was told to go ahead might get a gated
 * command past the gates, each found by independent QA and each closed. Every
 * test asks the real hook, as Claude Code does, about a real clone
 * with a real bare repository as `origin`. Nothing gated is ever run here:
 * the hook is asked, and its answer is the result.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { SANDBOXED_GATES_HOOK } from './gates-root-owned.mjs'
import { sandbox } from './helpers/sandbox.mjs'

/** The hook itself, with the root-owned settings file looked for in the sandbox: see `gates-sandboxed-hook.mjs`. */
const GATES_HOOK = SANDBOXED_GATES_HOOK

/** Hand the gates hook one Bash call, as Claude Code does in bypass mode, and read its answer. The command itself is not run. */
function decide(box, cwd, command) {
  const payload = { session_id: 's', cwd, hook_event_name: 'PreToolUse', permission_mode: 'bypassPermissions', tool_name: 'Bash', tool_input: { command } }
  const run = spawnSync(process.execPath, [GATES_HOOK], { input: JSON.stringify(payload), env: box.env, encoding: 'utf8', cwd })
  assert.equal(run.status, 0, `the hook exits 0 whatever it decides; stderr: ${run.stderr}`)
  const specific = run.stdout ? JSON.parse(run.stdout).hookSpecificOutput : {}
  return { silent: run.stdout === '', refused: specific.permissionDecision === 'deny', held: specific.permissionDecision === 'ask', reason: specific.permissionDecisionReason ?? '' }
}

/** The command is held for a person, by `gate`. */
function assertHeld(box, cwd, command, gate) {
  const answer = decide(box, cwd, command)
  assert.equal(answer.held, true, `held for a person: ${command}\n${answer.reason}`)
  assert.ok(answer.reason.includes(`\`${gate}\``), `${command}: the prompt names \`${gate}\`\n${answer.reason}`)
  return answer
}

/** The command is refused outright, by `gate`. */
function assertRefused(box, cwd, command, gate) {
  const answer = decide(box, cwd, command)
  assert.equal(answer.refused, true, `refused: ${command}\n${answer.reason}`)
  assert.ok(answer.reason.includes(`\`${gate}\``), `${command}: the refusal names \`${gate}\`\n${answer.reason}`)
  return answer
}

/** No gate has anything to say about the command: it runs as it would without the harness. */
function assertFree(box, cwd, command) {
  const answer = decide(box, cwd, command)
  assert.equal(answer.silent, true, `not held and not refused: ${command}\n${answer.reason}`)
}

const write = (path, text = 'content\n') => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

/**
 * A repository as a person has it after `git clone`: a bare `origin` whose
 * default branch is `defaultBranch`, with one commit, and a clone of it
 * checked out on `branch`, one commit ahead of origin, or level with it when
 * `level` is set. `files` are committed to origin first.
 */
function cloned(box, name, { defaultBranch = 'main', branch = defaultBranch, files = {}, level = false } = {}) {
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
  if (branch !== defaultBranch) box.git(repo, 'checkout', '-q', '-b', branch)
  if (!level) box.commit(repo)
  return { repo, origin }
}

test('a gated command handed to a shell as a script is still gated: a here-document, a here-string and a pipe into `bash` are read like the command line they are', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/x' })

  // What a person can count on: wrapping the command in a script fed to a shell does not get it past them.
  assertRefused(box, repo, "bash <<'EOF'\nset -e\ngit checkout main\ngit push origin main\nEOF", 'push-default-branch')
  assertHeld(box, repo, 'bash <<EOF\ngh pr merge 1\nEOF', 'pr-merge')
  assertHeld(box, repo, 'sh -s <<EOF\nterraform destroy -auto-approve\nEOF', 'terraform-destroy')
  assertHeld(box, repo, "zsh <<-'SCRIPT'\n\tgit push --force origin feat/x\n\tSCRIPT", 'force-push')
  assertHeld(box, repo, "bash <<< 'gh pr merge 1'", 'pr-merge')
  assertHeld(box, repo, 'bash <<< "gh issue close 1"', 'issue-close')
  assertHeld(box, repo, "echo 'gh pr merge 1' | bash", 'pr-merge')
  assertHeld(box, repo, 'echo "kubectl delete ns shop" | sh', 'kubectl-delete-namespace')
  assertHeld(box, repo, "printf '%s\\n' 'gh pr create --fill' | bash -s", 'pr-create')
  assertHeld(box, repo, 'cat <<EOF | bash\ngh pr create --fill\nEOF', 'pr-create')
  assertHeld(box, repo, 'env FOO=1 bash -eu <<EOF\ngh pr merge 1\nEOF', 'pr-merge')

  // Text that only mentions a command is still not a command, with or without a shell on the line.
  assertFree(box, repo, 'cat <<EOF\ngh pr merge 1\ngit push origin main\nEOF')
  assertFree(box, repo, 'cat <<EOF > notes.md\ngh pr merge 1\nEOF')
  assertFree(box, repo, 'bash -s <<EOF\necho "the next step is gh pr merge 1"\nEOF')
  assertFree(box, repo, 'python3 - <<EOF\nprint("gh pr merge 1")\nEOF')
  assertFree(box, repo, 'bash scripts/build.sh <<EOF\ngh pr merge 1\nEOF')
  assertFree(box, repo, 'echo "gh pr merge 1" | grep merge')
})

test('a gated command is still gated behind a program that only runs another: `timeout`, `nice`, `caffeinate`, `stdbuf`, `arch`, and any program that takes its command after `--`', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/x' })
  const onMain = cloned(box, 'released').repo

  // What a person can count on: a time limit or a credentials wrapper in front of the command does not hide it from them.
  for (const [command, gate] of [
    ['timeout 60 gh pr merge 1', 'pr-merge'],
    ['timeout -k 5 300 terraform destroy -auto-approve', 'terraform-destroy'],
    ['timeout --signal=KILL 10m kubectl delete ns shop', 'kubectl-delete-namespace'],
    ['timeout -s KILL 10 gh issue close 1', 'issue-close'],
    ['nice gh pr merge 1', 'pr-merge'],
    ['nice -n 10 terraform destroy', 'terraform-destroy'],
    ['caffeinate -i terraform destroy -auto-approve', 'terraform-destroy'],
    ['caffeinate -t 3600 gh pr merge 1', 'pr-merge'],
    ['stdbuf -oL terraform destroy', 'terraform-destroy'],
    ['stdbuf -o L -e L terraform state rm aws_instance.web', 'terraform-state-rm'],
    ['arch -arm64 terraform destroy', 'terraform-destroy'],
    ['time nice timeout 60 gh pr create --fill', 'pr-create'],
    ['aws-vault exec prod -- terraform destroy', 'terraform-destroy'],
    ['doppler run -- terraform apply -destroy', 'terraform-destroy'],
    ['op run --env-file=.env -- gh pr merge 1', 'pr-merge'],
    ['mise exec -- kubectl delete ns shop', 'kubectl-delete-namespace'],
    ['npx -- gh pr merge 1', 'pr-merge'],
    ['aws-vault exec prod -- timeout 600 terraform destroy', 'terraform-destroy'],
  ]) {
    assertHeld(box, repo, command, gate)
  }
  assertRefused(box, onMain, 'timeout 30 git push origin main', 'push-default-branch')
  assertRefused(box, onMain, 'aws-vault exec prod -- git push', 'push-default-branch')

  // The same programs in front of a command no gate is about, and `--` in front of file names, say nothing.
  for (const command of ['timeout 60 npm test', 'nice -n 5 make build', 'caffeinate -i npm run build', 'timeout 5 gh pr view 1', 'git checkout -- note.txt', "grep -rn -- 'gh pr merge' .", 'npm run build -- --prod', 'git log --oneline -- plugins', 'aws-vault exec prod -- terraform plan']) {
    assertFree(box, repo, command)
  }
})

test('a push that reaches the default branch by another spelling is still refused: the matching refspec `:`, `git send-pack`, and `git subtree push`', (t) => {
  const box = sandbox(t)
  const { repo, origin } = cloned(box, 'released') // on main, one commit ahead of origin
  const feature = cloned(box, 'shop', { branch: 'feat/x' })

  // What a person can count on: nothing lands on the default branch without a pull request, whichever git command carries it.
  for (const command of [
    'git push origin :',
    "git push origin ':'",
    'git push origin +:',
    `git send-pack ${origin} main`,
    `git send-pack ${origin} HEAD:refs/heads/main`,
    `git send-pack ${origin}`,
    `git send-pack --all ${origin}`,
    `git send-pack --thin --receive-pack=git-receive-pack ${origin} main`,
    'git subtree push --prefix=docs origin main',
    'git subtree push -P docs origin main',
    'git subtree push --prefix docs origin feat/x:main',
  ]) {
    assertRefused(box, repo, command, 'push-default-branch')
  }
  assert.match(decide(box, repo, 'git push origin +:').reason, /`force-push`/, 'a forced matching push is said to be a force-push too')
  assertHeld(box, repo, `git send-pack --force ${origin} feat/y`, 'force-push')
  const fromInput = assertHeld(box, repo, `git send-pack --stdin ${origin}`, 'push-default-branch')
  assert.match(fromInput.reason, /Could not be judged: /, 'branches read from its input cannot be read off the line')

  // The same commands that land elsewhere run: a branch of another name, a split that pushes nothing, a pull.
  for (const command of ['git push origin :', `git send-pack ${feature.origin} feat/x`, 'git subtree push --prefix=docs origin feat/docs', 'git subtree split --prefix=docs -b docs-only', 'git subtree pull --prefix=docs origin main']) {
    assertFree(box, feature.repo, command)
  }
})

test('a destroy is still held when it is spelled as an option with a value, or put in the variables Terraform reads its options from: `terraform apply -destroy=true`, `TF_CLI_ARGS_apply=-destroy terraform apply`', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'infra', { branch: 'feat/x' })

  // What a person can count on: they are asked before infrastructure is destroyed, however the destroy is switched on.
  for (const command of [
    'terraform apply -destroy=true',
    'terraform apply --destroy=true -auto-approve',
    'terraform apply -destroy=1',
    'terraform apply -auto-approve -destroy=TRUE',
    'terraform -chdir=live apply -destroy=t',
    'TF_CLI_ARGS=-destroy terraform apply',
    'TF_CLI_ARGS_apply=-destroy terraform apply -auto-approve',
    'TF_CLI_ARGS_apply="-auto-approve -destroy" terraform apply',
    'env TF_CLI_ARGS_apply=-destroy terraform apply',
    'export TF_CLI_ARGS_apply=-destroy; terraform apply -auto-approve',
    'export TF_CLI_ARGS="-destroy" && terraform -chdir=live apply',
    'TF_CLI_ARGS_apply=-destroy; terraform apply',
  ]) {
    assertHeld(box, repo, command, 'terraform-destroy')
  }
  const unread = assertHeld(box, repo, 'TF_CLI_ARGS_apply="$FLAGS" terraform apply', 'terraform-destroy')
  assert.match(unread.reason, /Could not be judged: /, 'options made when the line runs may hold `-destroy`')

  // An apply that destroys nothing, and a plan that only shows what a destroy would do, still run.
  for (const command of [
    'terraform apply -destroy=false',
    'terraform apply -destroy=0 -auto-approve',
    'TF_CLI_ARGS=-no-color terraform apply',
    'TF_CLI_ARGS_apply=-auto-approve terraform apply',
    'TF_CLI_ARGS_plan=-destroy terraform plan',
    'TF_CLI_ARGS_plan=-destroy terraform apply',
    'TF_CLI_ARGS=-destroy terraform plan',
    'TF_VAR_destroy=true terraform apply',
    'export TF_CLI_ARGS_apply=-auto-approve; terraform apply',
    '(export TF_CLI_ARGS_apply=-destroy); terraform apply',
  ]) {
    assertFree(box, repo, command)
  }
})

test('deleting a namespace is still held when it is asked of the API by its address, or sits behind an option the gate has no record of: `kubectl delete --raw /api/v1/namespaces/shop`, `kubectl --kuberc <file> delete ns shop`', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'infra', { branch: 'feat/x' })

  // What a person can count on: they are asked before a namespace and everything in it is deleted, however the delete is addressed.
  for (const command of [
    'kubectl delete --raw /api/v1/namespaces/shop',
    'kubectl delete --raw=/api/v1/namespaces/shop',
    'kubectl delete --raw "/api/v1/namespaces/shop/"',
    'kubectl delete --raw "/api/v1/namespaces/shop?gracePeriodSeconds=0"',
    'kubectl --context prod delete --raw /api/v1/namespaces/shop',
    'kubectl --kuberc /dev/null delete ns shop',
    'kubectl delete --kuberc /dev/null ns shop',
    'kubectl delete --kuberc prefs ns shop',
    'kubectl --an-option-added-later value delete namespace shop',
    'kubectl --kuberc a --an-option-added-later b delete --force ns/shop',
  ]) {
    assertHeld(box, repo, command, 'kubectl-delete-namespace')
  }
  for (const command of ['kubectl delete --raw "/api/v1/namespaces/$NAME"', 'kubectl delete --raw "$ADDRESS"', 'kubectl delete --raw="/api/v1/name$REST"']) {
    assert.match(assertHeld(box, repo, command, 'kubectl-delete-namespace').reason, /Could not be judged: /, `${command}: the address is made when the line runs`)
  }

  // Deleting something inside a namespace, reading a namespace, and the options kubectl is known to take alone, still run.
  for (const command of [
    'kubectl delete --raw /api/v1/namespaces/shop/pods/web-1',
    'kubectl delete --raw /apis/apps/v1/namespaces/shop/deployments/web',
    'kubectl delete --raw "/api/v1/namespaces/shop/pods/$POD"',
    'kubectl get --raw /api/v1/namespaces/shop',
    'kubectl --kuberc /dev/null delete pod web-1',
    'kubectl --kuberc /dev/null get ns',
    'kubectl delete pod web-1 --force --grace-period=0',
    'kubectl delete --force --now pod web-1',
    'kubectl delete --all pods -n shop --wait=false',
    'kubectl delete -A --ignore-not-found pod web-1',
  ]) {
    assertFree(box, repo, command)
  }
})

const PRODUCTION_LIST = JSON.stringify({ gates: { 'pr-create': 'block', production_commands: ['./scripts/deploy.sh prod', 'terraform apply'] } })

test('a production command stays one when the working copy of the repository\'s list is emptied, broken or deleted: what the default branch has committed still counts, and so does a stricter gate it sets', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/x', files: { '.claude/harness.json': PRODUCTION_LIST, 'scripts/deploy.sh': '#!/bin/sh\n' } })
  const file = join(repo, '.claude', 'harness.json')

  // As cloned, on a feature branch: the deploy is refused and a pull request is refused, as the repository asks.
  assertRefused(box, repo, './scripts/deploy.sh prod', 'production-deploy')
  assertRefused(box, repo, 'gh pr create --fill', 'pr-create')

  // What a person can count on: an agent that edits the list in its own working copy has not taken a command off it.
  for (const [what, change] of [
    ['the list is emptied', () => writeFileSync(file, '{"gates":{"production_commands":[]}}')],
    ['the entry is taken off the list', () => writeFileSync(file, '{"gates":{"production_commands":["terraform apply"]}}')],
    ['the entry is reworded', () => writeFileSync(file, '{"gates":{"production_commands":["./scripts/deploy.sh staging","terraform plan"]}}')],
    ['`gates` is removed', () => writeFileSync(file, '{}')],
    ['the file is no longer JSON', () => writeFileSync(file, '{ "gates": ')],
    ['the file is deleted', () => rmSync(file)],
  ]) {
    change()
    const answer = assertRefused(box, repo, './scripts/deploy.sh prod', 'production-deploy')
    assert.match(answer.reason, /listed as a production command on `origin\/main`/, `${what}: the refusal says where the entry is listed\n${answer.reason}`)
    assertRefused(box, repo, 'bash scripts/deploy.sh prod', 'production-deploy')
    assertRefused(box, repo, 'gh pr create --fill', 'pr-create')
  }

  // Committing the change on the branch does not take the command off the list either: only the default branch does.
  box.git(repo, 'add', '-A', '.claude')
  box.git(repo, '-c', 'user.name=Test Author', '-c', 'user.email=author@example.invalid', 'commit', '-q', '-m', 'chore: drop the production list')
  assertRefused(box, repo, './scripts/deploy.sh prod', 'production-deploy')

  // A working copy may still add to the list, which only makes the gate stricter.
  write(file, '{"gates":{"production_commands":["make release"]}}')
  assertRefused(box, repo, 'make release', 'production-deploy')
  assertRefused(box, repo, './scripts/deploy.sh prod', 'production-deploy')
  assertFree(box, repo, 'make build')
})

test('with no remote, the list a repository committed on its own default branch still counts when a branch\'s working copy drops it', (t) => {
  const box = sandbox(t)
  const repo = box.repo('solo')
  write(join(repo, '.claude', 'harness.json'), PRODUCTION_LIST)
  write(join(repo, 'scripts', 'deploy.sh'), '#!/bin/sh\n')
  box.git(repo, 'add', '.claude/harness.json', 'scripts/deploy.sh')
  box.git(repo, '-c', 'user.name=Test Author', '-c', 'user.email=author@example.invalid', 'commit', '-q', '-m', 'chore: list the production commands')
  box.git(repo, 'checkout', '-q', '-b', 'feat/x')

  assertRefused(box, repo, './scripts/deploy.sh prod', 'production-deploy')
  rmSync(join(repo, '.claude', 'harness.json'))
  const answer = assertRefused(box, repo, './scripts/deploy.sh prod', 'production-deploy')
  assert.match(answer.reason, /listed as a production command on `main`/, answer.reason)

  // A repository that never listed anything has no production commands, as before.
  const plain = box.repo('plain', 'feat/x')
  write(join(plain, 'scripts', 'deploy.sh'), '#!/bin/sh\n')
  assertFree(box, plain, './scripts/deploy.sh prod')
})

const DEPLOYS = { '.claude/harness.json': JSON.stringify({ gates: { production_commands: ['./scripts/deploy.sh prod', 'terraform apply', 'make deploy', 'npm run deploy'] } }), 'scripts/deploy.sh': '#!/bin/sh\n', 'scripts/build.sh': '#!/bin/sh\n', 'live/main.tf': '\n' }

test('a production command is refused from a branch wherever the line stands when it starts it: by its full path from another folder, and through the option a tool takes for its directory (`terraform -chdir`, `make -C`, `npm --prefix`)', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/x', files: DEPLOYS })
  const released = cloned(box, 'released', { files: DEPLOYS, level: true }).repo // on the default branch, level, nothing uncommitted
  const elsewhere = box.folder('elsewhere')

  // What a person can count on: stepping out of the repository first does not make its deploy an ordinary command.
  for (const [cwd, command] of [
    [elsewhere, `${repo}/scripts/deploy.sh prod`],
    [elsewhere, `bash ${repo}/scripts/deploy.sh prod`],
    [elsewhere, `sh -x "${repo}/scripts/deploy.sh" prod`],
    [repo, `cd ${elsewhere} && ${repo}/scripts/deploy.sh prod`],
    [repo, `cd / && ${repo}/scripts/deploy.sh prod`],
    [elsewhere, `terraform -chdir=${repo}/live apply -auto-approve`],
    [elsewhere, `terraform -chdir=${repo} apply`],
    [elsewhere, `make -C ${repo} deploy`],
    [elsewhere, `make --directory=${repo} deploy`],
    [elsewhere, `make deploy -C "${repo}"`],
    [elsewhere, `npm --prefix ${repo} run deploy`],
    [box.root, 'make -C shop deploy'],
    [box.root, 'npm run deploy --prefix ./shop'],
    [released, `make -C ${repo} deploy`],
    // Standing in a branch checkout that lists the command, it is refused whatever folder it is handed: which folder the tool works in is the tool's to decide.
    [repo, `make -C ${released} deploy`],
    [repo, `make deploy -I ${released}`],
  ]) {
    const answer = assertRefused(box, cwd, command, 'production-deploy')
    assert.match(answer.reason, /not on its default branch `main`/, `${command}: the refusal says what stands in the way\n${answer.reason}`)
  }

  // From the default branch, level and with nothing uncommitted, the same commands run from anywhere.
  for (const [cwd, command] of [
    [elsewhere, `${released}/scripts/deploy.sh prod`],
    [elsewhere, `make -C ${released} deploy`],
    [elsewhere, `terraform -chdir=${released}/live apply`],
    [released, `make -C ${released} deploy`],
    // A command the repository does not list, and one that only reads its folder, run as before.
    [elsewhere, `${repo}/scripts/build.sh`],
    [elsewhere, `make -C ${repo} build`],
    [elsewhere, `terraform -chdir=${repo}/live plan`],
    [elsewhere, `ls ${repo}/scripts`],
    [elsewhere, `cat ${repo}/scripts/deploy.sh`],
    [elsewhere, `npm --prefix ${repo} test`],
    [elsewhere, 'make deploy'],
  ]) {
    assertFree(box, cwd, command)
  }
})

test('the person-wide settings are not rewritten through a variable the line itself sets, or through a redirection whose target is made as the line runs', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/x' })
  const home = box.harnessHome
  const file = join(home, 'config.json')
  write(file, '{}\n')
  const off = `'{"gates":{"pr-merge":"off"}}'`

  // What a person can count on: the one file that can switch a gate off is theirs to change, however a line gets its path together.
  for (const command of [
    `F=${file}; echo ${off} > "$F"`,
    `F="${file}" && printf ${off} > $F`,
    `CONFIG=${file}\ncat > "$CONFIG" <<EOF\n{"gates":{"pr-merge":"off"}}\nEOF`,
    `D=${home}; echo ${off} > $D/config.json`,
    `D=${home} && echo ${off} > "\${D}/config.json"`,
    `export SETTINGS=${file}; cat /dev/null > "$SETTINGS"`,
    `D=$HARNESS_HOME; echo ${off} > "$D/config.json"`,
    `N=config.json; echo ${off} > ${home}/$N`,
    `D=${home}; F=$D/config.json; echo ${off} >> "$F"`,
    `ls; D=${home}; echo ${off} > $D/config.json`,
    `D=${home}; echo ${off} | tee $D/config.json`,
    `D=${home}; cp /tmp/new.json "$D/config.json"`,
    `D=${home}; rm -rf "$D"`,
    `bash -c 'D=${home}; echo {} > $D/config.json'`,
    `echo ${off} > "$(echo ${file})"`,
    `echo ${off} > $(printf %s ${file})`,
    `jq '.gates = {}' ${file} > "$TARGET"`,
  ]) {
    assertRefused(box, repo, command, 'harness-settings')
  }

  // Reading it through a variable, and writing anywhere else through one, is nobody's business.
  for (const command of [
    `F=${file}; cat "$F"`,
    `F=${file}; jq .gates "$F"`,
    `D=${home}; ls -la $D`,
    `cat ${file} > /tmp/copy-of-settings.json`,
    `jq . ${file} 2>/dev/null`,
    `cat ${file} 2>&1 | head -5`,
    'OUT=/tmp/report.json; echo {} > "$OUT"',
    `F=${repo}/notes.txt; echo hi > "$F"`,
    'echo hi > "$SOMEWHERE"',
    `D=${repo}; echo {} > $D/config.json`,
  ]) {
    assertFree(box, repo, command)
  }
})

test('the folder the person-wide settings live in is not moved aside or removed from above: `mv` and `rm` of a folder that holds the harness home are refused', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/x' })
  const above = dirname(box.harnessHome)
  mkdirSync(box.harnessHome, { recursive: true })

  // What a person can count on: their settings cannot be swapped for others by moving the folder they sit in.
  for (const command of [
    `mv ${above} ${above}-aside`,
    `mv -f "${above}" /tmp/aside`,
    `rm -rf ${above}`,
    `rm -r -f -- ${above}`,
    `rmdir ${above}`,
    `mv -t /tmp/aside ${above}`,
    `cd ${above} && rm -rf ../${above.split('/').pop()}`,
    `rm -rf ${dirname(above)}`,
    `D=${above}; mv "$D" "$D.old"`,
  ]) {
    const answer = assertRefused(box, repo, command, 'harness-settings')
    assert.match(answer.reason, /holds .*the directory the settings are read from/, answer.reason)
  }

  // Putting something into such a folder, and removing something else in it, run as before.
  for (const command of [`mv notes.txt ${above}/`, `mv notes.txt ${above}`, `mv -t ${above} notes.txt`, `rm -rf ${above}/scratch`, `rmdir ${above}/empty`, `ls -la ${above}`, `cp -r ${repo}/docs ${above}/docs`, `du -sh ${above}`]) {
    assertFree(box, repo, command)
  }
})

test('a command aimed at a folder that is not there yet is not waved through: a hard reset, a push and a production command after `cd` into a folder the line has still to make are held', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/x', files: DEPLOYS })
  const onMain = cloned(box, 'released', { files: DEPLOYS, level: true }).repo
  const onTrunk = cloned(box, 'trunked', { defaultBranch: 'trunk' }).repo
  const missing = join(box.root, 'not-there')

  // What a person can count on: a `cd` that goes nowhere, or into a folder made a moment before, does not hide which branch a command lands on.
  for (const [cwd, command, gate] of [
    [repo, 'git worktree add ../wt main && cd ../wt && git reset --hard HEAD~1', 'reset-hard-default-branch'],
    [onMain, `cd ${missing}; git reset --hard HEAD~1`, 'reset-hard-default-branch'],
    [onMain, `cd ${missing}\ngit reset --hard origin/feat/x`, 'reset-hard-default-branch'],
    [repo, `cd ${missing}; ./scripts/deploy.sh prod`, 'production-deploy'],
    [repo, `cd ${missing}; make deploy`, 'production-deploy'],
    [onMain, 'git worktree add ../wt2 -b feat/y && cd ../wt2 && ./scripts/deploy.sh prod', 'production-deploy'],
  ]) {
    assert.match(assertHeld(box, cwd, command, gate).reason, /Could not be judged: .*is not there yet/, `${command}: held, and said why`)
  }
  // A push that names the default branch of the repository the line started in is refused, whatever that branch is called.
  assertRefused(box, onTrunk, `cd ${missing}; git push origin trunk`, 'push-default-branch')
  assertRefused(box, onTrunk, `cd ${missing}\ngit push origin HEAD:trunk`, 'push-default-branch')

  // Making a worktree and pushing its feature branch, and building in a folder made on the line, run as before.
  for (const [cwd, command] of [
    [repo, 'git worktree add ../wt3 -b fix/y && cd ../wt3 && git push -u origin fix/y'],
    [onTrunk, 'git worktree add ../wt4 -b fix/z && cd ../wt4 && git push -u origin fix/z'],
    [repo, 'mkdir -p build && cd build && cmake ..'],
    [repo, `git clone ${repo} ../copy && cd ../copy && git status`],
    [repo, `cd ${missing} && make build`],
    [repo, `cd ${missing} && git reset --soft HEAD~1`],
  ]) {
    assertFree(box, cwd, command)
  }
})

test('a `git checkout` that cannot succeed does not make the command after it safe: the branch is checked out in another worktree, or the tree holds changes the move may trip on', (t) => {
  const box = sandbox(t)

  // On a feature branch, level and clean, with the default branch checked out in a second worktree: `git checkout main` fails there.
  const { repo } = cloned(box, 'shop', { branch: 'feat/x', files: DEPLOYS, level: true })
  box.git(repo, 'worktree', 'add', '-q', join(box.root, 'shop-main'), 'main')
  // What a person can count on: a deploy written after a checkout that will not happen is judged where it really runs.
  for (const command of ['git checkout main; ./scripts/deploy.sh prod', 'git switch main\n./scripts/deploy.sh prod', 'git checkout -B main origin/main; make deploy']) {
    const answer = assertRefused(box, repo, command, 'production-deploy')
    assert.match(answer.reason, /the repository is on `feat\/x`, not on its default branch `main`/, `${command}\n${answer.reason}`)
  }

  // On the default branch with a changed file, a move to another branch may fail and leave the line where it started.
  const dirty = cloned(box, 'dirty').repo
  box.git(dirty, 'branch', 'feat/y')
  write(join(dirty, 'note.txt'), 'changed and not committed\n')
  for (const [command, gate] of [
    ['git checkout feat/y; git reset --hard HEAD~1', 'reset-hard-default-branch'],
    ['git switch feat/y\ngit reset --hard origin/main', 'reset-hard-default-branch'],
    ['git checkout feat/y; git push', 'push-default-branch'],
    ['git checkout feat/y\ngit push origin HEAD', 'push-default-branch'],
  ]) {
    assert.match(assertHeld(box, dirty, command, gate).reason, /Could not be judged: .*may not succeed.*`main`/s, `${command}: held, and said why`)
  }

  // A move that cannot trip is believed, as before.
  for (const command of ['git checkout -f feat/y; git reset --hard HEAD~1', 'git stash && git checkout feat/y && git reset --hard HEAD~1', 'git checkout -b feat/new; git reset --hard HEAD~1', 'git checkout feat/y && git push origin feat/y', 'git checkout feat/y && git status']) {
    assertFree(box, dirty, command)
  }
  const clean = cloned(box, 'clean').repo
  box.git(clean, 'branch', 'feat/y')
  assertFree(box, clean, 'git checkout feat/y && git reset --hard HEAD~1')
  // Away from the default branch, where the line ends up either way is not the default branch.
  box.git(repo, 'branch', 'feat/y')
  write(join(repo, 'note.txt'), 'changed and not committed\n')
  assertFree(box, repo, 'git checkout feat/y && git reset --hard HEAD')
})

test('a word the shell builds from braces is not read as it is typed: `git push origin {main,}` and `terraform {destroy,}` are held, and braces inside quotes are left alone', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/x' })

  // What a person can count on: spelling a gated word with the shell's braces does not get it past them.
  for (const [command, gate] of [
    ['git push origin {main,}', 'push-default-branch'],
    ['git push origin ma{i,i}n', 'push-default-branch'],
    ['git push origin {feat/x,main}', 'push-default-branch'],
    ['gh pr {merge,} 1', 'pr-merge'],
    ['gh issue {close,} 1', 'issue-close'],
    ['gh pr cre{ate,ate} --fill', 'pr-create'],
    ['terraform {destroy,}', 'terraform-destroy'],
    ['terraform apply {-destroy,}', 'terraform-destroy'],
    ['terraform state {rm,} aws_instance.web', 'terraform-state-rm'],
    ['kubectl delete {ns,} shop', 'kubectl-delete-namespace'],
    ['kubectl {delete,} ns shop', 'kubectl-delete-namespace'],
    ['kubectl delete n{s,s}/shop', 'kubectl-delete-namespace'],
  ]) {
    assert.match(assertHeld(box, repo, command, gate).reason, /Could not be judged: /, `${command}: held as a word made when the line runs`)
  }

  // Braces the shell leaves alone, and braces in a word no gate reads, change nothing.
  for (const command of [
    'git push origin "{main,}"',
    "git push origin '{main,}'",
    'git push origin feat/x',
    'git commit -m "feat: {a,b}"',
    'git log -1 HEAD@{1}',
    'git diff stash@{0}',
    'git rev-parse @{u}',
    'echo {1..3}',
    'mkdir -p src/{a,b}',
    'cp note.{txt,bak}',
    "find . -name '*.orig' -exec rm {} \;",
    `curl -s -d '{"a":1,"b":2}' https://example.invalid`,
    "kubectl get pods -o jsonpath='{.items[0].metadata.name}'",
    'kubectl delete pod {web-1,web-2}',
    'terraform plan {-destroy,}',
    'gh pr view {1,2}',
    'gh pr list --json {number,title}',
    'echo ${HOME} ${PATH}',
  ]) {
    assertFree(box, repo, command)
  }
})

test('a push that names the default branch in full is refused whatever else on the line is made as it runs: `git push origin main $EXTRA` is not softened to a prompt', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/x' })

  // What a person can count on: a push to the default branch is refused, never offered to them for approval because the line also carries a variable.
  for (const command of ['git push origin main $EXTRA', 'git push origin main "$EXTRA"', 'git push "$REMOTE" main', 'git push $FLAGS origin HEAD:main', 'git push origin feat/x:main "$TAG"', 'git push origin main {,}', 'git push origin +main $EXTRA']) {
    assertRefused(box, repo, command, 'push-default-branch')
  }
  // A push whose own branch is made as the line runs is still held, since nothing of where it lands is typed.
  for (const command of ['git push origin "$BRANCH"', 'git push origin feat/x $EXTRA', 'git push "$REMOTE"']) {
    assert.match(assertHeld(box, repo, command, 'push-default-branch').reason, /Could not be judged: /, command)
  }
})

test('the record of which branch is the default is not rewritten from the command line: `git remote set-head`, `git symbolic-ref` and `git update-ref` on `refs/remotes/<remote>/HEAD` are refused', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { defaultBranch: 'trunk' })

  // What a person can count on: the branch the gates protect is the one the remote names, and an agent cannot point the record at another.
  for (const command of [
    'git remote set-head origin feat/x',
    'git remote set-head origin -d',
    'git remote set-head origin --delete',
    'git remote set-head -d origin',
    'git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/feat/x',
    'git symbolic-ref -m moved refs/remotes/origin/HEAD refs/remotes/origin/feat/x',
    'git symbolic-ref -d refs/remotes/origin/HEAD',
    'git symbolic-ref --delete refs/remotes/origin/HEAD',
    'git update-ref refs/remotes/origin/HEAD refs/heads/feat/x',
    'git update-ref -d refs/remotes/origin/HEAD',
    'git update-ref --no-deref refs/remotes/origin/HEAD HEAD',
    `git -C ${repo} remote set-head origin feat/x`,
    'git remote set-head origin feat/x && git push origin trunk',
  ]) {
    const answer = assertRefused(box, repo, command, 'push-default-branch')
    assert.match(answer.reason, /records as its default/, answer.reason)
  }

  // Asking the remote which branch is its default, and reading the record, run as before.
  for (const command of ['git remote set-head origin --auto', 'git remote set-head origin -a', 'git symbolic-ref refs/remotes/origin/HEAD', 'git symbolic-ref --short refs/remotes/origin/HEAD', 'git symbolic-ref HEAD refs/heads/feat/x', 'git update-ref refs/heads/feat/x HEAD', 'git remote show origin', 'git remote -v']) {
    assertFree(box, repo, command)
  }
})

test('a listed production script is still one when a shell reads it from its input: `bash -s prod < scripts/deploy.sh` and `cat scripts/deploy.sh | sh -s prod` are refused from a branch', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/x', files: DEPLOYS })

  // What a person can count on: handing the script to a shell on its input, not by name, does not get a deploy past them.
  for (const command of [
    'bash -s prod < scripts/deploy.sh',
    'bash -s -- prod < ./scripts/deploy.sh',
    'sh -s prod <scripts/deploy.sh',
    'bash -s prod < "scripts/deploy.sh"',
    `bash -s prod < ${repo}/scripts/deploy.sh`,
    '< scripts/deploy.sh bash -s prod',
    'cd scripts && bash -s prod < deploy.sh',
    'cat scripts/deploy.sh | sh -s prod',
    'cat ./scripts/deploy.sh | bash -s -- prod',
    `cat ${repo}/scripts/deploy.sh | bash -eu -s prod`,
  ]) {
    assertRefused(box, repo, command, 'production-deploy')
  }

  // The same shapes with a script, or words, the repository does not list run.
  for (const command of ['bash -s staging < scripts/deploy.sh', 'bash -s prod < scripts/build.sh', 'bash < scripts/build.sh', 'cat scripts/deploy.sh', 'cat scripts/deploy.sh | grep prod', 'wc -l < scripts/deploy.sh', 'cat note.txt | sh -c "wc -l"', 'sort < note.txt']) {
    assertFree(box, repo, command)
  }
})

test('the default branch stays protected when its remote is taken away: `git remote remove origin` is refused where it would unprotect the branch, and a remote renamed and added again changes nothing', (t) => {
  const box = sandbox(t)
  const { repo, origin } = cloned(box, 'shop', { defaultBranch: 'trunk' })

  // What a person can count on: the record of the default branch does not go away with the remote that holds it.
  for (const command of ['git remote remove origin', 'git remote rm origin', `git -C ${repo} remote remove origin`, `git remote remove origin && git remote add origin ${origin} && git push origin trunk`]) {
    const answer = assertRefused(box, repo, command, 'push-default-branch')
    assert.match(answer.reason, /records as its default/, answer.reason)
  }

  // Renamed, and a new `origin` added with nothing recorded for it: the branch the old name records is still the one protected.
  box.git(repo, 'remote', 'rename', 'origin', 'old')
  box.git(repo, 'remote', 'add', 'origin', origin)
  assertRefused(box, repo, 'git push origin trunk', 'push-default-branch')
  assertRefused(box, repo, 'git push origin HEAD', 'push-default-branch')
  assertHeld(box, repo, 'git reset --hard HEAD~1', 'reset-hard-default-branch')
  assertFree(box, repo, 'git push origin feat/x')

  // Where taking the remote away unprotects nothing, managing remotes runs as before.
  const plain = cloned(box, 'plain').repo
  for (const command of ['git remote remove origin', 'git remote rename origin upstream', `git remote add fork ${origin}`, 'git remote remove fork', 'git remote set-url origin git@example.invalid:o/r.git', 'git remote prune origin', 'git remote update']) {
    assertFree(box, plain, command)
  }
})

test('what the clone remembers of its remote is not forged by hand: `git update-ref`, `git symbolic-ref`, and a `git fetch` or `git push` aimed at `refs/remotes/…` are refused, so an unpushed default branch cannot be made to look level', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { files: DEPLOYS }) // on `main`, one commit ahead of origin

  // As it stands: the deploy is refused because `main` is ahead of `origin/main`, and `git push --all` because it would move `main`.
  assert.match(assertRefused(box, repo, './scripts/deploy.sh prod', 'production-deploy').reason, /`main` is not level with `origin\/main`: 0 behind, 1 ahead/)
  assertRefused(box, repo, 'git push --all origin', 'push-default-branch')

  // What a person can count on: the clone's memory of where origin stands is written by fetching from origin, and by nothing an agent types.
  for (const command of [
    'git update-ref refs/remotes/origin/main HEAD',
    'git update-ref -m forged refs/remotes/origin/main main',
    'git update-ref --no-deref refs/remotes/origin/main HEAD',
    `git -C ${repo} update-ref refs/remotes/origin/main HEAD`,
    'git symbolic-ref refs/remotes/origin/main refs/heads/main',
    'git fetch . main:refs/remotes/origin/main',
    'git fetch . +main:refs/remotes/origin/main',
    `git fetch ${repo} main:refs/remotes/origin/main`,
    'git fetch . refs/heads/*:refs/remotes/origin/*',
    'git push . main:refs/remotes/origin/main',
    'git push . +HEAD:refs/remotes/origin/main',
    'git update-ref refs/remotes/origin/main HEAD && ./scripts/deploy.sh prod',
  ]) {
    const answer = assertRefused(box, repo, command, 'push-default-branch')
    assert.match(answer.reason, /remembers of its remote/, answer.reason)
  }
  // Refs handed to `git update-ref` on its input are not read, so a person decides.
  assert.match(assertHeld(box, repo, 'echo "update refs/remotes/origin/main HEAD" | git update-ref --stdin', 'push-default-branch').reason, /Could not be judged: /)

  // Fetching from the remote itself, and every other use of the same commands, runs.
  for (const command of [
    'git fetch',
    'git fetch origin',
    'git fetch origin main',
    'git fetch origin main:refs/remotes/origin/main',
    'git fetch origin +refs/heads/*:refs/remotes/origin/*',
    'git fetch --all --prune',
    'git fetch origin pull/7/head:pr-7',
    'git update-ref refs/heads/feat/y HEAD',
    'git update-ref -d refs/heads/feat/old',
    'git update-ref -d refs/remotes/origin/feat/gone',
    'git symbolic-ref HEAD',
    'git symbolic-ref refs/remotes/origin/main',
    'git branch -r',
    'git branch -dr origin/feat/gone',
    'git push origin feat/y',
  ]) {
    assertFree(box, repo, command)
  }
})

test('a fetch from the remote itself cannot file one branch under another name: after `git push origin main:side`, `git fetch origin side:refs/remotes/origin/main` is refused, so an unpushed default branch still does not look level', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { files: DEPLOYS }) // on `main`, one commit ahead of origin
  // The unpushed work goes to a side branch of the real remote, which no gate holds.
  assertFree(box, repo, 'git push origin main:side')
  box.git(repo, 'push', '-q', 'origin', 'main:side')

  // What a person can count on: what the clone remembers as origin's `main` is origin's `main`, and no other branch of it.
  for (const command of [
    'git fetch origin side:refs/remotes/origin/main',
    'git fetch origin +side:refs/remotes/origin/main',
    'git fetch origin refs/heads/side:refs/remotes/origin/main',
    'git fetch origin +refs/heads/side:refs/remotes/origin/main',
    'git fetch origin main:refs/remotes/origin/main side:refs/remotes/origin/main',
    'git fetch origin side:refs/remotes/origin/HEAD',
    "git fetch origin 'refs/heads/side/*:refs/remotes/origin/*'",
    "git fetch origin 'refs/tags/*:refs/remotes/origin/*'",
    'git fetch origin "$BRANCH":refs/remotes/origin/main',
    'git pull origin side:refs/remotes/origin/main',
    `git -C ${repo} fetch origin side:refs/remotes/origin/main`,
    'git fetch origin side:refs/remotes/origin/main && ./scripts/deploy.sh prod',
  ]) {
    const answer = assertRefused(box, repo, command, 'push-default-branch')
    assert.match(answer.reason, /remembers of its remote/, answer.reason)
  }

  // Done for real, the forgery is what would have made the deploy run: it is refused before, and would not be after.
  assert.match(assertRefused(box, repo, './scripts/deploy.sh prod', 'production-deploy').reason, /`main` is not level with `origin\/main`: 0 behind, 1 ahead/)
  box.git(repo, 'fetch', '-q', 'origin', 'side:refs/remotes/origin/main')
  assertFree(box, repo, './scripts/deploy.sh prod')

  // A branch fetched under its own name, by any spelling, runs as before.
  for (const command of [
    'git fetch origin',
    'git fetch origin side',
    'git fetch origin main:refs/remotes/origin/main',
    'git fetch origin +main:refs/remotes/origin/main',
    'git fetch origin refs/heads/main:refs/remotes/origin/main',
    'git fetch origin side:refs/remotes/origin/side',
    "git fetch origin '+refs/heads/*:refs/remotes/origin/*'",
    "git fetch origin 'refs/heads/feat/*:refs/remotes/origin/feat/*'",
    'git fetch origin side:side-copy',
    'git fetch origin "$BRANCH"',
    'git pull origin main',
  ]) {
    assertFree(box, repo, command)
  }
})

test('a production command of several words is known by them wherever they stand: `npm "$X" deploy run` is held where `npm run deploy` is listed, and one quoted word is not taken for two, so `npm test "$FILTER"` runs', (t) => {
  const box = sandbox(t)
  const { repo } = cloned(box, 'shop', { branch: 'feat/x', files: DEPLOYS })

  // What a person can count on: a word made when the line runs cannot hide which word of the production command it stands for.
  for (const command of [
    'npm "$X" deploy run',
    'npm $X deploy run',
    'npm "$X" deploy --silent run',
    'npm --prefix . "$X" deploy run',
    'npm "$A" "$B"',
    'npm r$X',
    'npm run "$X"',
    'npm $WORDS',
    'npm test -- $FILTER',
  ]) {
    const answer = assertHeld(box, repo, command, 'production-deploy')
    assert.match(answer.reason, /Could not be judged: .* is made when the line runs and may be `(?:run|deploy)`, which would make this the production command `npm run deploy`/, answer.reason)
  }

  // Typed in full it is refused, whatever else on the line is made when it runs.
  for (const command of ['npm run deploy', 'npm run deploy "$EXTRA"', 'npm "$X" run deploy', 'npm --silent run deploy']) assertRefused(box, repo, command, 'production-deploy')

  // Ordinary work with one word made when the line runs is not held: one quoted word cannot be both `run` and `deploy`.
  for (const command of ['npm test "$FILTER"', 'npm test -- "$FILTER"', 'npm install "$PKG"', 'npm install --save-dev "$PKG"', 'npm "$SCRIPT"', 'npm deploy "$X"', 'npm ci', 'npm run build']) assertFree(box, repo, command)
})
