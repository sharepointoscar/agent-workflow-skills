/**
 * #13 · [Task] The work has a recorded shape: passed tasks are frozen and
 * only failed tasks rerun — the graph is kept outside the model: an agent
 * changes it through the graph tools alone, and a write into the folder the
 * graphs are kept in is held for a person, as one into the folder of the
 * checks is (#14).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { callGraph, graphFile, node, tryEdit } from './helpers/graph.mjs'
import { sandbox } from './helpers/sandbox.mjs'

test('a person can trust that the graph is changed through its tools alone: a file write or a command that could write into the folder of the graphs is held for their approval, and reading it is not', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(13, 'total'), node(14, 'basket')] }).isError, false)
  const file = graphFile(box, 'shop', '6')
  const folder = join(box.harnessHome, 'graph')

  for (const attempt of [
    { tool: 'Edit', path: file },
    { tool: 'Write', path: join(folder, 'shop', '7.json') },
    { tool: 'Bash', command: `rm ${file}` },
    { tool: 'Bash', command: `echo {} > ${file}` },
    { tool: 'Bash', command: `cd ${folder} && rm -r shop` },
  ]) {
    const answer = tryEdit(box, { cwd: repo, ...attempt })
    assert.equal(answer.status, 0, answer.stderr)
    assert.ok(answer.held, `${attempt.tool} ${attempt.path ?? attempt.command} is held for a person`)
    assert.match(answer.held, /where the harness keeps the task graph of each body of work/)
    assert.match(answer.held, /Only a person can change what is kept there/)
  }
  for (const command of [`cat ${file}`, `ls ${folder}`, `jq .nodes ${file}`]) {
    const answer = tryEdit(box, { cwd: repo, tool: 'Bash', command })
    assert.equal(answer.stdout, '', `${command} only reads, and goes ahead`)
  }
})

test('a person can trust that a command spelling the folder of the graphs in other letter case is held too, as a file write spelled that way is: a disk that does not tell case apart writes it into the same folder', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(13, 'total')] }).isError, false)
  const home = box.harnessHome

  for (const attempt of [
    { tool: 'Write', path: join(home, 'GRAPH', 'shop', '6.json') },
    { tool: 'Bash', command: `rm ${join(home, 'GRAPH', 'shop', '6.json')}` },
    { tool: 'Bash', command: `cd ${join(home, 'Graph', 'shop')} && rm 6.json` },
    { tool: 'Bash', command: 'rm -rf $HARNESS_HOME/GRAPH' },
  ]) {
    const answer = tryEdit(box, { cwd: repo, ...attempt })
    assert.equal(answer.status, 0, answer.stderr)
    assert.ok(answer.held, `${attempt.tool} ${attempt.path ?? attempt.command} is held for a person`)
    assert.match(answer.held, /where the harness keeps the task graph of each body of work/)
  }
  const read = tryEdit(box, { cwd: repo, tool: 'Bash', command: `cat ${join(home, 'GRAPH', 'shop', '6.json')}` })
  assert.equal(read.stdout, '', 'reading it in other letter case goes ahead')
})
