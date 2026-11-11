/**
 * #7 · [Task] Every finished task leaves a receipt of how it was produced.
 *
 * Which task a branch names, and the file a task is filed in. These are the
 * rows of the table in the README, so a person reading it can trust it.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileSafe, issueFromBranch, taskFor } from '../lib/task.mjs'

test('a branch names the issue whose number opens a part of its name, and no other number counts', () => {
  const rows = [
    ['feat/7-receipt', 7],
    ['fix/121-backup-off-compose', 121],
    ['wt/7-receipt', 7],
    ['42-broken-total', 42],
    ['feat/7', 7],
    ['feat/7_receipt', 7],
    ['team/12/tidy-up', 12],
    ['chore/tidy-docs', null],
    ['feat/F013-openapi-spec', null],
    ['feat/FND-web-stack', null],
    ['gsd/phase-3-auth', null],
    ['chore/node22', null],
    ['main', null],
  ]
  for (const [branch, issue] of rows) assert.equal(issueFromBranch(branch), issue, branch)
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
