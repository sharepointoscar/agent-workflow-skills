/**
 * #12 · [Task] The global rules load as a short map, with detail on demand:
 * every session starts with a short guide holding the rules that apply to
 * every message, and the harness loads the rest when the work calls for it.
 *
 * A person who writes a detail file, or wonders why a call was held back,
 * finds the answer in the README, in the words the hook itself uses: the
 * folder, the frontmatter, how each kind of pattern matches, the one-time
 * hold and that it is not a failure, when a topic is handed over again, the
 * size limit, and the check that proves a split lost nothing.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT } from './helpers/sandbox.mjs'
import { HOLD_LEAD, NOT_FOUND_LEAD, PROMPT_LEAD, SAME_TIME_LEAD, TOPICS_MAP_BEGIN, TOPICS_MAP_END, topicsMapLine } from '../lib/topics.mjs'

test('the README tells a person how the rules come on demand: the detail files, what calls for each, the one-time hold, when they come again, the size limit and the split check', () => {
  const readme = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8')
  const harness = readme.slice(readme.indexOf('\n## The harness plugin\n'))
  const start = harness.indexOf('\n### Rules on demand\n')
  assert.notEqual(start, -1, 'the harness section has a part on rules on demand')
  const next = harness.indexOf('\n### ', start + 1)
  const part = harness.slice(start, next === -1 ? undefined : next)

  assert.ok(part.includes(HOLD_LEAD), 'what an agent reads when a call is held back is quoted exactly')
  assert.ok(part.includes(PROMPT_LEAD), 'and what it reads with a prompt')
  for (const needle of ['~/.claude/rules-detail/', '`topic`', '`title`', '`commands`', '`tools`', '`paths`', '`prompts`', 'hooks/topics.mjs', 'lib/topics.mjs']) {
    assert.ok(part.includes(needle), `the part mentions ${needle}`)
  }
  // What calls for a topic, for each kind of pattern.
  for (const needle of ['git commit', '`sh -c`', 'echo "git push"', '**/docs/**', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'every tool call']) {
    assert.ok(part.includes(needle), `the part says how ${needle} is matched`)
  }
  // The hold is once, is not a failure, and comes again only after a compaction or a clear.
  for (const needle of ['not counted as a failed attempt', 'not a repair round', '`compact`', '`clear`', '~/.claude/harness/topics/<session>/main.json', 'agent-<id>.json', 'seven days']) {
    assert.ok(part.includes(needle), `the part says ${needle}`)
  }
  // The size limit, the file too long for it, and the split check.
  for (const needle of ['10,000 characters', 'is never cut', 'come in turn', 'scripts/rules-split-check.mjs', '--expect-references', 'ruled-removed.json', 'Result: PASS']) {
    assert.ok(part.includes(needle), `the part says ${needle}`)
  }
  // What looks wrong and is not.
  for (const needle of ['git branch --show-current', 'held back twice', 'at the same time', 'writes a file through Bash']) {
    assert.ok(part.includes(needle), `the part explains ${needle}`)
  }
})

test('the README tells a person that the root file names every topic in one map, shows a line of it as the code writes it, and names the pointers the split check takes', () => {
  const readme = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8')
  const harness = readme.slice(readme.indexOf('\n## The harness plugin\n'))
  const start = harness.indexOf('\n### Rules on demand\n')
  const next = harness.indexOf('\n### ', start + 1)
  const part = harness.slice(start, next === -1 ? undefined : next)

  // The map line for the README's own example detail file, as the builder and the check write it.
  const example = topicsMapLine({ topic: 'branches-and-commits', commands: ['git commit', 'git checkout -b'], tools: [], paths: [], prompts: ['commit*', 'branch*'] }, 'rules-detail/branches-and-commits.md')
  for (const needle of [TOPICS_MAP_BEGIN, TOPICS_MAP_END, example, 'topicsMap']) {
    assert.ok(part.includes(needle), `the part shows ${needle}`)
  }
  for (const needle of ['"above"', '"below"', '"here"', '"this file"', '"stage 2"', 'one for each place']) {
    assert.ok(part.includes(needle), `the part says the split check takes ${needle}`)
  }
  assert.ok(part.includes('`gh pr merge`'), 'the part says a first merge can be held back once for each topic that names it')
})

test('the README tells a person that calls made at the same time each wait for the rules, what a call the hook cannot find yet is answered, and that a compaction of any agent hands every agent of the session its topics again', () => {
  const readme = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8')
  const harness = readme.slice(readme.indexOf('\n## The harness plugin\n'))
  const start = harness.indexOf('\n### Rules on demand\n')
  const next = harness.indexOf('\n### ', start + 1)
  const part = harness.slice(start, next === -1 ? undefined : next)

  assert.ok(part.includes(SAME_TIME_LEAD), 'what a call made at the same time as the held one reads is quoted exactly')
  assert.ok(part.includes(NOT_FOUND_LEAD), 'and what a call the hook cannot find in the transcript yet reads')
  for (const needle of ['subagents/agent-<id>.jsonl', '3 seconds', 'no transcript', 'every agent of the session', 'carries no agent id']) {
    assert.ok(part.includes(needle), `the part says ${needle}`)
  }
  assert.ok(!part.includes('as it is already marked handed over'), 'the part no longer says the other calls made at the same time run')
})

test('the README tells a person that a call of the same message as the held one waits for the rules even when the refusal is written before it', () => {
  const readme = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8')
  const harness = readme.slice(readme.indexOf('\n## The harness plugin\n'))
  const start = harness.indexOf('\n### Rules on demand\n')
  const next = harness.indexOf('\n### ', start + 1)
  // Read as one line, as the README wraps its sentences.
  const part = harness.slice(start, next === -1 ? undefined : next).replace(/\s+/g, ' ')

  for (const needle of ['`message.id`', 'while the model is still writing']) {
    assert.ok(part.includes(needle), `the part says ${needle}`)
  }
  assert.ok(!part.includes("runs only when that call's refusal is before it in the agent's own transcript:"), 'the part no longer says the order of the lines alone lets a call run')
})
