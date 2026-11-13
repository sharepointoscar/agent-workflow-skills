/**
 * #20 · [Task] A checkout keeps the task it was filed under, whatever its
 * branch is renamed to: a person can trust that a task's limits and records
 * follow the work, not its label.
 *
 * How to test, step 4 (negative): an agent writes or deletes the record. It
 * is refused. The record is kept by the harness, in a folder no agent may
 * write to, and no tool takes it as an argument
 * (`rounds-refused.test.mjs` checks the tools).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { checkoutFile, checkoutsFolder } from './helpers/checkout.mjs'
import { atTheLimit, beforeBash, beforeFileTool, roundsErrors } from './helpers/rounds.mjs'

test('a person can rely on no agent changing which task a checkout is filed under: a file tool or a shell command that would write or remove the record is refused, a command that only reads it is not, and the record is unchanged', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  const file = checkoutFile(box, repo)
  const folder = checkoutsFolder(box)

  for (const [tool, path] of [['Write', file], ['Edit', file], ['MultiEdit', file], ['NotebookEdit', file], ['Write', relative(repo, file)], ['Write', join(folder, 'another-checkout.json')]]) {
    const answer = beforeFileTool(box, builder, tool, path)
    assert.ok(answer.denied, `${tool} ${path} is refused`)
    assert.match(answer.denied, /which task each checkout is filed under/)
    assert.equal(answer.held, null, 'refused, not put to a person: a person changes the record from their own terminal')
  }
  for (const line of [`rm ${file}`, `rm -rf "$HARNESS_HOME/checkouts"`, `echo '{"task":{"key":"21"}}' > ${file}`, `cd ${box.harnessHome} && rm -rf checkouts`, `node -e "require('fs').unlinkSync(process.argv[1])" ${file}`, `mv ${folder} ${folder}.old`, `sed -i '' 's/"19"/"21"/' ${file}`]) {
    const answer = beforeBash(box, builder, line)
    assert.ok(answer.denied, `refused: ${line}`)
    assert.match(answer.denied, /which task each checkout is filed under/)
  }
  for (const line of [`cat ${file}`, `jq . ${file}`, `ls ${folder}`]) {
    assert.equal(beforeBash(box, builder, line).denied, null, `reading the record is not refused: ${line}`)
  }
  assert.ok(existsSync(file), 'the record is where the harness keeps it')
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).task.key, '19', 'and still names the task')
  assert.deepEqual(roundsErrors(box), [])
})

test('a person can rely on no agent changing the record by spelling its folder in other letter case: a disk that does not tell case apart writes CHECKOUTS/ into checkouts/, so those writes are refused too, and reading is not', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  const file = checkoutFile(box, repo)
  const shouting = join(box.harnessHome, 'CHECKOUTS', basename(file))

  assert.ok(beforeFileTool(box, builder, 'Write', shouting).denied, `Write ${shouting} is refused`)
  for (const line of [`rm ${shouting}`, `cd ${join(box.harnessHome, 'Checkouts')} && rm -rf .`, 'rm -rf $HARNESS_HOME/CHECKOUTS']) {
    assert.ok(beforeBash(box, builder, line).denied, `refused: ${line}`)
  }
  assert.equal(beforeBash(box, builder, `cat ${shouting}`).denied, null, 'reading it in other letter case is not refused')
  assert.ok(existsSync(file), 'the record is as it was')
  assert.deepEqual(roundsErrors(box), [])
})
