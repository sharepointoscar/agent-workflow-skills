/**
 * #17 · [Task] Only the root-owned file can soften a mechanical rule or the
 * retry limit: a person who has set mechanical rules, a retry limit and a
 * repair-round limit can rely on them, because nothing an agent runs under
 * their own account can switch a rule off or raise a limit.
 *
 * How to test, step 6. The limit of #19 · [Task] A task goes to a person
 * after a fixed number of build and QA rounds (a task build and QA cannot get
 * to pass goes to a person) is raised from the root-owned file only. The
 * person-wide file and a repository's file may lower it and never raise it
 * (Bear, 2026-11-12). The hook is started as `test/root-owned.mjs` starts it,
 * with the root-owned file looked for in the sandbox.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { softenedIn } from '../lib/gates/root-settings.mjs'
import { PLUGIN_ROOT } from './helpers/sandbox.mjs'
import { FAILURES, atTheLimit, built, edit, qaFails, round, roundsErrors } from './helpers/rounds.mjs'
import { codeOf, rootFile, writeRootFile } from './root-owned.mjs'

const RAISED = 'the total is shown twice'
const inPlugin = (...parts) => JSON.stringify(pathToFileURL(join(PLUGIN_ROOT, ...parts)).href)

/**
 * What `roundsLimit()` gives for `repo` with the root-owned file at `file`
 * (`null` for none) said to be root's, as the receipt asks for it: in a
 * process of its own with the sandbox's environment, so the person-wide file
 * it reads is the sandbox's.
 */
function limitIn(box, repo, file) {
  const script = `import { readRootFile } from ${inPlugin('lib', 'gates', 'root-settings.mjs')}
import { roundsLimit } from ${inPlugin('lib', 'rounds.mjs')}
process.stdout.write(JSON.stringify(roundsLimit(${JSON.stringify(repo)}, readRootFile(${JSON.stringify(file)}, () => ({ uid: 0, writable: false })))))`
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: box.env, cwd: repo, encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  return JSON.parse(run.stdout)
}

test('a person who raised the round limit to 3 in the root-owned file gets the third repair without being asked, and the fourth is held for them', (t) => {
  const { box, builder, qa } = atTheLimit(t, { root: { rounds: { limit: 3 } } })
  const third = edit(box, builder, 'src/total.mjs', { person: 'absent' })
  assert.equal(third.held, null, 'the third repair is within a limit of 3')
  assert.equal(third.ran, true, 'and goes ahead')
  builder.commit()

  qaFails(qa, RAISED)
  const fourth = edit(box, builder, 'src/total.mjs', { person: 'absent' })
  assert.ok(fourth.held, 'the fourth repair is held for a person')
  assert.match(fourth.held, /\b3 rounds\b/, 'at the limit the root-owned file set')
  assert.deepEqual(roundsErrors(box), [])
})

test('a person can rely on no agent raising the round limit from a file it can write: 3 in the person-wide or the repository settings holds the third repair, and the prompt names the ignored value and the root-owned file', (t) => {
  for (const [where, options, fileOf] of [
    ['person-wide', { person: { rounds: { limit: 3 } } }, (box) => join(box.harnessHome, 'config.json')],
    ['repository', { settings: { rounds: { limit: 3 } } }, (box, repo) => join(repo, '.claude', 'harness.json')],
  ]) {
    const { box, repo, builder } = atTheLimit(t, options)
    const third = edit(box, builder, 'src/total.mjs', { person: 'absent' })
    assert.ok(third.held, `3 in the ${where} settings does not raise the limit: the third repair is held`)
    assert.ok(third.held.includes(`${fileOf(box, repo)} sets "rounds.limit" to 3.`), `the ignored value is named, with its file: ${third.held}`)
    assert.ok(third.held.includes(softenedIn(rootFile(box), process.platform, 'rounds')), `and the root-owned file, as where the limit is raised: ${third.held}`)
    assert.match(third.held, /\b2 rounds\b/, 'the limit stays at 2')
    assert.deepEqual(roundsErrors(box), [])
  }
})

test('the person-wide and the repository settings can still lower a limit the root-owned file raised: 3 there and 2 in the person-wide file holds the third repair, and asking for more is named', (t) => {
  const lowered = atTheLimit(t, { root: { rounds: { limit: 3 } }, person: { rounds: { limit: 2 } } })
  const held = edit(lowered.box, lowered.builder, 'src/total.mjs', { person: 'absent' })
  assert.ok(held.held, 'the person-wide file lowered it back to 2')
  assert.doesNotMatch(held.held, /Settings that were not used/, 'and lowering is no mistake')

  const asked = atTheLimit(t, { root: { rounds: { limit: 3 } }, settings: { rounds: { limit: 5 } } })
  const third = edit(asked.box, asked.builder, 'src/total.mjs', { person: 'absent' })
  assert.equal(third.held, null, 'the third repair is within the 3 the root-owned file set')
  asked.builder.commit()
  qaFails(asked.qa, RAISED)
  const fourth = edit(asked.box, asked.builder, 'src/total.mjs', { person: 'absent' })
  assert.ok(fourth.held, 'a repository asking for 5 does not take it past 3')
  assert.ok(fourth.held.includes('sets "rounds.limit" to 5.'), fourth.held)
  assert.ok(fourth.held.includes(softenedIn(rootFile(asked.box), process.platform, 'rounds')), fourth.held)
})

test('a root-owned file its group or others can write raises nothing: the third repair is still held, and the prompt names the file and why it was ignored', (t) => {
  const { box, builder } = atTheLimit(t, { root: { rounds: { limit: 3 } } })
  chmodSync(rootFile(box), 0o666)
  const third = edit(box, builder, 'src/total.mjs', { person: 'absent' })
  assert.ok(third.held, 'the limit stays at 2')
  assert.ok(third.held.includes(rootFile(box)), `the file is named: ${third.held}`)
  assert.match(third.held, /can be written by its group or by others \(mode 666\), so it was ignored/)
})

test('a root-owned round limit that is not a whole number of 0 or more is named and not used, and the limit stays at 2', (t) => {
  for (const limit of [-1, 2.5, '3', null]) {
    const { box, builder } = atTheLimit(t, { root: { rounds: { limit } } })
    const third = edit(box, builder, 'src/total.mjs', { person: 'absent' })
    assert.ok(third.held, `${JSON.stringify(limit)}: the third repair is held`)
    assert.ok(third.held.includes(`${rootFile(box)} sets "rounds.limit" to ${JSON.stringify(limit)}, which is not a whole number of 0 or more, so it was ignored.`), third.held)
  }
  const { box, builder } = atTheLimit(t, { root: { rounds: 3 } })
  assert.match(edit(box, builder, 'src/total.mjs', { person: 'absent' }).held, /"rounds" in .* must be an object such as \{ "limit": 1 \}, so it was ignored\./)
})

test('a person who wrote a round limit too large for JSON to hold is told it was that number, never that they wrote null, and the limit is not raised', (t) => {
  // Found by QA on #17 · [Task] Only the root-owned file can soften a mechanical rule or the retry limit: JSON reads 1e400 as
  // Infinity, and the sentence printed it as null, a value the person never wrote.
  const { box, builder } = atTheLimit(t, { root: '{ "rounds": { "limit": 1e400 } }' })
  const third = edit(box, builder, 'src/total.mjs', { person: 'absent' })
  assert.ok(third.held, 'the third repair is held: the limit stays at 2')
  assert.ok(third.held.includes(`${rootFile(box)} sets "rounds.limit" to Infinity, which is not a whole number of 0 or more, so it was ignored.`), third.held)
  assert.doesNotMatch(third.held, /to null/, 'and the person is never told they wrote null')
})

test('a root-owned limit of 0 sends the first repair to a person', (t) => {
  const { box, builder, qa } = built(t, { root: { rounds: { limit: 0 } } })
  qaFails(qa, FAILURES[0])
  assert.ok(edit(box, builder, 'src/total.mjs', { person: 'absent' }).held, 'no round of repair without a person')
})

test('the receipt counts the rounds against the limit the rounds hook holds them to: the root-owned file raises it, and a file an agent can write does not', (t) => {
  const { box, repo, builder, qa } = built(t, { person: { rounds: { limit: 5 } } })
  round(box, builder, qa, FAILURES[0])
  const file = writeRootFile(box, { rounds: { limit: 3 } })
  assert.equal(limitIn(box, repo, file).limit, 3, 'raised from the root-owned file')
  const raisedElsewhere = limitIn(box, repo, null)
  assert.equal(raisedElsewhere.limit, 2, 'and not from the person-wide one')
  assert.ok(raisedElsewhere.problems.some((problem) => problem.includes('sets "rounds.limit" to 5.') && problem.includes(softenedIn(null, process.platform, 'rounds'))), JSON.stringify(raisedElsewhere.problems))

  // The receipt hook reads the root-owned file the rounds hook reads: the one fixed place, handed to the count it stores.
  const receipt = codeOf(join(PLUGIN_ROOT, 'hooks', 'receipt.mjs'))
  assert.ok(receipt.includes("import { ROOT_SETTINGS_FILE, readRootFile } from '../lib/gates/root-settings.mjs'"), 'the receipt hook imports the fixed place and the reader')
  assert.ok(receipt.some((line) => line.includes('roundsResult({') && line.includes('root: readRootFile(ROOT_SETTINGS_FILE)')), 'and hands what it reads there to the rounds of the receipt')
  assert.equal(receipt.filter((line) => line.includes('ROOT_SETTINGS_FILE')).length, 2, 'and reads no other path for it')
})

test('Claude Code starts the rounds hook with the one fixed root-owned file: the script is the hook, the path, and one call', () => {
  assert.deepEqual(codeOf(join(PLUGIN_ROOT, 'hooks', 'rounds.mjs')), ["import { roundsHook } from '../lib/rounds-hook.mjs'", "import { ROOT_SETTINGS_FILE } from '../lib/gates/root-settings.mjs'", 'roundsHook(ROOT_SETTINGS_FILE)'])
})
