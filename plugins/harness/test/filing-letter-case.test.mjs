/**
 * #21 · [Task] A person's approval counts only for the pass or the graph
 * they approved — a task that passed cannot be run again by declaring it
 * into a second graph, under any spelling of the repository, and a copied
 * approval counts for nothing.
 *
 * Settled by Bear on 2026-11-14: the task graph of a repository is filed
 * with its owner and its name in lower case, as its receipts and its state
 * are; by the orchestrator the same day, its checks and its rounds too. A
 * folder made in mixed case before that is still read, and nothing filed is
 * moved.
 *
 * On a disk that tells letter case apart, `Acme/Shop` and `acme/shop` can
 * both be there. The disk these tests run on may not tell them apart, so
 * such a disk is stood in for by the list of the files on it, as the test of
 * the receipts does (`receipt-letter-case.test.mjs`). The files are also
 * written to the real disk under both spellings, where they land in one
 * folder or in two, so every file the stand-in names can be read.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { callGraph, node } from './helpers/graph.mjs'
import { sandbox } from './helpers/sandbox.mjs'

/** A disk that tells letter case apart, stood in for by the list of the files on it. */
const diskHolding = (files) => ({
  foldersIn: (dir) => [...new Set(files.filter((file) => file.startsWith(dir + sep)).map((file) => file.slice(dir.length + 1).split(sep)).filter((parts) => parts.length > 1).map((parts) => parts[0]))],
  namesIn: (dir) => [...new Set(files.filter((file) => file.startsWith(dir + sep)).map((file) => file.slice(dir.length + 1).split(sep)[0]))],
  isFile: (path) => files.includes(path),
})

/** A graph a checkout of github.com/acme/shop declared on the branch of issue #6, with the one task #13: the box, and the record to write where a test needs it. */
function declared(t) {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  box.git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git')
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(13, 'total')] }).isError, false)
  const record = JSON.parse(readFileSync(join(box.harnessHome, 'graph', 'github.com', 'acme', 'shop', '6.json'), 'utf8'))
  return { box, record }
}

/** Write `record` at `path`, in the folders as they are spelled. */
function put(path, record) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
}

test('a person on a disk that tells letter case apart, with a graph filed in mixed case before and one in lower case beside it, has both read and each found where it is, while a new graph, check or rounds file goes to the lower-case folder', async (t) => {
  const { graphPath, graphsOf } = await import('../lib/graph.mjs')
  const { checkPath } = await import('../lib/check.mjs')
  const { roundsPath } = await import('../lib/rounds.mjs')
  const { box, record } = declared(t)
  const home = join(box.root, 'a-harness-home-on-a-disk-that-tells-letter-case-apart')
  const at = (kind, ...parts) => join(home, kind, 'github.com', ...parts)

  const old = at('graph', 'Acme', 'Shop', '6.json')
  const newer = at('graph', 'acme', 'shop', '7.json')
  put(old, { ...record, repo: 'github.com/Acme/Shop' })
  put(newer, { ...record, task: '7', issue: 7, branch: 'feat/7-coupons' })
  const disk = diskHolding([old, newer])

  assert.deepEqual(graphsOf(home, 'github.com/acme/shop', disk).map((found) => found.file), [newer, old], 'both graphs are read, the one in the lower-case folder first')
  assert.deepEqual(graphsOf(home, 'github.com/Acme/Shop', disk).map((found) => found.record?.issue), [7, 6], 'however the repository is spelled')
  assert.equal(graphPath(home, 'github.com/acme/shop', '6', disk), old, 'the graph filed in mixed case before is found where it is')
  assert.equal(graphPath(home, 'github.com/Acme/Shop', '7', disk), newer, 'and so is the one in the lower-case folder')
  assert.equal(graphPath(home, 'github.com/Acme/Shop', '8', disk), at('graph', 'acme', 'shop', '8.json'), 'a new graph goes to the lower-case folder')
  assert.equal(checkPath(home, 'github.com/Acme/Shop', '8', disk), at('check', 'acme', 'shop', '8.json'), 'and so does a new check')
  assert.equal(roundsPath(home, 'github.com/Acme/Shop', '8', disk), at('rounds', 'acme', 'shop', '8.json'), 'and new rounds')
})

test('a person whose check was agreed and whose rounds were counted in a mixed-case folder before still has both found there, and a new task of that repository is added to that folder, not filed beside it', async (t) => {
  const { checkPath } = await import('../lib/check.mjs')
  const { roundsPath } = await import('../lib/rounds.mjs')
  const box = sandbox(t)
  const home = join(box.root, 'a-harness-home-on-a-disk-that-tells-letter-case-apart')
  const at = (kind, ...parts) => join(home, kind, 'github.com', ...parts)
  const disk = diskHolding([at('check', 'Acme', 'Shop', '41.json'), at('rounds', 'Acme', 'Shop', '41.json')])

  assert.equal(checkPath(home, 'github.com/acme/shop', '41', disk), at('check', 'Acme', 'Shop', '41.json'), 'the check agreed before is found where it is')
  assert.equal(roundsPath(home, 'github.com/acme/shop', '41', disk), at('rounds', 'Acme', 'Shop', '41.json'), 'and so are the rounds counted before')
  assert.equal(checkPath(home, 'github.com/acme/shop', '42', disk), at('check', 'Acme', 'Shop', '42.json'), 'a new check is added to the folder the repository has')
  assert.equal(roundsPath(home, 'github.com/acme/shop', '42', disk), at('rounds', 'Acme', 'Shop', '42.json'), 'and so are new rounds')
})

test('a person on a disk that tells letter case apart can trust that a graph filed in mixed case before is among the graphs the refusal of a second graph reads, beside the lower-case one and the host-less one', async (t) => {
  const { graphsOfRepository } = await import('../lib/graph.mjs')
  const { box, record } = declared(t)
  const home = join(box.root, 'a-harness-home-on-a-disk-that-tells-letter-case-apart')
  const old = join(home, 'graph', 'github.com', 'Acme', 'Shop', '6.json')
  const newer = join(home, 'graph', 'github.com', 'acme', 'shop', '7.json')
  const hostless = join(home, 'graph', 'acme', 'shop', '9.json')
  put(old, { ...record, repo: 'github.com/Acme/Shop' })
  put(newer, { ...record, task: '7', issue: 7, branch: 'feat/7-coupons' })
  put(hostless, { ...record, repo: 'acme/shop', task: '9', issue: 9, branch: null })
  const disk = diskHolding([old, newer, hostless])

  const read = graphsOfRepository(home, { name: 'github.com/acme/shop', host: 'github.com', remote: 'acme/shop' }, disk).map((found) => found.file)
  assert.deepEqual(read, [hostless, newer, old], 'the host-less graph first, then every graph filed under the host, in either letter case')
  const fromLine = graphsOfRepository(home, { name: 'acme/shop', host: null, remote: 'Acme/Shop' }, disk).map((found) => found.file)
  assert.deepEqual(fromLine, [hostless, newer, old], 'and the same for a line that names no host, however it spells the repository')
})
