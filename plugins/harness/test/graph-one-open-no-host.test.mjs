/**
 * #21 · [Task] A person's approval counts only for the pass or the graph
 * they approved — when a person approves reopening a task or closing a
 * graph, the approval counts for that one pass or that one declaration of
 * the graph, and a copied approval counts for nothing.
 *
 * A task is in one open graph of a repository at a time, however the second
 * body of work spells the repository. An orchestrator outside any checkout
 * whose `HARNESS-TASK` line names no host, `acme/shop#7`, means the
 * repository whose checkout files its graph under `github.com/acme/shop`:
 * declaring a task that graph has open is refused, and so is the checkout
 * declaring a task the host-less graph has open. When the harness home files
 * that owner and name under more than one host, which one the line means
 * cannot be told, and declaring is refused until the line names the host
 * (Bear, 2026-11-14).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { Work } from './helpers/check.mjs'
import { callGraph, node, verified, worktree } from './helpers/graph.mjs'
import { sandbox } from './helpers/sandbox.mjs'

/** The session of an orchestrator that works in no checkout. */
const ELSEWHERE = 'eeeeeeee-1111-4222-8333-444444444444'
/** The session of an orchestrator that works in no checkout and names the host. */
const NAMED = 'eeeeeeee-1111-4222-8333-555555555555'

/** Every graph file under the harness home, as paths relative to its graph folder. */
function graphFiles(box) {
  const out = []
  const walk = (dir) => {
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (name.endsWith('.json')) out.push(relative(join(box.harnessHome, 'graph'), full))
    }
  }
  walk(join(box.harnessHome, 'graph'))
  return out.sort()
}

/** The checkout `shop`, whose remote is github.com/acme/shop, on the branch of issue #6. */
function shop(t) {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  box.git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git')
  return { box, repo }
}

/** A folder outside any checkout, whose session's first prompt is the line `HARNESS-TASK acme/shop#7`. */
function elsewhere(box) {
  const dir = box.folder('elsewhere')
  new Work(box, dir, { sessionId: ELSEWHERE, branch: null, prompt: 'HARNESS-TASK acme/shop#7' })
  return dir
}

test('a person can trust that a task that passed is not run again by a second graph declared outside any checkout with a line that names no host: the declaration is refused, names the open graph that has it, and nothing is written', (t) => {
  const { box, repo } = shop(t)
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(13, 'total')] }).isError, false)
  const w13 = worktree(box, repo, 13)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false)
  verified(box, w13, 'total')
  assert.equal(callGraph(box, repo, 'pass', { node: 13 }).isError, false)
  assert.deepEqual(graphFiles(box), ['github.com/acme/shop/6.json'])

  const dir = elsewhere(box)
  const declared = callGraph(box, dir, 'declare', { nodes: [node(13, 'total')] }, { sessionId: ELSEWHERE })
  assert.equal(declared.isError, true, declared.text)
  assert.ok(declared.text.includes('#13 · "The total is shown" is a task of the task graph of issue #6'), declared.text)
  assert.ok(declared.text.includes('filed under "github.com/acme/shop#6", which is open.'), declared.text)
  assert.deepEqual(graphFiles(box), ['github.com/acme/shop/6.json'], 'no second graph was written')

  const started = callGraph(box, dir, 'start', { node: 13 }, { sessionId: ELSEWHERE })
  assert.equal(started.isError, true, `the task that passed does not start again: ${started.text}`)
})

test('a person can trust that a task a host-less graph has open is not declared into the graph of a checkout of the same repository: the declaration is refused, names the host-less graph, and nothing is written', (t) => {
  const { box, repo } = shop(t)
  const dir = elsewhere(box)
  assert.equal(callGraph(box, dir, 'declare', { nodes: [node(13, 'total')] }, { sessionId: ELSEWHERE }).isError, false)
  const before = graphFiles(box)

  const declared = callGraph(box, repo, 'declare', { nodes: [node(13, 'total')] })
  assert.equal(declared.isError, true, declared.text)
  assert.ok(declared.text.includes('#13 · "The total is shown" is a task of the task graph of issue #7'), declared.text)
  assert.ok(declared.text.includes('filed under "acme/shop#7", which is open.'), declared.text)
  assert.deepEqual(graphFiles(box), before, 'no second graph was written')
})

test('a person whose repository is filed under two hosts is asked to name the host when a line outside any checkout names none: declaring is refused, names both hosts, and nothing is written, and a line that names the host declares', (t) => {
  const { box, repo } = shop(t)
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(13, 'total')] }).isError, false)
  const enterprise = box.repo('shop-enterprise', 'feat/9-shop')
  box.git(enterprise, 'remote', 'add', 'origin', 'https://ghe.example.com/acme/shop.git')
  assert.equal(callGraph(box, enterprise, 'declare', { nodes: [node(14, 'basket')] }).isError, false)
  const before = graphFiles(box)
  assert.deepEqual(before, ['ghe.example.com/acme/shop/9.json', 'github.com/acme/shop/6.json'])

  const dir = elsewhere(box)
  const declared = callGraph(box, dir, 'declare', { nodes: [node(21, 'refund')] }, { sessionId: ELSEWHERE })
  assert.equal(declared.isError, true, declared.text)
  assert.match(declared.text, /must name the host/, declared.text)
  assert.ok(declared.text.includes('ghe.example.com and github.com'), declared.text)
  assert.ok(declared.text.includes('"HARNESS-TASK github.com/acme/shop#7"'), declared.text)
  assert.match(declared.text, /Nothing was declared\./)
  assert.deepEqual(graphFiles(box), before, 'no graph was written')

  // The line names the host: the repository is that one, and its graph is filed under it.
  const named = box.folder('named')
  new Work(box, named, { sessionId: NAMED, branch: null, prompt: 'HARNESS-TASK github.com/acme/shop#7' })
  const declaredThere = callGraph(box, named, 'declare', { nodes: [node(21, 'refund')] }, { sessionId: NAMED })
  assert.equal(declaredThere.isError, false, declaredThere.text)
  assert.deepEqual(graphFiles(box), [...before, 'github.com/acme/shop/7.json'].sort())
})
