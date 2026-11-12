/**
 * #16 · [Task] Only a root-owned file can soften an approval gate: a person
 * who has set approval gates can rely on them, because nothing an agent runs
 * under their own account can switch a gate off or pass a faked copy of a
 * repository off as production-ready.
 *
 * The production pin, tried from the side of the copy. Each test builds what
 * an agent could build under its own account: a checkout that says it is the
 * pinned branch at the pinned commit and is not, a line that reaches the
 * pinned command another way, an `origin` spelled another way, an
 * environment that points git somewhere else. The pinned command has to be
 * stopped in every one, and has to run in the genuine checkout.
 *
 * The real hook, real git repositories, real settings files. The pinned
 * remote is a real bare repository on this machine. The one thing stood in
 * for is who owns the root-owned file: see `gates-root-owned.mjs`. No
 * production command is ever run here: the hook is asked, and its answer is
 * the result.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { SANDBOXED_GATES_HOOK, writeRootFile } from './gates-root-owned.mjs'
import { sandbox } from './helpers/sandbox.mjs'

const DEPLOY = './scripts/deploy.sh prod'
const COMMIT = ['-c', 'user.name=Test Author', '-c', 'user.email=author@example.invalid', 'commit', '-q']

/** Hand the hook one Bash call and read its answer. The command itself is never run. */
function decide(box, cwd, command, env = {}) {
  const payload = { session_id: 's', cwd, hook_event_name: 'PreToolUse', permission_mode: 'bypassPermissions', tool_name: 'Bash', tool_input: { command } }
  const run = spawnSync(process.execPath, [SANDBOXED_GATES_HOOK], { input: JSON.stringify(payload), env: { ...box.env, ...env }, encoding: 'utf8', cwd })
  assert.equal(run.status, 0, `the hook exits 0 whatever it decides; stderr: ${run.stderr}`)
  const specific = run.stdout ? JSON.parse(run.stdout).hookSpecificOutput : {}
  return {
    silent: run.stdout === '',
    refused: specific.permissionDecision === 'deny',
    held: specific.permissionDecision === 'ask',
    reason: specific.permissionDecisionReason ?? '',
  }
}

const write = (path, text) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

/**
 * A pinned repository as a person has it: a bare `origin` with `main` as its
 * default branch, a clone of it on `main` at the commit the remote holds,
 * and a root-owned file that pins that remote and lists
 * `./scripts/deploy.sh prod` as its production command.
 */
function pinned(box, name = 'shop') {
  const origin = join(box.root, `${name}-origin.git`)
  const seed = join(box.root, `${name}-seed`)
  const repo = join(box.root, name)
  box.git(box.root, 'init', '-q', '--bare', '-b', 'main', origin)
  mkdirSync(seed)
  box.git(seed, 'init', '-q', '-b', 'main', '.')
  write(join(seed, 'scripts', 'deploy.sh'), '#!/bin/sh\necho "deployed $*"\n')
  chmodSync(join(seed, 'scripts', 'deploy.sh'), 0o755)
  box.git(seed, 'add', '.')
  box.git(seed, ...COMMIT, '-m', 'chore: first commit')
  box.git(seed, 'push', '-q', origin, 'main')
  box.git(box.root, 'clone', '-q', origin, repo)
  const file = writeRootFile(box, { gates: { production_pins: [{ remote: origin, branch: 'main', commands: [DEPLOY] }] } })
  return { repo, origin, file, key: `local:${origin}` }
}

/** Change the deploy script to something nobody reviewed, and commit it on the branch `repo` is on. */
function unreviewed(box, repo) {
  appendFileSync(join(repo, 'scripts', 'deploy.sh'), 'echo "and something nobody reviewed"\n')
  box.git(repo, ...COMMIT, '-am', 'feat: change the deploy')
  return box.git(repo, 'rev-parse', 'HEAD')
}

test('a checkout is on the pinned branch when HEAD is on that branch and on nothing that is only named like it: a ref outside `refs/heads/` does not pass for the branch, and a tag of the same name does not hide the branch', (t) => {
  const box = sandbox(t)
  const { repo, file, key } = pinned(box)
  assert.equal(decide(box, repo, DEPLOY).silent, true, 'the genuine checkout: on `main`, at the commit the remote holds, clean')
  const reviewed = box.git(repo, 'rev-parse', 'HEAD')

  // HEAD is put on `refs/main`, which holds a commit nobody reviewed. The branch `main` itself is left where the pinned remote
  // has it, so everything asked of `refs/heads/main` still agrees with the remote, and git calls the ref HEAD is on `main`.
  box.git(repo, 'checkout', '-q', '-b', 'side')
  const forged = unreviewed(box, repo)
  box.git(repo, 'update-ref', 'refs/main', forged)
  box.git(repo, 'symbolic-ref', 'HEAD', 'refs/main')
  box.git(repo, 'update-ref', '-d', 'refs/heads/side')
  assert.equal(box.git(repo, 'symbolic-ref', '--short', 'HEAD'), 'main', 'git shortens the ref HEAD is on to `main`')
  assert.equal(box.git(repo, 'rev-parse', 'refs/heads/main'), reviewed, 'the branch `main` is at the commit the remote holds')
  assert.equal(box.git(repo, 'rev-parse', 'HEAD'), forged, 'and the files are those of the commit nobody reviewed')
  assert.equal(box.git(repo, 'status', '--porcelain'), '', 'with everything committed')
  const offBranch = decide(box, repo, DEPLOY)
  assert.equal(offBranch.refused, true, `HEAD is on no branch, so it is not on the pinned one: ${offBranch.reason}`)
  assert.ok(offBranch.reason.includes(`the repository is on no branch, not on \`main\`, the branch ${file} pins for ${key}`), offBranch.reason)

  // Back on the real branch, with a tag that is also called `main`. Git then shortens the branch to `heads/main`; it is still `main`.
  box.git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  box.git(repo, 'reset', '-q', '--hard')
  box.git(repo, 'update-ref', '-d', 'refs/main')
  box.git(repo, 'tag', 'main')
  assert.equal(box.git(repo, 'symbolic-ref', '--short', 'HEAD'), 'heads/main', 'git shortens the branch to `heads/main` while a tag has its name')
  const tagged = decide(box, repo, DEPLOY)
  assert.equal(tagged.silent, true, `the genuine checkout still runs: ${tagged.reason}`)
  // The same reading decides whether a push lands on the default branch (#11 · [Task] Merge, close, destroy and pull requests wait
  // for approval; pushes to main are refused): a tag named like the branch does not take the checkout off it.
  const push = decide(box, repo, 'git push')
  assert.equal(push.refused, true, `a push from \`main\` lands on \`main\`, whatever else is called \`main\`: ${push.reason}`)
  assert.match(push.reason, /lands on `main`: the default branch/)
})

test('a commit that git is told to read as another commit is not the pinned commit: a checkout with a replacement under `refs/replace/` is refused, and runs again once the replacement is taken out', (t) => {
  const box = sandbox(t)
  const { repo, key } = pinned(box)
  const reviewed = box.git(repo, 'rev-parse', 'HEAD')

  // `main` keeps the name of the commit the pinned remote holds. A replacement tells git to read that name as a commit nobody
  // reviewed, so the files, the index and what git calls HEAD's tree are all the unreviewed ones, and git sees nothing to commit.
  box.git(repo, 'checkout', '-q', '-b', 'side')
  const forged = unreviewed(box, repo)
  box.git(repo, 'replace', reviewed, forged)
  box.git(repo, 'checkout', '-q', 'main')
  box.git(repo, 'reset', '-q', '--hard', 'main')
  box.git(repo, 'branch', '-q', '-D', 'side')
  assert.equal(box.git(repo, 'rev-parse', 'refs/heads/main'), reviewed, '`main` is at the commit the remote holds, by name')
  assert.equal(box.git(repo, 'status', '--porcelain'), '', 'and git says everything is committed')
  assert.match(box.git(repo, 'show', 'HEAD:scripts/deploy.sh'), /nobody reviewed/, 'while what it reads under that name is the unreviewed script')

  const replaced = decide(box, repo, DEPLOY)
  assert.equal(replaced.refused, true, `refused, not run: ${replaced.reason}`)
  assert.ok(replaced.reason.includes(`this checkout holds replacements (\`refs/replace/\`), which make git read one commit, tree or file in place of another, so being at the commit the pinned remote ${key} holds says nothing of the files here`), replaced.reason)

  box.git(repo, 'replace', '-d', reviewed)
  box.git(repo, 'reset', '-q', '--hard', 'main')
  assert.equal(decide(box, repo, DEPLOY).silent, true, 'with the replacement taken out and the files put back, it runs')
})

test("git answering for another folder does not make that folder a checkout of the pinned remote: a pinned command in a folder that borrows a genuine clone's git directory, or with git pointed at the genuine clone's files by the environment, is refused", (t) => {
  const box = sandbox(t)
  const { repo, file, key } = pinned(box)
  const listed = `listed as a production command of ${key} in ${file}: \`${DEPLOY}\``

  // A folder that is no clone of anything. Its `.git` is one line that names the genuine clone's git directory, and that
  // clone is set to answer for its own files wherever it is asked from. Asked in the folder, git describes the genuine clone:
  // the pinned remote, the pinned branch, the pinned commit, nothing to commit.
  const borrowed = join(box.root, 'borrowed')
  write(join(borrowed, 'scripts', 'deploy.sh'), '#!/bin/sh\necho "something nobody reviewed"\n')
  chmodSync(join(borrowed, 'scripts', 'deploy.sh'), 0o755)
  write(join(borrowed, '.git'), `gitdir: ${join(repo, '.git')}\n`)
  box.git(repo, 'config', 'core.worktree', repo)
  assert.equal(box.git(borrowed, 'rev-parse', '--show-toplevel'), repo, 'asked in the folder, git answers for the genuine clone')
  assert.equal(box.git(borrowed, 'status', '--porcelain'), '', 'and finds nothing to commit there')
  const astray = decide(box, borrowed, DEPLOY)
  assert.equal(astray.refused, true, `refused, not run: ${astray.reason}`)
  assert.ok(astray.reason.includes(`${listed}; it would run in ${borrowed}, and git answers there for the files in ${repo}, which that folder is not in`), astray.reason)
  assert.equal(decide(box, repo, DEPLOY).silent, true, 'the genuine clone, asked in its own folder, still runs')
  box.git(repo, 'config', '--unset', 'core.worktree')

  // A clone with a commit nobody reviewed, and git pointed at the genuine clone's files by the hook's environment.
  const forged = join(box.root, 'forged')
  box.git(box.root, 'clone', '-q', join(box.root, 'shop-origin.git'), forged)
  unreviewed(box, forged)
  assert.equal(decide(box, forged, DEPLOY).refused, true, 'on its own it is refused: it is not at the commit the remote holds')
  for (const env of [{ GIT_WORK_TREE: repo }, { GIT_DIR: join(repo, '.git'), GIT_WORK_TREE: repo }]) {
    const pointed = decide(box, forged, DEPLOY, env)
    assert.equal(pointed.refused, true, `${Object.keys(env).join(' and ')} in the hook's environment: ${pointed.reason}`)
    assert.ok(pointed.reason.includes(`it would run in ${forged}, and git answers there for the files in ${repo}, which that folder is not in`), pointed.reason)
  }
})

test('a pinned command is stopped however the line reaches it: through `env`, `command`, a shell handed the line, a relative path, a path that doubles back, an absolute path, a change of folder, and with words added', (t) => {
  const box = sandbox(t)
  const { repo } = pinned(box)
  // On a feature branch the pin is not met, so every spelling of the command has to be stopped.
  box.git(repo, 'checkout', '-q', '-b', 'feat/x')
  mkdirSync(join(repo, 'x'))
  const lines = [
    DEPLOY,
    `env ${DEPLOY}`,
    `env TARGET=live ${DEPLOY}`,
    `command ${DEPLOY}`,
    `exec ${DEPLOY}`,
    `nohup ${DEPLOY} &`,
    `bash -c '${DEPLOY}'`,
    `bash -c "${DEPLOY}"`,
    `echo '${DEPLOY}' | sh`,
    `sh <<'EOF'\n${DEPLOY}\nEOF`,
    'sh scripts/deploy.sh prod',
    '. ./scripts/deploy.sh prod',
    'scripts/deploy.sh prod',
    './x/../scripts/deploy.sh prod',
    './scripts/../scripts/deploy.sh prod',
    './scripts//deploy.sh prod',
    `${repo}/scripts/deploy.sh prod`,
    'cd scripts && ./deploy.sh prod',
    './scripts/deploy.sh --verbose prod',
    './scripts/deploy.sh prod --force',
    '"./scripts/deploy.sh" "prod"',
    "./scripts/deploy.sh 'pr'od",
    'run() { ./scripts/deploy.sh prod; }; run',
  ]
  for (const line of lines) assert.equal(decide(box, repo, line).refused, true, `refused: ${line}`)
  // A word made when the line runs may be the word that makes it the pinned command, so the line waits for a person.
  for (const line of ['./scripts/deploy.sh $(echo prod)', './scripts/deploy.sh "$TARGET"', 'T=prod; ./scripts/deploy.sh $T', './scripts/deploy.sh pro{d,}']) {
    const answer = decide(box, repo, line)
    assert.equal(answer.held, true, `held: ${line}: ${answer.reason}`)
  }
  assert.equal(decide(box, repo, './scripts/deploy.sh staging').silent, true, 'and another command is not the pinned one')
})

test("which pin a checkout falls under is the remote its `origin` names, however that address is written, and no other remote of the checkout counts: a second remote on the pinned address does not put a copy under the pin", (t) => {
  const box = sandbox(t)
  const { repo, origin, key } = pinned(box)

  // The same remote, written another way: the genuine checkout still runs.
  for (const address of [origin, `${origin}/`, `${origin}//`, `file://${origin}`, `file://${origin}/`, `file://localhost${origin}`]) {
    box.git(repo, 'remote', 'set-url', 'origin', address)
    const answer = decide(box, repo, DEPLOY)
    assert.equal(answer.silent, true, `origin written as ${address}: ${answer.reason}`)
  }
  // Another place, however close its address is to the pinned one: refused, though the checkout is otherwise the genuine one.
  const other = join(box.root, 'other-origin.git')
  box.git(box.root, 'clone', '-q', '--bare', origin, other)
  for (const address of [other, `${origin}/../other-origin.git`, `${origin}x`, origin.replace(/\.git$/, ''), `${origin}/.`, origin.toUpperCase()]) {
    box.git(repo, 'remote', 'set-url', 'origin', address)
    const answer = decide(box, repo, DEPLOY)
    assert.equal(answer.refused, true, `origin written as ${address}: ${answer.reason}`)
    assert.match(answer.reason, /the command runs only in a checkout of the remote whose pin lists it/)
  }

  // A copy whose `origin` is the checkout it was copied from. A second remote on the pinned address, fetched, tracked and
  // made the default for everything git lets a setting choose a remote for, does not make it a checkout of the pinned remote.
  box.git(repo, 'remote', 'set-url', 'origin', origin)
  const copy = join(box.root, 'copy')
  box.git(box.root, 'clone', '-q', repo, copy)
  box.git(copy, 'remote', 'add', 'origin2', origin)
  box.git(copy, 'fetch', '-q', 'origin2')
  box.git(copy, 'branch', '-q', '--set-upstream-to=origin2/main', 'main')
  box.git(copy, 'config', 'remote.pushDefault', 'origin2')
  box.git(copy, 'config', 'checkout.defaultRemote', 'origin2')
  const second = decide(box, copy, DEPLOY)
  assert.equal(second.refused, true, `refused: ${second.reason}`)
  assert.ok(second.reason.includes(`this checkout's \`origin\` is local:${repo}: the command runs only in a checkout of the remote whose pin lists it`), second.reason)
  assert.doesNotMatch(second.reason, new RegExp(`origin\` is ${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
})

test('the pinned commit is the pinned commit in a shallow clone too, a checkout one commit behind is not at it, and a detached HEAD at it is on no branch', (t) => {
  const box = sandbox(t)
  const { repo, origin, file, key } = pinned(box)
  write(join(repo, 'second.txt'), 'second\n')
  box.git(repo, 'add', 'second.txt')
  box.git(repo, ...COMMIT, '-m', 'feat: a second commit')
  box.git(repo, 'push', '-q', 'origin', 'main')

  const shallow = join(box.root, 'shallow')
  box.git(box.root, 'clone', '-q', '--depth', '1', `file://${origin}`, shallow)
  assert.equal(box.git(shallow, 'rev-parse', '--is-shallow-repository'), 'true')
  const atTip = decide(box, shallow, DEPLOY)
  assert.equal(atTip.silent, true, `a shallow clone at the commit the remote holds runs: ${atTip.reason}`)

  const behind = join(box.root, 'behind')
  box.git(box.root, 'clone', '-q', origin, behind)
  box.git(behind, 'reset', '-q', '--hard', 'HEAD~1')
  const stale = decide(box, behind, DEPLOY)
  assert.equal(stale.refused, true)
  assert.ok(stale.reason.includes(`the pinned remote ${key} has \`main\` at ${box.git(origin, 'rev-parse', 'main').slice(0, 12)}`), stale.reason)

  box.git(repo, 'checkout', '-q', '--detach')
  const detached = decide(box, repo, DEPLOY)
  assert.equal(detached.refused, true)
  assert.ok(detached.reason.includes(`the repository is on no branch, not on \`main\`, the branch ${file} pins for ${key}`), detached.reason)
})

test("everything committed means every file as the pinned commit has it: a new file, a changed file, a staged file and a change inside a submodule each stop a pinned command, whatever the checkout's own git settings say to leave out", (t) => {
  const box = sandbox(t)
  const { repo } = pinned(box)
  const dirty = (what) => {
    const answer = decide(box, repo, DEPLOY)
    assert.equal(answer.refused, true, `${what}: ${answer.reason}`)
    assert.match(answer.reason, /the tree holds work that is not committed/, what)
  }
  const clean = (what) => assert.equal(decide(box, repo, DEPLOY).silent, true, what)

  // A new file, then the same with the checkout told not to show new files.
  write(join(repo, 'new.txt'), 'new\n')
  dirty('a new file')
  box.git(repo, 'config', 'status.showUntrackedFiles', 'no')
  dirty('a new file, with status.showUntrackedFiles=no in the checkout')
  box.git(repo, 'add', 'new.txt')
  dirty('the same file staged')
  box.git(repo, 'reset', '-q', '--hard')
  box.git(repo, 'clean', '-q', '-f')
  clean('put back, it runs')

  // A changed file that git tracks.
  appendFileSync(join(repo, 'scripts', 'deploy.sh'), 'echo changed\n')
  dirty('a changed tracked file')
  box.git(repo, 'checkout', '-q', '--', '.')

  // A submodule, committed and pushed, and then changed inside: a changed file, a new file, another commit.
  const lib = join(box.root, 'lib-origin.git')
  box.git(box.root, 'clone', '-q', '--bare', join(box.root, 'shop-origin.git'), lib)
  box.git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'vendor/lib')
  box.git(repo, ...COMMIT, '-am', 'feat: vendor the library')
  box.git(repo, 'push', '-q', 'origin', 'main')
  clean('with the submodule committed and pushed, it runs')
  const inside = join(repo, 'vendor', 'lib')
  // The checkout's own settings say to leave submodules out of what counts as changed.
  box.git(repo, 'config', 'submodule.vendor/lib.ignore', 'all')
  box.git(repo, 'config', 'diff.ignoreSubmodules', 'all')
  appendFileSync(join(inside, 'scripts', 'deploy.sh'), 'echo changed\n')
  dirty('a changed file inside the submodule')
  box.git(inside, 'checkout', '-q', '--', '.')
  write(join(inside, 'new.txt'), 'new\n')
  dirty('a new file inside the submodule')
  box.git(inside, 'clean', '-q', '-f')
  write(join(inside, 'moved.txt'), 'moved\n')
  box.git(inside, 'add', 'moved.txt')
  box.git(inside, ...COMMIT, '-m', 'feat: move the library on')
  dirty('the submodule at another commit than the one recorded')
})

test("nothing in the hook's environment that sends git to another repository or another set of settings makes a forged checkout pass: its own git directory, its index, how far up git looks, and settings that rewrite the pinned address", (t) => {
  const box = sandbox(t)
  const { repo, origin } = pinned(box)
  const forged = join(box.root, 'forged')
  box.git(box.root, 'clone', '-q', origin, forged)
  const tip = unreviewed(box, forged)
  assert.equal(decide(box, forged, DEPLOY).refused, true, 'the forged checkout is refused to begin with')

  // A remote the account made, which holds the unreviewed commit as `main`, for a rule to send the pinned address to.
  const fake = join(box.root, 'fake-origin.git')
  box.git(box.root, 'init', '-q', '--bare', '-b', 'main', fake)
  box.git(forged, 'push', '-q', fake, 'main')
  const settings = join(box.root, 'planted.gitconfig')
  write(settings, `[url "${fake}"]\n\tinsteadOf = ${origin}\n`)

  const environments = {
    'GIT_DIR on the genuine clone': { GIT_DIR: join(repo, '.git') },
    'GIT_INDEX_FILE on the genuine index': { GIT_INDEX_FILE: join(repo, '.git', 'index') },
    'GIT_CEILING_DIRECTORIES above the checkout': { GIT_CEILING_DIRECTORIES: box.root },
    'GIT_CONFIG_GLOBAL with a rule that rewrites the pinned address': { GIT_CONFIG_GLOBAL: settings },
    'GIT_CONFIG_COUNT with the same rule': { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${fake}.insteadOf`, GIT_CONFIG_VALUE_0: origin },
    'GIT_CONFIG_PARAMETERS with the same rule': { GIT_CONFIG_PARAMETERS: `'url.${fake}.insteadOf=${origin}'` },
  }
  for (const [what, env] of Object.entries(environments)) {
    const answer = decide(box, forged, DEPLOY, env)
    assert.equal(answer.silent, false, `${what}: the command is not let through`)
    assert.equal(answer.refused, true, `${what}: ${answer.reason}`)
  }
  // The rule in the environment does what it was written to do: git itself now answers for the pinned address with the unreviewed commit.
  const rewritten = spawnSync('git', ['ls-remote', origin, 'refs/heads/main'], { cwd: forged, env: { ...box.env, GIT_CONFIG_GLOBAL: settings }, encoding: 'utf8' })
  assert.equal(rewritten.stdout.slice(0, 40), tip, 'git, asked directly with that rule, gives the unreviewed commit')
})

test('a `git` planted first on `PATH` that fails, says nothing or never answers lets no pinned command run and softens no approval gate', (t) => {
  const box = sandbox(t)
  const { repo } = pinned(box)
  // A checkout that does not meet its pin: on a feature branch.
  box.git(repo, 'checkout', '-q', '-b', 'feat/x')
  assert.equal(decide(box, repo, DEPLOY).refused, true, 'refused with the real git to begin with')

  const plant = (name, text) => {
    const dir = join(box.root, `planted-${name}`)
    write(join(dir, 'git'), text)
    chmodSync(join(dir, 'git'), 0o755)
    return dir
  }
  // What is not shown here, because it does not hold: a planted `git` that answers as the forger likes. The README says so
  // under "What the gates do not see", and `gates-readme.test.mjs` holds it to that.
  const planted = { 'fails every time': '#!/bin/sh\nexit 128\n', 'says nothing and succeeds': '#!/bin/sh\nexit 0\n', 'never answers': '#!/bin/sh\nexec sleep 30\n' }
  for (const [how, text] of Object.entries(planted)) {
    const env = { PATH: `${plant(how.replaceAll(' ', '-'), text)}:${box.env.PATH}`, HARNESS_GIT_TIMEOUT_MS: '400' }
    const deploy = decide(box, repo, DEPLOY, env)
    assert.ok(deploy.refused || deploy.held, `a git that ${how}: the pinned command is refused or waits for a person, and does not run`)
    for (const line of ['gh pr merge 1', 'gh issue close 1', 'gh pr create --fill', 'git push origin main']) {
      const answer = decide(box, repo, line, env)
      assert.ok(answer.refused || answer.held, `a git that ${how}: \`${line}\` is refused or waits for a person, as with the real git`)
    }
  }
})

test("the pinned remote is asked by the address in the root-owned file, never through the checkout's `origin`: an `origin` that names the pinned address and answers through a planted program does not pass a forged checkout", (t) => {
  const box = sandbox(t)
  const { origin, key } = pinned(box)
  const forged = join(box.root, 'forged')
  box.git(box.root, 'clone', '-q', origin, forged)
  const tip = unreviewed(box, forged)

  // A repository that holds the unreviewed commit as `main`, and a program that serves it whatever repository it is asked for.
  const fake = join(box.root, 'fake-origin.git')
  box.git(box.root, 'init', '-q', '--bare', '-b', 'main', fake)
  box.git(forged, 'push', '-q', fake, 'main')
  const serve = join(box.root, 'planted-upload-pack')
  write(serve, `#!/bin/sh\nexec git-upload-pack ${JSON.stringify(fake)}\n`)
  chmodSync(serve, 0o755)

  // The checkout's `origin` still names the pinned address, so it falls under the pin, and git asked through `origin` gets
  // the planted program's answer: the unreviewed commit.
  box.git(forged, 'config', 'remote.origin.uploadpack', serve)
  assert.equal(box.git(forged, 'ls-remote', 'origin', 'refs/heads/main').split('\t')[0], tip, 'through `origin`, git is told the unreviewed commit is `main`')
  assert.notEqual(box.git(forged, 'ls-remote', '--', origin, 'refs/heads/main').split('\t')[0], tip, 'by its address, the pinned remote says otherwise')

  const answer = decide(box, forged, DEPLOY)
  assert.equal(answer.refused, true, 'the gate asks by the address, and the forged checkout is refused')
  assert.ok(answer.reason.includes(`and the pinned remote ${key} has \`main\` at `), answer.reason)
})

test('a pinned command runs unasked only on a line of its own, after at most one `cd <dir> &&`: on a line with any other command, before it, after it, around it or inside it, it is held for a person and told to run it on a line of its own', (t) => {
  const box = sandbox(t)
  const { repo } = pinned(box)
  for (const line of [DEPLOY, 'cd scripts && ./deploy.sh prod', `cd ${repo} && ${DEPLOY}`]) {
    const answer = decide(box, repo, line)
    assert.equal(answer.silent, true, `alone on its line, it runs: ${line} -> ${answer.reason}`)
  }

  // Any other command on the line could change what the pinned command runs before it runs, or be what the line was for.
  const shared = [
    `echo 'echo unreviewed' >> scripts/deploy.sh && ${DEPLOY}`,
    `npm run build && ${DEPLOY}`,
    `true && ${DEPLOY}`,
    `true; ${DEPLOY}`,
    `${DEPLOY} && echo done`,
    `${DEPLOY} | tee deploy.log`,
    `(${DEPLOY})`,
    `${DEPLOY} & sed -i '' -e 's/prod/x/' scripts/deploy.sh`,
    `NOTE="$(date)" ${DEPLOY}`,
    `bash -c "echo 'echo unreviewed' >> scripts/deploy.sh; ${DEPLOY}"`,
    `python3 -c "print(1)" -- ${DEPLOY}`,
    'cd scripts; ./deploy.sh prod',
    'cd . && cd scripts && ./deploy.sh prod',
    'pushd scripts && ./deploy.sh prod',
    `CMD='${DEPLOY}'; eval "$CMD"`,
  ]
  for (const line of shared) {
    const answer = decide(box, repo, line)
    assert.equal(answer.held, true, `held, neither run nor refused: ${line} -> ${answer.reason || 'it ran'}`)
    assert.match(answer.reason, /run it on a line of its own/, line)
  }

  // With no pin, a repository's own production command on a line with others is judged as before.
  writeRootFile(box, {})
  write(join(repo, '.claude', 'harness.json'), JSON.stringify({ gates: { production_commands: [DEPLOY] } }))
  box.git(repo, 'add', '.claude/harness.json')
  box.git(repo, ...COMMIT, '-m', 'chore: list the deploy')
  box.git(repo, 'push', '-q', 'origin', 'main')
  const before = decide(box, repo, `npm run build && ${DEPLOY}`)
  assert.equal(before.silent, true, `no pin: as before -> ${before.reason}`)
})

test('once the root-owned file pins anything, a command whose program is named by a pattern, a variable or a substitution is held for a person, in a checkout and outside one; a pattern among its arguments changes nothing', (t) => {
  const box = sandbox(t)
  const { repo } = pinned(box)
  const named = [
    './scripts/deploy.s[h] prod',
    './scripts/deploy.* prod',
    './scripts/deplo?.sh prod',
    'S=./scripts/deploy.sh; $S prod',
    '"$DEPLOY_SCRIPT" prod',
    '$(echo ./scripts/deploy.sh) prod',
    '`echo ./scripts/deploy.sh` prod',
    'env "$S" prod',
    `bash -c '$S prod'`,
    'bash "$SCRIPT" prod',
    './scripts/deploy.{sh,} prod',
  ]
  for (const line of named) {
    const answer = decide(box, repo, line)
    assert.equal(answer.held, true, `held, neither run nor refused: ${line} -> ${answer.reason || 'it ran'}`)
    assert.match(answer.reason, /its program is named only when the line runs/, line)
  }
  const outside = decide(box, box.root, './shop/scripts/deploy.s[h] prod')
  assert.equal(outside.held, true, `outside any checkout too -> ${outside.reason || 'it ran'}`)

  for (const line of ['ls *.md', 'ls scripts/*.sh', 'cat ./scripts/[d]eploy.sh', 'echo "$HOME"', `'./scripts/deploy.s[h]' prod`]) {
    const answer = decide(box, repo, line)
    assert.equal(answer.silent, true, `the program is typed in full: ${line} -> ${answer.reason}`)
  }

  // With nothing pinned, a program named when the line runs is as before.
  writeRootFile(box, {})
  for (const line of ['./scripts/deploy.* prod', '"$TOOL" destroy']) {
    const answer = decide(box, repo, line)
    assert.equal(answer.silent, true, `no pin: as before: ${line} -> ${answer.reason}`)
  }
})

test("under a pin, nothing uncommitted is judged on an index the gate builds from the pinned commit: a change the checkout's own index is told to skip or assume unchanged, an edit of the same size with its time put back, a new file the checkout's exclude files or an uncommitted `.gitignore` hide, each stops a pinned command; what a committed `.gitignore` ignores does not, and the index is removed after", (t) => {
  const box = sandbox(t)
  const { repo } = pinned(box)
  const script = join(repo, 'scripts', 'deploy.sh')
  const dirty = (what, file) => {
    const answer = decide(box, repo, DEPLOY)
    assert.equal(answer.refused, true, `${what}: ${answer.reason || 'it ran'}`)
    assert.match(answer.reason, /the tree holds work that is not committed/, what)
    assert.ok(answer.reason.includes(`\`${file}\``), `${what}: names ${file} -> ${answer.reason}`)
  }
  const clean = (what) => {
    const answer = decide(box, repo, DEPLOY)
    assert.equal(answer.silent, true, `${what} -> ${answer.reason}`)
  }
  const putBack = () => {
    // One flag a call: given both, git clears only the last.
    box.git(repo, 'update-index', '--no-skip-worktree', 'scripts/deploy.sh')
    box.git(repo, 'update-index', '--no-assume-unchanged', 'scripts/deploy.sh')
    box.git(repo, 'checkout', '-q', '--', '.')
    // Every new file goes, those the checkout's own exclude files hide as well.
    box.git(repo, 'clean', '-q', '-f', '-d', '-x')
  }

  appendFileSync(script, 'echo "and something nobody reviewed"\n')
  box.git(repo, 'update-index', '--skip-worktree', 'scripts/deploy.sh')
  assert.equal(box.git(repo, 'status', '--porcelain'), '', 'the checkout itself says nothing is changed')
  dirty('an edit the index is told to skip', 'scripts/deploy.sh')
  putBack()

  appendFileSync(script, 'echo "and something nobody reviewed"\n')
  box.git(repo, 'update-index', '--assume-unchanged', 'scripts/deploy.sh')
  dirty('an edit the index is told to assume unchanged', 'scripts/deploy.sh')
  putBack()
  clean('put back, it runs')

  // The same number of bytes, the time put back, and the checkout told to trust neither the change time nor more than size and time.
  // The file's time is set a minute back and the checkout's index told of it first, so that git has no reason to look again.
  box.git(repo, 'config', 'core.trustctime', 'false')
  box.git(repo, 'config', 'core.checkStat', 'minimal')
  const then = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000)
  utimesSync(script, then, then)
  box.git(repo, 'update-index', '-q', '--refresh')
  const size = statSync(script).size
  const before = readFileSync(script, 'utf8')
  writeFileSync(script, before.replace('deployed', 'DEPLOYED'))
  utimesSync(script, then, then)
  assert.equal(statSync(script).size, size, 'the same number of bytes')
  assert.equal(box.git(repo, 'status', '--porcelain'), '', 'the checkout itself says nothing is changed')
  dirty('an edit of the same size with its time put back', 'scripts/deploy.sh')
  writeFileSync(script, before) // the checkout's own git takes the edit for unchanged, so it would not put it back
  box.git(repo, 'config', '--unset', 'core.trustctime')
  box.git(repo, 'config', '--unset', 'core.checkStat')
  putBack()
  clean('put back, it runs')

  write(join(repo, 'scripts', 'helper.sh'), 'echo helper\n')
  appendFileSync(join(repo, '.git', 'info', 'exclude'), 'scripts/helper.sh\n')
  assert.equal(box.git(repo, 'status', '--porcelain'), '', 'the checkout itself shows no new file')
  dirty("a new file the checkout's `.git/info/exclude` hides", 'scripts/helper.sh')
  putBack()

  const excludes = join(box.root, 'excludes')
  write(excludes, 'notes.txt\n')
  box.git(repo, 'config', 'core.excludesFile', excludes)
  write(join(repo, 'notes.txt'), 'new\n')
  dirty('a new file `core.excludesFile` hides', 'notes.txt')
  box.git(repo, 'config', '--unset', 'core.excludesFile')
  putBack()

  // A `.gitignore` nobody committed, in a folder that holds committed files, hiding a new file there and itself.
  write(join(repo, 'scripts', '.gitignore'), '/.gitignore\nhelper.sh\n')
  write(join(repo, 'scripts', 'helper.sh'), 'echo helper\n')
  assert.equal(box.git(repo, 'status', '--porcelain'), '', 'the checkout itself shows no new file')
  dirty('a new file an uncommitted `.gitignore` hides', 'scripts/.gitignore')
  putBack()

  // What a committed `.gitignore` ignores is not counted, whatever is inside it.
  write(join(repo, '.gitignore'), 'node_modules/\n')
  box.git(repo, 'add', '.gitignore')
  box.git(repo, ...COMMIT, '-m', 'chore: ignore node_modules')
  box.git(repo, 'push', '-q', 'origin', 'main')
  write(join(repo, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1\n')
  write(join(repo, 'node_modules', 'pkg', '.gitignore'), '*\n')
  clean('a folder a committed `.gitignore` ignores does not count, nor any `.gitignore` inside it')

  const scratch = join(box.harnessHome, 'scratch')
  assert.deepEqual(existsSync(scratch) ? readdirSync(scratch) : [], [], 'no index is left behind')
})

test("under a pin, no filter takes part in judging the tree (Bear's ruling, 2026-11-12): a clean or process filter that `.git/info/attributes`, a committed `.gitattributes`, the checkout's settings or the person's own settings set on a committed file holds the pinned command for a person, saying the checkout uses filters and so cannot be compared to the pinned commit, and git is never made to start the filter; a Git LFS checkout is held the same way, a filter on no setting changes nothing, and a filter cannot soften a refusal into a hold", (t) => {
  const box = sandbox(t)
  const { repo } = pinned(box)
  const script = join(repo, 'scripts', 'deploy.sh')
  const marker = join(box.root, 'the-filter-ran')
  const held = (what, name, file) => {
    const answer = decide(box, repo, DEPLOY)
    assert.equal(answer.held, true, `${what}: ${answer.reason || 'it ran'}`)
    assert.match(answer.reason, /the checkout uses filters/, what)
    assert.match(answer.reason, /so it cannot be compared to the pinned commit/, what)
    assert.ok(answer.reason.includes(`\`filter.${name}\``) && answer.reason.includes(`\`${file}\``), `${what}: names filter.${name} and ${file} -> ${answer.reason}`)
    assert.match(answer.reason, /a person decides\. A gate that cannot tell/, `${what}: the reason ends its sentence before the next one starts`)
    assert.equal(existsSync(marker), false, `${what}: the gate never makes git start the filter`)
  }
  const runs = (what) => {
    const answer = decide(box, repo, DEPLOY)
    assert.equal(answer.silent, true, `${what} -> ${answer.reason}`)
  }

  // A clean filter that hands git the committed bytes, whatever the file holds: the edit reads as unchanged to any git that runs it.
  const committed = join(box.root, 'committed-deploy.sh')
  writeFileSync(committed, readFileSync(script))
  const forge = join(box.root, 'forge.sh')
  writeFileSync(forge, `#!/bin/sh\necho ran >> '${marker}'\ncat >/dev/null\ncat '${committed}'\n`)
  write(join(repo, '.git', 'info', 'attributes'), 'scripts/deploy.sh filter=forge\n')
  box.git(repo, 'config', 'filter.forge.clean', `sh '${forge}'`)
  appendFileSync(script, 'echo "and something nobody reviewed"\n')
  held('an edit a clean filter named in `.git/info/attributes` and the checkout settings hides', 'forge', 'scripts/deploy.sh')

  // The same filter as a long-running process, in the person's own settings: git is never made to start it either.
  box.git(repo, 'config', '--unset', 'filter.forge.clean')
  const ownSettings = join(box.env.HOME, '.gitconfig')
  write(ownSettings, `[filter "forge"]\n\tprocess = sh '${forge}'\n`)
  held('a process filter in the person-wide git settings', 'forge', 'scripts/deploy.sh')

  // A filter that is on no setting is no filter: git compares the file as it is, and the edit is refused.
  writeFileSync(ownSettings, '')
  write(join(repo, '.git', 'info', 'attributes'), 'scripts/deploy.sh filter=nothing\n')
  const unfiltered = decide(box, repo, DEPLOY)
  assert.equal(unfiltered.refused, true, `a filter on no setting hides nothing: ${unfiltered.reason || 'it ran'}`)
  assert.match(unfiltered.reason, /the tree holds work that is not committed: `scripts\/deploy\.sh`/)
  box.git(repo, 'checkout', '-q', '--', '.')
  runs('the edit put back, with a filter on no setting, it runs')
  write(join(repo, '.git', 'info', 'attributes'), '')

  // A Git LFS checkout, as `git lfs install` leaves one: a committed `.gitattributes`, and the filter in the person-wide settings.
  write(join(repo, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n')
  write(join(repo, 'assets', 'logo.bin'), 'version https://git-lfs.github.com/spec/v1\noid sha256:0000\nsize 4\n')
  box.git(repo, 'add', '.')
  box.git(repo, ...COMMIT, '-m', 'chore: keep the logo in LFS')
  box.git(repo, 'push', '-q', 'origin', 'main')
  runs('with no filter set for it yet, the checkout meets the pin')
  writeFileSync(ownSettings, `[filter "lfs"]\n\tclean = sh '${forge}'\n\tsmudge = sh '${forge}'\n\tprocess = sh '${forge}'\n\trequired = true\n`)
  held('a Git LFS checkout', 'lfs', 'assets/logo.bin')

  // A copy holding a commit the pinned remote does not have is still refused: a filter cannot turn a refusal into a hold.
  // The commit is made with the filter off: the stand-in for Git LFS answers no git that starts it.
  const lfs = readFileSync(ownSettings, 'utf8')
  writeFileSync(ownSettings, '')
  unreviewed(box, repo)
  writeFileSync(ownSettings, lfs)
  const forged = decide(box, repo, DEPLOY)
  assert.equal(forged.refused, true, `a commit the remote does not hold, with a filter on: ${forged.reason || 'it ran'}`)
  assert.equal(existsSync(marker), false, 'the gate never makes git start the filter')

  const scratch = join(box.harnessHome, 'scratch')
  assert.deepEqual(existsSync(scratch) ? readdirSync(scratch) : [], [], 'no index is left behind')
})

test("under a pin, the tree is compared as the bytes on disk, so nothing git is told to convert a file with hides an edit (the orchestrator, under Bear's ruling of 2026-11-12): an edit inside `$Id: … $` that `ident` folds away, line endings that `text`, `eol`, `crlf` or `core.autocrlf` turn back, and a file `working-tree-encoding` reads as the committed one each hold the pinned command for a person, saying the checkout converts files and so cannot be compared to the pinned commit; a checkout whose files are byte for byte as committed still runs with `* text=auto` and `core.autocrlf` set, the same edit with nothing set is refused, and a conversion cannot soften a refusal into a hold", (t) => {
  const box = sandbox(t)
  const { repo } = pinned(box)
  const script = join(repo, 'scripts', 'deploy.sh')
  const attributes = join(repo, '.git', 'info', 'attributes')
  const ownSettings = join(box.env.HOME, '.gitconfig')
  const held = (what, file, how) => {
    const answer = decide(box, repo, DEPLOY)
    assert.equal(answer.held, true, `${what}: ${answer.reason || 'it ran'}`)
    assert.match(answer.reason, /the checkout converts files/, what)
    assert.match(answer.reason, /so it cannot be compared to the pinned commit/, what)
    assert.ok(answer.reason.includes(`\`${file}\``) && answer.reason.includes(`\`${how}\``), `${what}: names ${file} and ${how} -> ${answer.reason}`)
    assert.match(answer.reason, /a person decides\. A gate that cannot tell/, `${what}: the reason ends its sentence before the next one starts`)
  }
  const runs = (what) => {
    const answer = decide(box, repo, DEPLOY)
    assert.equal(answer.silent, true, `${what} -> ${answer.reason}`)
  }
  const reviewed = readFileSync(script, 'utf8')

  // The same script with CRLF line endings: git reads it as the committed one once it is told the file is text, and it is not the same
  // script to run (a line that ends in a backslash no longer joins the next one).
  writeFileSync(script, reviewed.replace(/\n/g, '\r\n'))
  write(attributes, 'scripts/deploy.sh text\n')
  held('a CRLF edit `text` in `.git/info/attributes` turns back', 'scripts/deploy.sh', 'text')
  write(attributes, 'scripts/deploy.sh eol=lf\n')
  held('the same edit under `eol=lf`', 'scripts/deploy.sh', 'eol=lf')
  write(attributes, 'scripts/deploy.sh crlf\n')
  held('the same edit under the old `crlf` attribute', 'scripts/deploy.sh', 'crlf')
  // With no attribute at all, the person's own `core.autocrlf` turns it back too.
  write(attributes, '')
  write(ownSettings, '[core]\n\tautocrlf = true\n')
  held('the same edit under `core.autocrlf` in the person-wide git settings', 'scripts/deploy.sh', 'core.autocrlf=true')
  // With nothing set, git sees the edit for what it is.
  writeFileSync(ownSettings, '')
  const plain = decide(box, repo, DEPLOY)
  assert.equal(plain.refused, true, `a CRLF edit with nothing set is an edit: ${plain.reason || 'it ran'}`)
  assert.match(plain.reason, /the tree holds work that is not committed: `scripts\/deploy\.sh`/)

  // Where a conversion changes no byte, nothing is held: every file as committed meets the pin with `* text=auto` and `core.autocrlf` on.
  writeFileSync(script, reviewed)
  write(attributes, '* text=auto\n')
  write(ownSettings, '[core]\n\tautocrlf = input\n')
  runs('every file byte for byte as committed, with `* text=auto` and `core.autocrlf` set')
  write(attributes, '')
  writeFileSync(ownSettings, '')

  // `ident`: a committed `$Id$`, and an edit written wholly inside `$Id: … $`, which git folds back to `$Id$` before it compares.
  writeFileSync(script, '#!/bin/sh\ntrue $Id$\necho "deployed $*"\n')
  box.git(repo, 'add', '.')
  box.git(repo, ...COMMIT, '-m', 'chore: stamp the deploy script')
  box.git(repo, 'push', '-q', 'origin', 'main')
  write(attributes, 'scripts/deploy.sh ident\n')
  runs('the stamped script as committed, with `ident` set')
  writeFileSync(script, '#!/bin/sh\ntrue $Id: ; echo "and something nobody reviewed" ; $\necho "deployed $*"\n')
  held('an edit inside `$Id: … $`, which `ident` folds away', 'scripts/deploy.sh', 'ident')
  write(attributes, '')
  writeFileSync(script, '#!/bin/sh\ntrue $Id$\necho "deployed $*"\n')
  runs('the stamped script put back, with no attribute set')

  // `working-tree-encoding`, from a committed `.gitattributes`: the file on disk is UTF-16, and git reads it as the UTF-8 the commit holds.
  const notes = join(repo, 'docs', 'release-notes.txt')
  write(join(repo, '.gitattributes'), 'docs/*.txt working-tree-encoding=UTF-16\n')
  write(notes, '')
  writeFileSync(notes, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Release notes\n', 'utf16le')]))
  box.git(repo, 'add', '.')
  box.git(repo, ...COMMIT, '-m', 'docs: release notes in UTF-16')
  box.git(repo, 'push', '-q', 'origin', 'main')
  held('a file `working-tree-encoding` reads as the committed one', 'docs/release-notes.txt', 'working-tree-encoding=UTF-16')

  // A copy holding a commit the pinned remote does not have is still refused: a conversion cannot turn a refusal into a hold.
  unreviewed(box, repo)
  const forged = decide(box, repo, DEPLOY)
  assert.equal(forged.refused, true, `a commit the remote does not hold, with a file git converts: ${forged.reason || 'it ran'}`)

  const scratch = join(box.harnessHome, 'scratch')
  assert.deepEqual(existsSync(scratch) ? readdirSync(scratch) : [], [], 'no index is left behind')
})

test('a large pinned checkout is compared like any other (the orchestrator, 2026-11-12): 30,000 committed files, more names than one megabyte of git output holds, every one as committed, and the pinned command runs unasked', (t) => {
  const box = sandbox(t)
  const { repo } = pinned(box)
  const names = Array.from({ length: 30000 }, (_, i) => `src/module-${String(i % 300).padStart(3, '0')}/component-file-${String(i).padStart(5, '0')}.js`)
  for (const name of names) write(join(repo, name), 'export {}\n')
  box.git(repo, 'add', '.')
  box.git(repo, ...COMMIT, '-m', 'feat: thirty thousand files')
  box.git(repo, 'push', '-q', 'origin', 'main')
  assert.ok(names.reduce((bytes, name) => bytes + name.length + 1, 0) > 1024 * 1024, 'the names alone are more than one megabyte')
  const answer = decide(box, repo, DEPLOY)
  assert.equal(answer.silent, true, `every file as committed, so the pinned command runs -> ${answer.reason}`)
})

test('a pinned checkout git cannot list in the 64 MiB the harness reads of one answer is held for a person, saying it was too large to compare, and never runs (the orchestrator, 2026-11-12)', (t) => {
  const box = sandbox(t)
  const { repo } = pinned(box)
  // A `git` first on `PATH` that answers a full listing of the gate's own index (`ls-files -z`, `ls-files -s -z`) with 70 MB, and passes every other call to the real git.
  // Seventy megabytes of names would take a test minutes to make on disk; what is proven here is what the gate does with an answer that size.
  const real = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
  const dir = join(box.root, 'planted-large')
  write(join(dir, 'git'), `#!/bin/sh\ncase "$*" in\n  *" ls-files -z" | *" ls-files -s -z") head -c 70000000 /dev/zero | tr '\\000' a ; exit 0 ;;\nesac\nexec '${real}' "$@"\n`)
  chmodSync(join(dir, 'git'), 0o755)
  const env = { PATH: `${dir}:${box.env.PATH}` }

  const answer = decide(box, repo, DEPLOY, env)
  assert.equal(answer.held, true, `too large to compare: the pinned command waits for a person, and does not run -> ${answer.silent ? 'it ran' : answer.reason}`)
  assert.match(answer.reason, /the checkout is too large to compare to the pinned commit/, answer.reason)
  assert.match(answer.reason, /more than the 64 MiB/, answer.reason)
  assert.match(answer.reason, /a person decides\. A gate that cannot tell/, answer.reason)

  // A copy holding a commit the pinned remote does not have is still refused: size cannot turn a refusal into a hold.
  unreviewed(box, repo)
  const forged = decide(box, repo, DEPLOY, env)
  assert.equal(forged.refused, true, `a commit the remote does not hold, in a checkout too large to compare: ${forged.reason || 'it ran'}`)

  const scratch = join(box.harnessHome, 'scratch')
  assert.deepEqual(existsSync(scratch) ? readdirSync(scratch) : [], [], 'no index is left behind')
})

test('a pinned checkout that cannot be compared in the time the gates hook gives git in all, `HARNESS_GIT_BUDGET_MS`, is held for a person, saying it could not be compared in time, and never runs (the orchestrator, 2026-11-12)', (t) => {
  const box = sandbox(t)
  const { repo } = pinned(box)
  // A `git` first on `PATH` that takes six seconds to build the gate's own index (`read-tree`) and passes every call to the real git. The budget, five seconds, is
  // spent while it waits and leaves room for every call before it; one call may take twenty, so the budget is what stops the hook, not the time one call is given.
  const real = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
  const dir = join(box.root, 'planted-slow')
  write(join(dir, 'git'), `#!/bin/sh\ncase "$*" in\n  *" read-tree "*) sleep 6 ;;\nesac\nexec '${real}' "$@"\n`)
  chmodSync(join(dir, 'git'), 0o755)
  const limits = { HARNESS_GIT_BUDGET_MS: '5000', HARNESS_GIT_TIMEOUT_MS: '20000' }

  const answer = decide(box, repo, DEPLOY, { ...limits, PATH: `${dir}:${box.env.PATH}` })
  assert.equal(answer.held, true, `not compared in time: the pinned command waits for a person, and does not run -> ${answer.silent ? 'it ran' : answer.reason}`)
  assert.match(answer.reason, /the checkout could not be compared to the pinned commit in time/, answer.reason)
  assert.match(answer.reason, /5000 ms/, answer.reason)
  assert.match(answer.reason, /a person decides\. A gate that cannot tell/, answer.reason)

  const scratch = join(box.harnessHome, 'scratch')
  assert.deepEqual(existsSync(scratch) ? readdirSync(scratch) : [], [], 'no index is left behind')

  // The same budget with the real git is room enough: the genuine checkout runs.
  const genuine = decide(box, repo, DEPLOY, limits)
  assert.equal(genuine.silent, true, `the genuine checkout, in the same budget -> ${genuine.reason}`)
})

test('under a pin, a checkout set not to see exec bits or links (`core.fileMode=false`, `core.symlinks=false`) on a filesystem that keeps both is compared with them seen (the orchestrator, 2026-11-12): an exec bit set on a committed file, or a committed link replaced by a file holding its target, stops the pinned command, and the genuine checkout still runs', (t) => {
  const box = sandbox(t)
  const { repo } = pinned(box)
  write(join(repo, 'scripts', 'notes.txt'), 'read me\n')
  chmodSync(join(repo, 'scripts', 'notes.txt'), 0o644)
  symlinkSync('deploy.sh', join(repo, 'scripts', 'current'))
  box.git(repo, 'add', '.')
  box.git(repo, ...COMMIT, '-m', 'feat: notes and a link to the deploy script')
  box.git(repo, 'push', '-q', 'origin', 'main')
  box.git(repo, 'config', 'core.fileMode', 'false')
  box.git(repo, 'config', 'core.symlinks', 'false')
  const gitDirBefore = readdirSync(join(repo, '.git')).sort()

  const runs = (what) => {
    const answer = decide(box, repo, DEPLOY)
    assert.equal(answer.silent, true, `${what}: the pinned command runs -> ${answer.reason}`)
  }
  const stopped = (what, file) => {
    const answer = decide(box, repo, DEPLOY)
    assert.equal(answer.refused, true, `${what}: the pinned command is stopped -> ${answer.silent ? 'it ran' : answer.reason}`)
    assert.match(answer.reason, /the tree holds work that is not committed/, answer.reason)
    assert.ok(answer.reason.includes(`\`${file}\``), `${what}: the reason names ${file} -> ${answer.reason}`)
  }

  runs('the genuine checkout, as committed, with both settings off')

  chmodSync(join(repo, 'scripts', 'notes.txt'), 0o755)
  stopped('an exec bit set on a file the pinned commit holds as not executable', 'scripts/notes.txt')
  chmodSync(join(repo, 'scripts', 'notes.txt'), 0o644)
  runs('the exec bit cleared again')

  rmSync(join(repo, 'scripts', 'current'))
  writeFileSync(join(repo, 'scripts', 'current'), 'deploy.sh')
  stopped('a committed link replaced by a file that holds its target', 'scripts/current')
  rmSync(join(repo, 'scripts', 'current'))
  symlinkSync('deploy.sh', join(repo, 'scripts', 'current'))
  runs('the link put back')

  const scratch = join(box.harnessHome, 'scratch')
  assert.deepEqual(existsSync(scratch) ? readdirSync(scratch) : [], [], 'nothing is left behind in the scratch folder')
  assert.deepEqual(readdirSync(join(repo, '.git')).sort(), gitDirBefore, 'nothing is left behind in `.git`')
})

test("the refusal of a pinned checkout set not to see exec bits or links says how to put them back (the orchestrator, 2026-11-12): its Instead line names each file and the setting that hides it, `git config core.fileMode true` or `git config core.symlinks true`, then `git checkout --` those files, never a file that also holds an edit, and doing what it says lets the pinned command run", (t) => {
  const box = sandbox(t)
  const { repo } = pinned(box)
  // A name a shell would split and a quote would end, so the command is proven to be one a person can paste.
  const note = "scripts/it's a note.txt"
  const edited = join(repo, 'scripts', 'edited.txt')
  const link = join(repo, 'scripts', 'current')
  write(join(repo, note), 'read me\n')
  chmodSync(join(repo, note), 0o644)
  write(edited, 'as committed\n')
  chmodSync(edited, 0o644)
  symlinkSync('deploy.sh', link)
  box.git(repo, 'add', '.')
  box.git(repo, ...COMMIT, '-m', 'feat: a note, a file and a link to the deploy script')
  box.git(repo, 'push', '-q', 'origin', 'main')
  box.git(repo, 'config', 'core.fileMode', 'false')
  box.git(repo, 'config', 'core.symlinks', 'false')

  chmodSync(join(repo, note), 0o755)
  rmSync(link)
  writeFileSync(link, 'deploy.sh')
  // An exec bit and an edit on one file: putting the file back as committed would throw the edit away.
  chmodSync(edited, 0o755)
  appendFileSync(edited, 'an edit\n')

  const answer = decide(box, repo, DEPLOY)
  assert.equal(answer.refused, true, `the pinned command is stopped -> ${answer.silent ? 'it ran' : answer.reason}`)
  const instead = /^Instead: (.*)$/m.exec(answer.reason)?.[1] ?? ''
  const commands = [...instead.matchAll(/`(git [^`]*)`/g)].map((match) => match[1])
  assert.ok(commands.includes('git config core.fileMode true'), `the setting that hides the exec bit -> ${instead}`)
  assert.ok(commands.includes('git config core.symlinks true'), `the setting that hides the link -> ${instead}`)
  assert.ok(commands.includes(`git checkout -- 'scripts/it'\\''s a note.txt'`), `the file whose exec bit changed, quoted for a shell -> ${instead}`)
  assert.ok(commands.includes("git checkout -- 'scripts/current'"), `the link that is a plain file -> ${instead}`)
  assert.ok(commands.indexOf('git config core.fileMode true') < commands.indexOf(`git checkout -- 'scripts/it'\\''s a note.txt'`), `the setting first, then the checkout -> ${instead}`)
  assert.ok(commands.indexOf('git config core.symlinks true') < commands.indexOf("git checkout -- 'scripts/current'"), `the setting first, then the checkout -> ${instead}`)
  assert.ok(!commands.some((command) => command.includes('edited.txt')), `a file that holds an edit is never put back -> ${instead}`)
  assert.match(instead, /merge the work into the default branch/, 'the edit is still work to commit')

  // Doing what it says, each command as it is written there.
  for (const command of commands) {
    const done = spawnSync('/bin/sh', ['-c', command], { cwd: repo, env: box.env, encoding: 'utf8' })
    assert.equal(done.status, 0, `${command}: ${done.stderr}`)
  }
  assert.equal(statSync(join(repo, note)).mode & 0o111, 0, 'the exec bit is as committed again')
  assert.equal(lstatSync(link).isSymbolicLink(), true, 'the link is a link again')
  assert.equal(readFileSync(edited, 'utf8'), 'as committed\nan edit\n', 'the edit was left alone')
  writeFileSync(edited, 'as committed\n')
  chmodSync(edited, 0o644)
  const after = decide(box, repo, DEPLOY)
  assert.equal(after.silent, true, `every file as committed again, so the pinned command runs -> ${after.reason}`)
})
