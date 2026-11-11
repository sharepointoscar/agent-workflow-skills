/**
 * #7 · [Task] Every finished task leaves a receipt of how it was produced.
 *
 * Which task a branch names, and the file a task is filed in. These are the
 * rows of the table in the README, so a person reading it can trust it.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileSafe, issueFromBranch, taskFor } from '../lib/task.mjs'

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
    // A number anywhere else is not an issue.
    ['release/2026-11', null],
    ['wt/7-receipt', null],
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

test('the work prefixes are one list: the five that were ruled and the other conventional-commit types, each naming an issue the same way', async () => {
  const { WORK_PREFIXES } = await import('../lib/task.mjs')
  assert.ok(Array.isArray(WORK_PREFIXES), 'the list is exported from the one place it is kept')
  assert.deepEqual([...WORK_PREFIXES].sort(),['build', 'chore', 'ci', 'docs', 'feat', 'fix', 'perf', 'refactor', 'revert', 'style', 'test'])
  for (const prefix of WORK_PREFIXES) {
    assert.equal(issueFromBranch(`${prefix}/5-something`), 5, `${prefix}/ is a work prefix`)
    assert.equal(issueFromBranch(`${prefix}-5-something`), null, `${prefix} without the slash is not`)
    assert.equal(issueFromBranch(`x${prefix}/5-something`), null, `a longer word that ends in ${prefix} is not`)
  }
})

test('work is filed under the issue number, else the branch name, else the commit HEAD is detached at', () => {
  assert.deepEqual(taskFor({ branch: 'feat/7-receipt', head: 'a'.repeat(40) }), { key: '7', issue: 7, branch: 'feat/7-receipt' })
  assert.deepEqual(taskFor({ branch: 'chore/tidy-docs', head: 'a'.repeat(40) }), { key: 'chore/tidy-docs', issue: null, branch: 'chore/tidy-docs' })
  assert.deepEqual(taskFor({ branch: null, head: '16353efda02b9c1d'.padEnd(40, '0') }), { key: 'detached-16353efda02b', issue: null, branch: null })
  assert.deepEqual(taskFor({ branch: 'feat/9-first', head: null }), { key: '9', issue: 9, branch: 'feat/9-first' }, 'a branch with no commit yet still names its issue')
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

test('a repository is filed in a folder for its owner and one inside it for its name, and a repository with no remote in the one folder named for it', async () => {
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

  // A name never gives more than two folders, and none of them can climb out.
  for (const name of ['a/b/c', '../../../etc/passwd', '..', '.', '/absolute', 'trailing/', 'a//b', '~/home', 'a\\b', 'x; rm -rf ~', 'nul\0byte']) {
    const folders = repoFolders(name)
    assert.ok(folders.length === 1 || folders.length === 2, `${JSON.stringify(name)} is one or two folders`)
    for (const folder of folders) assert.ok(folder && folder !== '.' && folder !== '..' && !/[/\\\0]/.test(folder), `${JSON.stringify(folder)} is one plain folder name`)
  }
  assert.deepEqual(repoFolders('a/b/c'), ['a%2Fb', 'c'], 'what is before the last slash is the owner')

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
