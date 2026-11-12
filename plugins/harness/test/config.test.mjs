/**
 * #8 · [Task] Mechanical rules are refused at the tool call and at the end of a turn.
 *
 * Where a person's harness settings are read from, and what happens when a
 * settings file is wrong. Every later concern (rules, and after them retries,
 * gates and checks) reads its settings through this one loader, so a person
 * has one place to set something and one answer to "why did it not apply".
 *
 * The loader is run as a child process with HOME and HARNESS_HOME inside the
 * sandbox, as a hook would run it: it logs what is wrong with a file, and that
 * log must never be the real one.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

const CONFIG = pathToFileURL(join(PLUGIN_ROOT, 'lib', 'config.mjs')).href

/** Everything the loader says about `cwd`: `readConfig`, and `loadConfig` beside it. */
function settings(box, cwd) {
  const script = `
    import { loadConfig, readConfig } from ${JSON.stringify(CONFIG)}
    const read = readConfig(process.argv[1])
    // What printing as JSON would lose: whether the settings inherit anything a file put there.
    const plain = (value) => value === undefined || Object.getPrototypeOf(value) === Object.prototype
    const inherits = { config: read.config.polluted ?? null, rules: read.config.rules?.polluted ?? null, plain: plain(read.config) && plain(read.config.rules) }
    console.log(JSON.stringify({ ...read, loaded: loadConfig(process.argv[1]), inherits }))
  `
  // The loader asks git where the repository starts and throws when git gives no answer in five
  // seconds, which a busy machine can take. None of these tests is about waiting, so git gets a minute.
  const done = spawnSync(process.execPath, ['--input-type=module', '-e', script, cwd], { env: { ...box.env, HARNESS_GIT_TIMEOUT_MS: '60000' }, encoding: 'utf8', cwd: box.root })
  assert.equal(done.status, 0, done.stderr)
  return JSON.parse(done.stdout)
}

const write = (path, content) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
}
const personFile = (box) => join(box.harnessHome, 'config.json')
const repoFile = (repo) => join(repo, '.claude', 'harness.json')
const logged = (box) => {
  const log = join(box.harnessHome, 'logs', 'errors.log')
  return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
}

test('with no settings file anywhere there are no settings, and that is not a problem', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')

  const read = settings(box, repo)
  assert.deepEqual(read.config, {})
  assert.deepEqual(read.problems, [])
  assert.deepEqual(read.files, { person: personFile(box), repo: repoFile(repo) }, 'the loader says which two files it looked for')
  assert.deepEqual(logged(box), [], 'a missing file is not logged')
})

test('what a person sets once in the harness home holds in every repository and outside any', (t) => {
  const box = sandbox(t)
  const shop = box.repo('shop', 'feat/8-rules')
  const blog = box.repo('blog', 'main')
  const notes = box.folder('notes')
  write(personFile(box), { rules: { 'git-add-all': 'warn' } })

  for (const cwd of [shop, blog, notes]) assert.deepEqual(settings(box, cwd).config, { rules: { 'git-add-all': 'warn' } }, cwd)
  assert.equal(settings(box, notes).files.repo, null, 'a folder outside git has no repository file')
})

test("a repository's own settings win over the person-wide ones key by key, and leave the other keys alone", (t) => {
  const box = sandbox(t)
  const shop = box.repo('shop', 'feat/8-rules')
  const blog = box.repo('blog', 'main')
  write(personFile(box), { rules: { 'git-add-all': 'off', 'commit-on-main': 'warn' }, retry: { limit: 3 } })
  write(repoFile(shop), { rules: { 'commit-on-main': 'block' }, gates: { merge: 'ask' } })

  assert.deepEqual(settings(box, shop).config, {
    rules: { 'git-add-all': 'off', 'commit-on-main': 'block' },
    retry: { limit: 3 },
    gates: { merge: 'ask' },
  })
  assert.deepEqual(settings(box, blog).config, { rules: { 'git-add-all': 'off', 'commit-on-main': 'warn' }, retry: { limit: 3 } }, "another repository does not see shop's file")
})

test("a repository's settings are found from any directory inside it", (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  const deep = join(repo, 'src', 'lib')
  mkdirSync(deep, { recursive: true })
  write(repoFile(repo), { rules: { 'git-add-all': 'off' } })

  const read = settings(box, deep)
  assert.deepEqual(read.config, { rules: { 'git-add-all': 'off' } })
  assert.equal(read.files.repo, repoFile(repo))
})

test('a hook that only wants the values gets the merged settings as one plain object', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(personFile(box), { rules: { 'git-add-all': 'warn' }, retry: { limit: 3 } })
  write(repoFile(repo), { retry: { limit: 5 } })

  assert.deepEqual(settings(box, repo).loaded, { rules: { 'git-add-all': 'warn' }, retry: { limit: 5 } })
})

test('a settings file that is not valid JSON is ignored, named in a sentence and logged, and the other file still holds', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(personFile(box), '{ "rules": { "git-add-all": "off" }')
  write(repoFile(repo), { rules: { 'commit-on-main': 'warn' } })

  const read = settings(box, repo)
  assert.deepEqual(read.config, { rules: { 'commit-on-main': 'warn' } }, 'nothing from the broken file applies; the sound file does')
  assert.deepEqual(read.loaded, read.config)
  assert.equal(read.problems.length, 1)
  assert.ok(read.problems[0].includes(personFile(box)), `the sentence names the file: ${read.problems[0]}`)
  assert.match(read.problems[0], /is not valid JSON/)
  assert.match(read.problems[0], /ignored/)

  const errors = logged(box)
  assert.ok(errors.length >= 1, 'the problem is in the error log')
  assert.ok(errors.every((entry) => entry.hook === 'config' && entry.error === read.problems[0]))
})

test('a settings file that is JSON but not an object, or cannot be read at all, is ignored the same way', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  for (const content of ['[]', '"off"', 'null', '']) {
    write(repoFile(repo), content)
    const read = settings(box, repo)
    assert.deepEqual(read.config, {}, JSON.stringify(content))
    assert.equal(read.problems.length, 1, JSON.stringify(content))
    assert.ok(read.problems[0].includes(repoFile(repo)))
  }

  // A directory where the file should be: it exists and cannot be read.
  const blog = box.repo('blog', 'main')
  mkdirSync(repoFile(blog), { recursive: true })
  const read = settings(box, blog)
  assert.deepEqual(read.config, {})
  assert.equal(read.problems.length, 1)
  assert.match(read.problems[0], /could not be read/)
})

test('a key named __proto__ in a settings file is not a way to change what every setting inherits', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(repoFile(repo), '{ "__proto__": { "polluted": true }, "rules": { "__proto__": { "polluted": true }, "git-add-all": "off" } }')

  const read = settings(box, repo)
  assert.deepEqual(read.config, { rules: { 'git-add-all': 'off' } })
  assert.equal(read.config.polluted, undefined)
  assert.equal(read.config.rules.polluted, undefined)
  // Asked in the process that read the file: what an object inherits is not printed as JSON, so the lines above cannot see it.
  assert.deepEqual(read.inherits, { config: null, rules: null, plain: true }, 'the settings inherit nothing the file put there')
})

test('the loader also says what each file holds on its own, so a concern can tell who set what', (t) => {
  // Ruling 6: a repository may only tighten what the person set, which a merged view alone cannot show.
  const box = sandbox(t)
  const shop = box.repo('shop', 'feat/8-rules')
  const blog = box.repo('blog', 'main')
  const notes = box.folder('notes')
  write(personFile(box), { rules: { 'git-add-all': 'warn' }, retry: { limit: 3 } })
  write(repoFile(shop), { rules: { 'git-add-all': 'block' } })
  write(repoFile(blog), '{ not json')

  const read = settings(box, shop)
  assert.deepEqual(read.own, { person: { rules: { 'git-add-all': 'warn' }, retry: { limit: 3 } }, repo: { rules: { 'git-add-all': 'block' } } })
  assert.deepEqual(read.config, { rules: { 'git-add-all': 'block' }, retry: { limit: 3 } }, 'the merged view is still there')
  assert.deepEqual(settings(box, blog).own, { person: { rules: { 'git-add-all': 'warn' }, retry: { limit: 3 } }, repo: null }, 'an ignored file holds nothing')
  assert.deepEqual(settings(box, notes).own, { person: { rules: { 'git-add-all': 'warn' }, retry: { limit: 3 } }, repo: null }, 'outside a repository there is no repository file')
  write(personFile(box), '')
  assert.deepEqual(settings(box, shop).own, { person: null, repo: { rules: { 'git-add-all': 'block' } } })
})

test('a developer who reads what the loader offers is told that the person-wide file may only tighten too, as the repository file may, and that only the root-owned file softens', () => {
  // Found by QA on #17 · [Task] Only the root-owned file can soften a mechanical rule or the retry limit: since #17 the
  // person-wide file is written by the same account an agent runs as, so a concern judges it from `own` as it judges a repository's.
  const readme = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8').replace(/\s+/g, ' ')
  assert.ok(readme.includes('`lib/config.mjs` has `readConfig(cwd)` and `loadConfig(cwd)`: the two settings files merged, with a top-level key for each concern, and in `own` what each file holds by itself, for a concern that lets the person-wide file and a repository only tighten what the root-owned file (`lib/gates/root-settings.mjs`) or the default sets.'), 'the README says the person-wide file only tightens')
  assert.doesNotMatch(readme, /for a concern that lets a repository only tighten\./, 'and no longer that only a repository is held to that')
})
