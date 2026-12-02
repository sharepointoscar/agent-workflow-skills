/**
 * #12 · [Task] The global rules load as a short map, with detail on demand:
 * every session starts with a short guide holding the rules that apply to
 * every message, and the harness loads the rest when the work calls for it.
 *
 * Claude Code caps the text one hook adds at 10,000 characters; longer text
 * is moved to a file Claude is not asked to read, with a preview of the start
 * in its place (its hooks documentation, quoted on the issue). So the topics
 * hook never hands over more than 10,000 characters in one answer. A detail
 * file too long for that is never cut: the agent is told where it is and to
 * read it whole, and the person and the error log are told it is too long.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { COMMITS, bashPayload, promptPayload, runTopicsHook, topicsErrors, writeDetail } from './helpers/topics.mjs'

const LIMIT = 10000

/** A made-up detail file of `size` characters of body, ending in a marker that shows whether it arrived whole. */
const sized = (topic, size, front) => {
  const end = `FIXTURE-END-OF-${topic.toUpperCase()}`
  const line = `- FIXTURE-${topic.toUpperCase()}: a made-up rule, here only for its length.\n`
  const body = (line.repeat(Math.ceil(size / line.length))).slice(0, size - end.length - 1) + `\n${end}`
  return { file: `${topic}.md`, topic, title: `Fixture ${topic}`, front: [`topic: ${topic}`, `title: Fixture ${topic}`, ...front], body, end }
}

test('a detail file over 10,000 characters is never cut: the agent is told to read it whole, and the person and the error log are told it is too long', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  const huge = sized('huge', 10500, ['prompts: [huge]', 'commands: [make]'])
  assert.equal(huge.body.length, 10500)
  writeDetail(box, huge)
  writeDetail(box, COMMITS)

  const asked = runTopicsHook(box, promptPayload({ cwd: repo, prompt: 'start the huge job, then commit' }))
  assert.ok(asked.context, 'the prompt is answered')
  assert.ok(asked.context.length <= LIMIT, `the text added is at most ${LIMIT} characters: ${asked.context.length}`)
  assert.ok(!asked.context.includes('FIXTURE-HUGE'), 'no part of the long file is handed over: a part would read as the whole')
  assert.match(asked.context, /~\/\.claude\/rules-detail\/huge\.md/, 'the agent is told where it is')
  assert.match(asked.context, /10,500 characters/, 'how long it is')
  assert.match(asked.context, /Read/, 'and to read it with the Read tool')
  assert.ok(asked.context.includes(COMMITS.body), 'the other topic the prompt names still comes whole')
  assert.match(asked.toldPerson ?? '', /huge\.md is 10,500 characters/, 'the person is told the file is too long')
  const logged = topicsErrors(box)
  assert.equal(logged.length, 1, 'and so is the error log, once')
  assert.equal(logged[0].file, '~/.claude/rules-detail/huge.md')
  assert.match(logged[0].error, /10,500 characters/)

  assert.equal(runTopicsHook(box, promptPayload({ cwd: repo, prompt: 'the huge job again' })).answer, null, 'it is said once, not on every prompt')

  const other = 'cccccccc-2222-4333-8444-555555555555'
  const refused = runTopicsHook(box, bashPayload(repo, 'make all', { sessionId: other }))
  assert.ok(refused.denied, 'the backstop holds the call back the same way')
  assert.ok(refused.denied.length <= LIMIT && !refused.denied.includes('FIXTURE-HUGE'), 'with no part of the file')
  assert.match(refused.denied, /~\/\.claude\/rules-detail\/huge\.md/)
  assert.match(refused.toldPerson ?? '', /huge\.md is 10,500 characters/)
  assert.equal(runTopicsHook(box, bashPayload(repo, 'make all', { sessionId: other })).answer, null, 'and the same call then runs')
})

test('topics that each fit but together pass 10,000 characters are handed over in turn, each whole, and the rest are named', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/12-topics')
  const alpha = sized('alpha', 6000, ['prompts: [alpha]', 'commands: [make]'])
  const beta = sized('beta', 6000, ['prompts: [beta]', 'commands: [make]'])
  writeDetail(box, alpha)
  writeDetail(box, beta)

  const asked = runTopicsHook(box, promptPayload({ cwd: repo, prompt: 'alpha and beta' }))
  assert.ok(asked.context.length <= LIMIT, `at most ${LIMIT} characters: ${asked.context.length}`)
  assert.ok(asked.context.includes(alpha.body), 'the first topic comes whole')
  assert.ok(!asked.context.includes('FIXTURE-BETA'), 'the second does not come in part')
  assert.match(asked.context, /~\/\.claude\/rules-detail\/beta\.md/, 'it is named, with its file')
  assert.ok(runTopicsHook(box, promptPayload({ cwd: repo, prompt: 'now beta' })).context?.includes(beta.body), 'and comes whole the next time it is called for')

  const other = 'dddddddd-2222-4333-8444-555555555555'
  const first = runTopicsHook(box, bashPayload(repo, 'make', { sessionId: other }))
  assert.ok(first.denied.length <= LIMIT && first.denied.includes(alpha.body) && !first.denied.includes('FIXTURE-BETA'), 'a call that needs both gets the first whole')
  assert.match(first.denied, /beta\.md/, 'and is told the second comes with the next attempt')
  const second = runTopicsHook(box, bashPayload(repo, 'make', { sessionId: other }))
  assert.ok(second.denied?.includes(beta.body), 'which brings it')
  assert.equal(runTopicsHook(box, bashPayload(repo, 'make', { sessionId: other })).answer, null, 'and then the call runs')
  assert.deepEqual(topicsErrors(box), [])
})
