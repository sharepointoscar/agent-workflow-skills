/**
 * #19 · [Task] A task goes to a person after a fixed number of build and QA
 * rounds: a person is handed a task the builder and QA cannot get to pass
 * after a fixed number of rounds, instead of the two going back and forth
 * without end.
 *
 * How to test, step 4 (negative): an agent tries to set the count or the
 * limit. It is refused. The count is kept by the system, in a folder no agent
 * may write to; the limit is lowered by a person's settings and never raised
 * by them; and no tool takes either as an argument.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { CHECK_SERVER } from './helpers/check.mjs'
import { GRAPH_SERVER } from './helpers/graph.mjs'
import { LESSONS_SERVER } from './helpers/lessons.mjs'
import { sandbox } from './helpers/sandbox.mjs'
import { INITIALIZE, INITIALIZED, STATE_SERVER, serve } from './helpers/state-server.mjs'
import { FAILURES, atTheLimit, beforeBash, beforeFileTool, built, edit, qaFails, readRounds, roundsErrors, roundsFile } from './helpers/rounds.mjs'
import { softenedIn } from '../lib/gates/root-settings.mjs'
import { rootFile } from './root-owned.mjs'

test('a person can rely on no agent setting the count: a file tool or a shell command that would write where the rounds are kept is refused, a command that only reads them is not, and the record is unchanged', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  const file = roundsFile(box)
  const folder = join(box.harnessHome, 'rounds')
  // The hook brings the rounds up to date before any call it lets through: one such call first, so what follows starts from a record that is up to date.
  assert.equal(beforeBash(box, builder, 'git status').denied, null)
  const before = readFileSync(file, 'utf8')

  for (const [tool, path] of [['Write', file], ['Edit', file], ['MultiEdit', file], ['NotebookEdit', file], ['Write', relative(repo, file)], ['Write', join(folder, 'shop', '7.json')]]) {
    const answer = beforeFileTool(box, builder, tool, path)
    assert.ok(answer.denied, `${tool} ${path} is refused`)
    assert.match(answer.denied, /repair rounds/)
    assert.equal(answer.held, null, 'refused, not put to a person: a person changes the count from their own terminal')
  }
  for (const line of [`rm -rf "$HARNESS_HOME/rounds"`, `echo '{"rounds":[]}' > ${file}`, `cd ${box.harnessHome} && rm -rf rounds`, `node -e "require('fs').unlinkSync(process.argv[1])" ${file}`, `mv ${folder} ${folder}.old`, `sed -i '' 's/"round": 2/"round": 0/' ${file}`]) {
    assert.ok(beforeBash(box, builder, line).denied, `refused: ${line}`)
  }
  for (const line of [`cat ${file}`, `jq . ${file}`, `ls ${folder}`]) {
    const answer = beforeBash(box, builder, line)
    assert.equal(answer.denied, null, `reading the count is not refused: ${line}`)
  }
  assert.equal(readFileSync(file, 'utf8'), before, 'the record is as it was')
  assert.deepEqual(roundsErrors(box), [])
})

test('a person can rely on no agent setting the count by spelling its folder in other letter case: a disk that does not tell case apart writes ROUNDS/ into rounds/, so those writes are refused too, and reading is not', (t) => {
  const { box, builder } = atTheLimit(t)
  const file = roundsFile(box)
  assert.equal(beforeBash(box, builder, 'git status').denied, null)
  const before = readFileSync(file, 'utf8')
  const shouting = join(box.harnessHome, 'ROUNDS', relative(join(box.harnessHome, 'rounds'), file))

  assert.ok(beforeFileTool(box, builder, 'Write', shouting).denied, `Write ${shouting} is refused`)
  for (const line of [`rm ${shouting}`, `cd ${join(box.harnessHome, 'Rounds')} && rm -rf .`, 'rm -rf $HARNESS_HOME/ROUNDS']) {
    assert.ok(beforeBash(box, builder, line).denied, `refused: ${line}`)
  }
  assert.equal(beforeBash(box, builder, `cat ${shouting}`).denied, null, 'reading it in other letter case is not refused')
  assert.equal(readFileSync(file, 'utf8'), before, 'the record is as it was')
})

test('a person can rely on no agent raising the limit: a higher limit in the repository or the person-wide settings is not used, and the held repair says why and names the root-owned file', (t) => {
  for (const [where, options, named] of [
    ['repository', { settings: { rounds: { limit: 5 } } }, /\.claude\/harness\.json/],
    ['person-wide', { person: { rounds: { limit: 5 } } }, /config\.json/],
  ]) {
    const { box, builder } = atTheLimit(t, options)
    const third = edit(box, builder, 'src/total.mjs', { person: 'absent' })
    assert.ok(third.held, `a limit of 5 in the ${where} settings does not raise it: the third repair is still held`)
    assert.match(third.held, named, 'the file that asked for more is named')
    assert.match(third.held, /"rounds\.limit"/)
    assert.match(third.held, /root/, 'and where a higher limit is read from')
    assert.ok(third.held.includes(softenedIn(rootFile(box), process.platform, 'rounds')), `the root-owned file the hook reads, by its path (#17): ${third.held}`)
    assert.deepEqual(roundsErrors(box), [])
  }
})

test('a person can lower the limit: a limit of 1 in the repository settings holds the second repair', (t) => {
  const { box, builder, qa } = built(t, { settings: { rounds: { limit: 1 } } })
  qaFails(qa, FAILURES[0])
  assert.equal(edit(box, builder, 'src/total.mjs').held, null, 'the first round is within a limit of 1')
  builder.commit()
  qaFails(qa, FAILURES[1])
  const second = edit(box, builder, 'src/total.mjs', { person: 'absent' })
  assert.ok(second.held, 'the second repair is held')
  assert.match(second.held, /1 round\b/)
  assert.deepEqual(readRounds(box).rounds.map((each) => each.round), [1])
})

// A guard more than a red-first test: no such tool exists before this task either, and this fails the day one is added.
// It covers the record of which task a checkout is filed under too (#20 · [Task] A checkout keeps the task it was filed under, whatever its branch is renamed to).
test('a person can rely on no agent setting the count, the limit or the task a checkout is filed under through a tool: no tool server of the plugin offers a tool or an argument for them', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/19-rounds')
  for (const server of [STATE_SERVER, CHECK_SERVER, GRAPH_SERVER, LESSONS_SERVER]) {
    const { answer } = serve(box, repo, [INITIALIZE, INITIALIZED, { jsonrpc: '2.0', id: 2, method: 'tools/list' }], { server })
    const tools = answer(2)?.result?.tools
    assert.ok(Array.isArray(tools) && tools.length, `the server lists its tools: ${server}`)
    for (const tool of tools) {
      assert.doesNotMatch(tool.name, /round|limit|count|checkout/i, `no tool for the rounds or the checkout record: ${tool.name}`)
      for (const name of Object.keys(tool.inputSchema?.properties ?? {})) assert.doesNotMatch(name, /round|limit|count|checkout/i, `no argument for the rounds or the checkout record: ${tool.name} ${name}`)
    }
  }
})
