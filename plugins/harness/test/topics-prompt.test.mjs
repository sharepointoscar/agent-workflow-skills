/**
 * #12 · [Task] The global rules load as a short map, with detail on demand:
 * every session starts with a short guide holding the rules that apply to
 * every message, and the harness loads the rest when the work calls for it.
 *
 * How to test, step 2: a person asks for a commit, and the rules about
 * commits are in the agent's context before it acts, without the agent
 * having to remember to look for them.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { AGENTS, COMMITS, PULLS, promptPayload, runTopicsHook, topicsErrors, writeDetail } from './helpers/topics.mjs'

test('a person who asks for a commit has the rules about commits added before the agent acts, and a prompt about something else adds nothing', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  for (const fixture of [COMMITS, PULLS, AGENTS]) writeDetail(box, fixture)

  const asked = runTopicsHook(box, promptPayload({ cwd: repo, prompt: 'Please Commit the fix to the basket total.' }))
  assert.ok(asked.context, 'the prompt names a commit, so text is added to what the agent reads before it acts')
  assert.ok(asked.context.includes(COMMITS.body), 'the detail file is added whole, word for word')
  assert.ok(asked.context.includes(COMMITS.title), 'under its title')
  assert.match(asked.context, /~\/\.claude\/rules-detail\/branches-and-commits\.md/, 'naming the file it came from')
  assert.ok(!asked.context.includes('topic: branches-and-commits'), 'the frontmatter is the harness\'s, and is not handed over')
  assert.ok(!asked.context.includes('FIXTURE-PULLS') && !asked.context.includes('FIXTURE-AGENTS'), 'only the topic the prompt calls for')

  const phrase = runTopicsHook(box, promptPayload({ cwd: repo, prompt: 'open a pull-request for it' }))
  assert.ok(phrase.context?.includes(PULLS.body), 'a phrase of two words is found across the hyphen, and "pull request*" takes its plural')

  for (const prompt of ['List the files in src.', 'submit the form', 'print the report']) {
    assert.equal(runTopicsHook(box, promptPayload({ cwd: repo, prompt })).answer, null, `nothing is added for: ${prompt}`)
  }
  assert.deepEqual(topicsErrors(box), [])
})
