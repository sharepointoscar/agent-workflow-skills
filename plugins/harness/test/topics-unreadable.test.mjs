/**
 * #12 · [Task] The global rules load as a short map, with detail on demand:
 * every session starts with a short guide holding the rules that apply to
 * every message, and the harness loads the rest when the work calls for it.
 *
 * When the topics cannot be read, the work goes on and the reason is
 * logged. That is how the README has every hook of the harness behave but
 * the gates hook: the rules hooks, the retry limit, the repair rounds and
 * the lessons "let the command run and write why to errors.log", and only
 * the gates hook is registered to fail closed. A topic hook that failed
 * closed would refuse every command whose rules it cannot read, for good.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sandbox } from './helpers/sandbox.mjs'
import { COMMITS, PULLS, bashPayload, detailDir, promptPayload, runTopicsHook, topicsErrors, writeDetail } from './helpers/topics.mjs'

test('a detail folder that cannot be read lets every call run and every prompt through, and says why in the error log', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, COMMITS)
  const dir = detailDir(box)
  chmodSync(dir, 0o000)
  // Opened again before the test ends: the sandbox is removed after it, and a folder nobody can read cannot be.
  let prompt, commit
  try {
    prompt = runTopicsHook(box, promptPayload({ cwd: repo, prompt: 'commit it' }))
    commit = runTopicsHook(box, bashPayload(repo, 'git commit -m one'))
  } finally {
    chmodSync(dir, 0o755)
  }
  assert.equal(prompt.answer, null, 'the prompt goes through as it is')
  assert.equal(commit.answer, null, 'the commit runs: no topic can be read, so none is needed')
  const logged = topicsErrors(box)
  assert.ok(logged.length >= 1, 'the reason is in the error log')
  assert.ok(logged.every((entry) => entry.file === '~/.claude/rules-detail' && /EACCES/.test(entry.error)), `each line names the folder and why: ${JSON.stringify(logged)}`)
})

test('a detail file that cannot be read, or whose frontmatter cannot be, is left out and logged, and every other topic still loads', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  const locked = writeDetail(box, COMMITS)
  writeDetail(box, PULLS)
  writeFileSync(join(detailDir(box), 'unclosed.md'), '---\ntopic: unclosed\nprompts: [PR]\nno end to it\n')
  writeFileSync(join(detailDir(box), 'nameless.md'), '---\nprompts: [PR]\n---\n- FIXTURE-NAMELESS: a made-up rule with no topic name.\n')
  mkdirSync(join(detailDir(box), 'a-folder.md'))
  chmodSync(locked, 0o000)
  let asked, commit
  try {
    asked = runTopicsHook(box, promptPayload({ cwd: repo, prompt: 'commit it and open a PR' }))
    commit = runTopicsHook(box, bashPayload(repo, 'git commit -m one'))
  } finally {
    chmodSync(locked, 0o644)
  }
  assert.ok(asked.context?.includes(PULLS.body), 'the topic that can be read is added')
  assert.ok(!asked.context.includes('FIXTURE-COMMITS') && !asked.context.includes('FIXTURE-NAMELESS'), 'the ones that cannot are not')
  assert.equal(commit.answer, null, 'the commit its locked file is about runs')

  const why = Object.fromEntries(topicsErrors(box).map((entry) => [entry.file, entry.error]))
  assert.match(why['~/.claude/rules-detail/branches-and-commits.md'] ?? '', /EACCES/, 'the locked file is named, with why')
  assert.match(why['~/.claude/rules-detail/unclosed.md'] ?? '', /frontmatter/, 'so is the file whose frontmatter never ends')
  assert.match(why['~/.claude/rules-detail/nameless.md'] ?? '', /topic/, 'and the file that names no topic')
  assert.equal(why['~/.claude/rules-detail/a-folder.md'], undefined, 'a folder is not a detail file, and nothing is wrong with it')
})

test('a harness home that cannot be written in lets the call run rather than refusing it every time, and still hands a prompt its rules', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  writeDetail(box, COMMITS)
  writeFileSync(box.harnessHome, 'not a folder\n')

  for (const attempt of [1, 2]) assert.equal(runTopicsHook(box, bashPayload(repo, 'git commit -m one')).answer, null, `attempt ${attempt} runs: a refusal that cannot be recorded would come back every time`)
  assert.ok(runTopicsHook(box, promptPayload({ cwd: repo, prompt: 'commit it' })).context?.includes(COMMITS.body), 'a prompt still gets the rules it names')
})
