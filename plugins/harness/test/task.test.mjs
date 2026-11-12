/**
 * #7 · [Task] Every finished task leaves a receipt of how it was produced.
 *
 * Which task a branch names, and the file a task is filed in. These are the
 * rows of the table in the README, so a person reading it can trust it.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileSafe, issueFromBranch, taskFor } from '../lib/task.mjs'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { callTool, recordState } from './helpers/state-server.mjs'

test('a branch names an issue only where the number comes right after a work prefix, so a date or a team number in a branch name is never taken for one', () => {
  const rows = [
    // The number opens the part right after a work prefix.
    ['feat/7-receipt', 7],
    ['fix/121-backup-off-compose', 121],
    ['chore/15-bump-node', 15],
    ['docs/3-readme', 3],
    ['test/44-flaky-suite', 44],
    ['feat/7', 7],
    ['feat/7_receipt', 7],
    ['feat/7/second-part', 7],
    // `wt/` is a work prefix too: the branch of a worktree names its issue (ruled 2026-11-11).
    ['wt/7-fix', 7],
    ['wt/7-receipt', 7],
    // A number anywhere else is not an issue.
    ['release/2026-11', null],
    ['wt-7-fix', null],
    ['42-broken-total', null],
    ['team/12/tidy-up', null],
    ['fix/billing/12-tidy-up', null],
    ['feature/7-receipt', null],
    ['Feat/7-receipt', null],
    ['feat/7a-receipt', null],
    ['chore/tidy-docs', null],
    ['feat/F013-openapi-spec', null],
    ['feat/FND-web-stack', null],
    ['gsd/phase-3-auth', null],
    ['chore/node22', null],
    ['main', null],
  ]
  for (const [branch, issue] of rows) assert.equal(issueFromBranch(branch), issue, branch)
})

test('the work prefixes are one list: the conventional-commit types and wt for the branch of a worktree, each naming an issue the same way', async () => {
  const { WORK_PREFIXES } = await import('../lib/task.mjs')
  assert.ok(Array.isArray(WORK_PREFIXES), 'the list is exported from the one place it is kept')
  assert.deepEqual([...WORK_PREFIXES].sort(), ['build', 'chore', 'ci', 'docs', 'feat', 'fix', 'perf', 'refactor', 'revert', 'style', 'test', 'wt'])
  for (const prefix of WORK_PREFIXES) {
    assert.equal(issueFromBranch(`${prefix}/5-something`), 5, `${prefix}/ is a work prefix`)
    assert.equal(issueFromBranch(`${prefix}-5-something`), null, `${prefix} without the slash is not`)
    assert.equal(issueFromBranch(`x${prefix}/5-something`), null, `a longer word that ends in ${prefix} is not`)
  }
})

test('work is filed under the issue number, else the branch name', () => {
  // Every task says whether it is a feature (ruled 2026-11-11): these three are not.
  assert.deepEqual(taskFor({ branch: 'feat/7-receipt', head: 'a'.repeat(40) }), { key: '7', issue: 7, feature: null, branch: 'feat/7-receipt' })
  assert.deepEqual(taskFor({ branch: 'chore/tidy-docs', head: 'a'.repeat(40) }), { key: 'chore/tidy-docs', issue: null, feature: null, branch: 'chore/tidy-docs' })
  assert.deepEqual(taskFor({ branch: 'feat/9-first', head: null }), { key: '9', issue: 9, feature: null, branch: 'feat/9-first' }, 'a branch with no commit yet still names its issue')
})

test('a branch named for a feature number is filed under that number, as a feature and not as an issue', async () => {
  // Ruling of 2026-11-11: `feat/F013-openapi-spec` names a Feature, not an
  // issue. It is filed under the key `F013`, with no issue.
  const { featureFromBranch } = await import('../lib/task.mjs')
  assert.equal(typeof featureFromBranch, 'function')
  const rows = [
    // An F and digits, right after a work prefix.
    ['feat/F013-openapi-spec', 'F013'],
    ['fix/F013-typo', 'F013'],
    ['wt/F2', 'F2'],
    ['docs/F013_notes', 'F013'],
    ['feat/F013/second-part', 'F013'],
    // Anything else names no feature.
    ['feat/FND-web-stack', null],
    ['feat/f013-openapi-spec', null],
    ['feat/F013a-openapi', null],
    ['feat/F-13', null],
    ['feat/F', null],
    ['F013-openapi-spec', null],
    ['feature/F013-openapi-spec', null],
    ['release/F013', null],
    ['feat/openapi-F013', null],
    ['feat/7-receipt', null],
    ['main', null],
  ]
  for (const [branch, feature] of rows) assert.equal(featureFromBranch(branch), feature, branch)

  assert.deepEqual(taskFor({ branch: 'feat/F013-openapi-spec', head: null }), { key: 'F013', issue: null, feature: 'F013', branch: 'feat/F013-openapi-spec' })
  assert.equal(issueFromBranch('feat/F013-openapi-spec'), null, 'a feature number is not an issue number')
  assert.equal(taskFor({ branch: 'feat/FND-web-stack', head: null }).key, 'feat/FND-web-stack', 'a branch that names neither is still filed under its name')
})

test('a task name becomes one file name that cannot collide with another task or leave its folder', () => {
  assert.equal(fileSafe('7'), '7')
  assert.equal(fileSafe('chore/tidy-docs'), 'chore%2Ftidy-docs')
  assert.notEqual(fileSafe('feat/x'), fileSafe('feat-x'))
  assert.equal(fileSafe('..'), '%2E%2E')
  assert.equal(fileSafe('../../etc'), '..%2F..%2Fetc')
  for (const name of ['chore/tidy-docs', 'a b', 'ü/ñ', 'x*y', '..']) assert.equal(decodeURIComponent(fileSafe(name)), name, `${name} can be read back`)
  for (const name of ['chore/tidy-docs', '../../etc', 'a\\b']) assert.ok(!fileSafe(name).includes('/'), `${name} holds no path separator once encoded`)
})

test('a name too long for one file name is shortened without two names ever sharing a file', () => {
  const long = `chore/${'a'.repeat(300)}`
  const sibling = `${long}b`
  for (const name of [long, sibling, '日'.repeat(60)]) {
    assert.ok(Buffer.byteLength(`${fileSafe(name)}.json.99999.tmp`) <= 255, 'the file, and the lock and temporary file beside it, fit in a file name')
    assert.ok(!fileSafe(name).includes('/'))
    assert.equal(fileSafe(name), fileSafe(name), 'the same name always gives the same file')
  }
  assert.notEqual(fileSafe(long), fileSafe(sibling), 'two long names that start alike are still two files')
  assert.ok(fileSafe(long).startsWith('chore%2Faaaa'), 'the start of the name can still be read')

  // A name that fits is left exactly as it was, and no shortened name can be mistaken for one.
  const fits = `chore/${'a'.repeat(150)}`
  assert.equal(decodeURIComponent(fileSafe(fits)), fits)
  assert.throws(() => decodeURIComponent(fileSafe(long)), URIError, 'a shortened name is not the encoding of any other name')
})

test('an owner and a name give a folder each, a repository with no remote the one folder named for it, and no name gives a folder that climbs out or is a task\'s file', async () => {
  const { repoFolders } = await import('../lib/task.mjs')
  const { receiptPath } = await import('../lib/receipt.mjs')
  const { statePath } = await import('../lib/state.mjs')
  assert.equal(typeof repoFolders, 'function', 'receipts and state ask one place where a repository is filed')

  assert.deepEqual(repoFolders('acme/shop'), ['acme', 'shop'])
  assert.deepEqual(repoFolders('shop'), ['shop'])
  assert.equal(receiptPath('/home', 'acme/shop', '7'), '/home/receipts/acme/shop/7.json')
  assert.equal(receiptPath('/home', 'shop', '7'), '/home/receipts/shop/7.json')
  assert.equal(statePath('/home', 'acme/shop', '10'), '/home/state/acme/shop/10.json', 'the state is filed the same way as the receipt')
  assert.equal(statePath('/home', 'shop', '10'), '/home/state/shop/10.json')

  // A name never gives more than three folders (host, owner, name: ruled 2026-11-11), and none of them can climb out.
  for (const name of ['a/b/c', '../../../etc/passwd', '..', '.', '/absolute', 'trailing/', 'a//b', '~/home', 'a\\b', 'x; rm -rf ~', 'nul\0byte']) {
    const folders = repoFolders(name)
    assert.ok(folders.length >= 1 && folders.length <= 3, `${JSON.stringify(name)} is one to three folders`)
    for (const folder of folders) assert.ok(folder && folder !== '.' && folder !== '..' && !/[/\\\0]/.test(folder), `${JSON.stringify(folder)} is one plain folder name`)
  }
  assert.deepEqual(repoFolders('a/b/c'), ['a', 'b', 'c'], 'three names are the host, the owner and the name')

  // A folder is never the file of a task. Without this, the repository
  // `acme/7.json` and task 7 of a repository with no remote in a folder
  // called `acme` would both want `receipts/acme/7.json`.
  assert.deepEqual(repoFolders('acme/7.json'), ['acme', '7%2Ejson'])
  assert.deepEqual(repoFolders('notes.json'), ['notes%2Ejson'])
  assert.notEqual(receiptPath('/home', 'acme/7.json', 'x').split('/').slice(0, 5).join('/'), receiptPath('/home', 'acme', '7'))
  for (const name of ['acme/7.json', 'acme/7.json.lock', 'notes.JSON']) {
    const folder = repoFolders(name).at(-1)
    assert.doesNotMatch(folder, /\.json/i, `${folder} cannot be a task's file, its lock or its temporary file`)
    assert.equal(decodeURIComponent(folder), name.split('/').pop(), 'and the name can still be read back')
  }
})

test('a repository with a remote is filed under its host, then its owner, then its name, so one owner and name on two GitHub hosts never share a file', async () => {
  // Ruling of 2026-11-11: the host is part of the key,
  // `<HARNESS_HOME>/receipts/<host>/<owner>/<repo>/<task>.json`, and the same for `state/`.
  const { repoFolders } = await import('../lib/task.mjs')
  const { receiptPath } = await import('../lib/receipt.mjs')
  const { statePath } = await import('../lib/state.mjs')

  assert.deepEqual(repoFolders('github.com/acme/shop'), ['github.com', 'acme', 'shop'])
  assert.deepEqual(repoFolders('github.ibm.com/acme/shop'), ['github.ibm.com', 'acme', 'shop'])
  assert.equal(receiptPath('/home', 'github.com/acme/shop', '7'), '/home/receipts/github.com/acme/shop/7.json')
  assert.equal(receiptPath('/home', 'github.ibm.com/acme/shop', '7'), '/home/receipts/github.ibm.com/acme/shop/7.json')
  assert.equal(statePath('/home', 'github.com/acme/shop', '10'), '/home/state/github.com/acme/shop/10.json', 'the state is filed the same way as the receipt')

  // Without a host: owner and name alone, for work whose host nothing told; and one folder for a repository with no remote.
  assert.deepEqual(repoFolders('acme/shop'), ['acme', 'shop'])
  assert.deepEqual(repoFolders('shop'), ['shop'])

  // A name never gives more than three folders, and none of them can climb out or be a task's file.
  for (const name of ['a/b/c/d', 'a/b/c/d/e', '../../../etc/passwd', 'github.com/../..', 'host/acme/7.json', '..//..//..', 'h/o/r/']) {
    const folders = repoFolders(name)
    assert.ok(folders.length >= 1 && folders.length <= 3, `${JSON.stringify(name)} is one to three folders`)
    for (const folder of folders) assert.ok(folder && folder !== '.' && folder !== '..' && !/[/\\\0]/.test(folder) && !/\.json/i.test(folder), `${JSON.stringify(folder)} is one plain folder name`)
  }
  assert.deepEqual(repoFolders('a/b/c/d'), ['a', 'b%2Fc', 'd'], 'the first part is the host, the last the name, and what is between them the owner')
})

test('the host of a repository is read from its origin remote, without the user name, the password or the port', async () => {
  const { remoteOf } = await import('../lib/git.mjs')
  assert.equal(typeof remoteOf, 'function')
  const shop = (host) => ({ host, slug: 'acme/shop' })
  const rows = [
    ['https://github.com/acme/shop.git', shop('github.com')],
    ['https://github.com/acme/shop', shop('github.com')],
    ['https://github.com/acme/shop/', shop('github.com')],
    ['git@github.com:acme/shop.git', shop('github.com')],
    ['ssh://git@github.ibm.com/acme/shop.git', shop('github.ibm.com')],
    ['ssh://git@github.ibm.com:2222/acme/shop.git', shop('github.ibm.com')],
    ['https://GitHub.com/acme/shop.git', shop('github.com')],
    // A token in the remote is never part of the host.
    ['https://x-access-token:s3cr3t-token@github.com/acme/shop.git', shop('github.com')],
    ['https://someone@github.com:443/acme/shop.git', shop('github.com')],
    ['https://gitlab.example/group/sub/shop.git', { host: 'gitlab.example', slug: 'sub/shop' }],
    // No host, so no remote to file under.
    ['/srv/git/shop.git', null],
    ['file:///srv/git/shop.git', null],
    ['../shop.git', null],
    ['https://github.com/shop', null],
    ['', null],
    [null, null],
  ]
  for (const [url, expected] of rows) assert.deepEqual(remoteOf(url), expected, String(url))
})

test('on a detached HEAD nothing names the task, so asking for one is refused with the reason instead of filing under a commit', async () => {
  const { NoTask } = await import('../lib/task.mjs')
  assert.equal(typeof NoTask, 'function', 'the refusal can be told from any other failure')
  for (const head of ['16353efda02b9c1d'.padEnd(40, '0'), null]) {
    assert.throws(
      () => taskFor({ branch: null, head }),
      (error) => error instanceof NoTask && /HEAD is on no branch/.test(error.message) && /HARNESS-TASK/.test(error.message) && !/detached-/.test(error.message),
    )
  }
})

test('on a detached HEAD no state is recorded for a task and none is handed to a new session', (t) => {
  // What the state code of #10 · [Task] A new session inherits the state of
  // the task, not a retelling (a person who opens a new session on a task in
  // progress finds the agent already knows the step, decisions, failures and
  // pending approvals) does once a detached HEAD names no task. Its tool
  // and its hook are run as they are; neither is changed for this. An agent
  // records through the tool (ruling 1 of 2026-11-11 removed the command's
  // recording subcommands), and a session that starts on a detached HEAD is
  // told in one sentence why nothing is kept (ruling 6), not left to find it
  // in the log.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  const stateHook = join(PLUGIN_ROOT, 'hooks', 'state.mjs')
  const run = (script, options) => spawnSync(process.execPath, script, { cwd: repo, env: box.env, encoding: 'utf8', ...options })

  recordState(box, repo, 'decision', 'Recorded on the branch')
  assert.deepEqual(box.files(), ['state/shop/10.json'])
  const before = readFileSync(join(box.harnessHome, 'state/shop/10.json'), 'utf8')
  box.git(repo, 'checkout', '-q', '--detach')

  const recorded = callTool(box, repo, 'record', { kind: 'decision', text: 'Recorded on no branch' })
  assert.equal(recorded.isError, true, 'the agent is not told its entry was recorded')
  assert.match(recorded.text, /HEAD is on no branch/)
  assert.deepEqual(box.files(), ['state/shop/10.json'], 'no state file is made for a commit')
  assert.equal(readFileSync(join(box.harnessHome, 'state/shop/10.json'), 'utf8'), before, 'and the state of the branch it left is untouched')

  const payload = { session_id: 'a-session', transcript_path: join(box.projects, 'none.jsonl'), cwd: repo, hook_event_name: 'SessionStart', source: 'startup' }
  const started = run([stateHook], { input: JSON.stringify(payload) })
  assert.equal(started.status, 0, 'the session still starts')
  const context = JSON.parse(started.stdout).hookSpecificOutput.additionalContext
  assert.match(context, /^HEAD is on no branch/, 'and is told in one sentence why nothing is kept')
  assert.ok(!context.includes('Recorded on the branch'), 'and is handed no state')
  assert.deepEqual(box.files(), ['state/shop/10.json'], 'nothing went wrong, so nothing is logged')
})

test('the HARNESS-TASK line is read from the first line of a prompt or brief, in two forms: an issue, or a branch for work with no issue', async () => {
  const { parseTaskLine } = await import('../lib/task.mjs')
  assert.equal(typeof parseTaskLine, 'function')
  const rows = [
    ['HARNESS-TASK acme/tools#7', { repo: 'acme/tools', issue: 7 }],
    ['HARNESS-TASK acme/tools#7\n\nThe brief goes on.', { repo: 'acme/tools', issue: 7 }],
    ['\n  HARNESS-TASK acme/tools#7  \nmore', { repo: 'acme/tools', issue: 7 }],
    ['`HARNESS-TASK acme/tools#7`', { repo: 'acme/tools', issue: 7 }],
    ['**HARNESS-TASK acme/tools#7**', { repo: 'acme/tools', issue: 7 }],
    ['HARNESS-TASK tools#7', { repo: 'tools', issue: 7 }],
    ['HARNESS-TASK my.org/my_repo-2#123456', { repo: 'my.org/my_repo-2', issue: 123456 }],
    ['HARNESS-TASK acme/tools@chore/tidy-docs', { repo: 'acme/tools', branch: 'chore/tidy-docs' }],
    ['HARNESS-TASK tools@release/2026-11', { repo: 'tools', branch: 'release/2026-11' }],
    // Not a task line at all.
    ['Build the fix.', null],
    ['Build it.\nHARNESS-TASK acme/tools#7', null],
    ['The line is HARNESS-TASK acme/tools#7', null],
    ['HARNESS-TASKS acme/tools#7', null],
    ['', null],
    [null, null],
    // A task line that is not in either form.
    ['HARNESS-TASK', { malformed: 'HARNESS-TASK' }],
    ['HARNESS-TASK tools 7', { malformed: 'HARNESS-TASK tools 7' }],
    ['HARNESS-TASK acme/tools#0', { malformed: 'HARNESS-TASK acme/tools#0' }],
    ['HARNESS-TASK acme/tools#7 and more', { malformed: 'HARNESS-TASK acme/tools#7 and more' }],
    // Three names are host, owner and name (ruled 2026-11-11); four are no form.
    ['HARNESS-TASK acme/tools/extra#7', { host: 'acme', repo: 'tools/extra', issue: 7 }],
    ['HARNESS-TASK a/acme/tools/extra#7', { malformed: 'HARNESS-TASK a/acme/tools/extra#7' }],
    ['HARNESS-TASK ../..#7', { malformed: 'HARNESS-TASK ../..#7' }],
    ['HARNESS-TASK acme/tools@', { malformed: 'HARNESS-TASK acme/tools@' }],
    ['HARNESS-TASK acme/tools@-x', { malformed: 'HARNESS-TASK acme/tools@-x' }],
  ]
  for (const [text, expected] of rows) assert.deepEqual(parseTaskLine(text), expected, JSON.stringify(text))
  assert.equal(parseTaskLine(`HARNESS-TASK ${'x'.repeat(5000)}`).malformed.length <= 201, true, 'a line that is not in the form is quoted in the log at a length a person can read')
})

test('a HARNESS-TASK line may name the host in front of the owner, for a repository the agent is not in', async () => {
  // Ruling of 2026-11-11: lines keep the `owner/repo` form, and an optional
  // `host/owner/repo` form names the host for the rest.
  const { parseTaskLine } = await import('../lib/task.mjs')
  const rows = [
    ['HARNESS-TASK github.com/acme/tools#7', { host: 'github.com', repo: 'acme/tools', issue: 7 }],
    ['HARNESS-TASK github.ibm.com/acme/tools#7', { host: 'github.ibm.com', repo: 'acme/tools', issue: 7 }],
    ['HARNESS-TASK GitHub.IBM.com/Acme/Tools#7', { host: 'github.ibm.com', repo: 'Acme/Tools', issue: 7 }],
    ['`HARNESS-TASK github.com/acme/tools@chore/tidy-docs`', { host: 'github.com', repo: 'acme/tools', branch: 'chore/tidy-docs' }],
    // Without a host the line says nothing about one.
    ['HARNESS-TASK acme/tools#7', { repo: 'acme/tools', issue: 7 }],
    ['HARNESS-TASK tools#7', { repo: 'tools', issue: 7 }],
    // More than host, owner and name is not a form.
    ['HARNESS-TASK a/github.com/acme/tools#7', { malformed: 'HARNESS-TASK a/github.com/acme/tools#7' }],
    ['HARNESS-TASK github.com//tools#7', { malformed: 'HARNESS-TASK github.com//tools#7' }],
    ['HARNESS-TASK https://github.com/acme/tools#7', { malformed: 'HARNESS-TASK https://github.com/acme/tools#7' }],
  ]
  for (const [text, expected] of rows) assert.deepEqual(parseTaskLine(text), expected, JSON.stringify(text))
})

test('a name that is not text still becomes one file name of its own, so no branch or task name can stop a receipt from being written', async () => {
  // A lone surrogate cannot be percent-encoded: the encoding throws. A name
  // that reaches the file name from a transcript (a branch a command line
  // names) must never be able to stop the hook, which files every agent of a
  // session in one run.
  const { repoFolders } = await import('../lib/task.mjs')
  const { receiptPath } = await import('../lib/receipt.mjs')
  const lone = 'feat/x\ud800y'

  let safe
  assert.doesNotThrow(() => (safe = fileSafe(lone)), 'the name is made into a file name instead of an error')
  assert.ok(safe && !/[/\\\0]/.test(safe) && safe !== '.' && safe !== '..' && safe.length <= 200, `${JSON.stringify(safe)} is one plain file name`)
  assert.ok(Buffer.from(safe, 'utf8').toString('utf8') === safe && !/[\uD800-\uDFFF]/u.test(safe), 'and it is text a file system can hold')
  assert.equal(fileSafe(lone), safe, 'the same name gives the same file every time')

  // Two different names never share a file: not two that differ only in what is not text, and not the nearest text.
  const others = ['feat/x\ud801y', 'feat/x\udc00y', 'feat/x�y', 'feat/xy', 'feat/x\ud800\ud800y']
  assert.equal(new Set([lone, ...others].map(fileSafe)).size, others.length + 1)
  assert.equal(fileSafe('feat/x😀y'), encodeURIComponent('feat/x😀y'), 'a surrogate pair is text, and is encoded as it always was')

  assert.doesNotThrow(() => repoFolders('acme/to\ud800ols'), 'a repository name is made into folders the same way')
  assert.doesNotThrow(() => receiptPath('/home', 'acme/to\ud800ols', lone))
})
