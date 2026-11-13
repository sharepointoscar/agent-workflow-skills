/**
 * #20 · [Task] A checkout keeps the task it was filed under, whatever its
 * branch is renamed to: a person can trust that a task's limits and records
 * follow the work, not its label.
 *
 * QA ruling 6, shell-only sessions: the rounds hook counts a change a shell
 * command makes to the work tree, through the tree, when the turn ends
 * (`rounds-held.test.mjs`). So a checkout worked only by shell commands is
 * filed too: at the first command that spells out a write into its work
 * tree, and when the rounds hook counts a change to it. A command that
 * spells out no write to it, such as `git status`, files nothing.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CONTRACT, Work, agreedCheck } from './helpers/check.mjs'
import { checkoutRecord, checkoutRecords } from './helpers/checkout.mjs'
import { BRANCH, FAILURES, QA_SESSION, beforeBash, qaFails, readRounds, roundsErrors, shellChange, stop } from './helpers/rounds.mjs'
import { sandbox } from './helpers/sandbox.mjs'

/** A task built and repaired by shell commands only: no file tool ever changes its work tree. */
function builtByShell(t) {
  const box = sandbox(t)
  const repo = box.repo('shop', BRANCH)
  agreedCheck(box, repo)
  const builder = new Work(box, repo, { branch: BRANCH })
  builder.run(CONTRACT.test_command, { ok: false })
  return { box, repo, builder, qa: new Work(box, repo, { sessionId: QA_SESSION, branch: BRANCH, prompt: 'verify the agreed checks' }) }
}

test('a person can rely on a checkout worked only by shell commands keeping its task: a command that spells out no write to its work tree files nothing, and the first one that does files it under the task HEAD names', (t) => {
  const { box, repo, builder } = builtByShell(t)
  for (const line of ['git status', CONTRACT.test_command, 'cat src/total.mjs', 'git checkout -b feat/22-next && git checkout -q feat/19-rounds', 'ls -la']) {
    assert.equal(beforeBash(box, builder, line).denied, null, `not refused: ${line}`)
    assert.deepEqual(checkoutRecords(box), [], `a command that spells out no write to the work tree files nothing: ${line}`)
  }
  assert.equal(shellChange(box, builder, 'src/total.mjs', "sed -i '' 's/0/1/' src/total.mjs").held, null, 'a shell change is not held')
  assert.equal(checkoutRecord(box, repo)?.task.key, '19', 'the write files the checkout under the issue HEAD names')
  assert.deepEqual(roundsErrors(box), [])
})

test('a person keeps a task built only by shell commands at its round limit when its branch is renamed: the change after the rename is still counted for the task, and the turn is sent back', (t) => {
  const { box, repo, builder, qa } = builtByShell(t)
  shellChange(box, builder, 'src/total.mjs', 'printf "export const total = 0\\n" > src/total.mjs')
  builder.run(CONTRACT.test_command).run(CONTRACT.suite_command)
  builder.commit()
  for (const note of FAILURES.slice(0, 2)) {
    qaFails(qa, note)
    shellChange(box, builder, 'src/total.mjs')
    assert.equal(stop(box, builder).sentBack, null, 'a repair within the limit ends its turn')
    builder.commit()
  }
  qaFails(qa, FAILURES[2])

  box.git(repo, 'branch', '-m', 'scratch')
  builder.t.branch = 'scratch'
  shellChange(box, builder, 'src/total.mjs')
  const ended = stop(box, builder)
  assert.ok(ended.sentBack, 'the change after the rename is the task\'s third round, and the turn is refused')
  assert.match(ended.sentBack, /Round 3\b/)
  assert.deepEqual(readRounds(box).rounds.map((each) => each.round), [1, 2, 3])
  assert.equal(checkoutRecord(box, repo)?.task.key, '19', 'the checkout is still filed under the task')
})

test('a person keeps a task repaired only by commands that do not spell out what they write: the round the rounds hook counts files the checkout, so a rename after it is still the task\'s', (t) => {
  const { box, repo, builder, qa } = builtByShell(t)
  shellChange(box, builder, 'src/total.mjs')
  builder.run(CONTRACT.test_command).run(CONTRACT.suite_command)
  builder.commit()
  assert.deepEqual(checkoutRecords(box), [], 'a script names no file it writes, so nothing is filed yet')
  qaFails(qa, FAILURES[0])
  shellChange(box, builder, 'src/total.mjs')
  assert.equal(stop(box, builder).sentBack, null)
  assert.equal(checkoutRecord(box, repo)?.task.key, '19', 'the round counted files the checkout under its task')
  builder.commit()
  qaFails(qa, FAILURES[1])

  box.git(repo, 'branch', '-m', 'scratch')
  builder.t.branch = 'scratch'
  shellChange(box, builder, 'src/total.mjs')
  stop(box, builder)
  assert.deepEqual(readRounds(box).rounds.map((each) => each.round), [1, 2], 'the change after the rename is counted for the task')
})
