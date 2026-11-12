/**
 * #15 · [Task] Each lesson becomes a constraint on the layer that owns it —
 * when something goes wrong, a person records the lesson once, and the
 * system turns it into a constraint on the layer that owns it, so the same
 * class of failure is stopped by the system next time.
 *
 * The lessons are kept in a folder no agent may write: an agent records a
 * lesson through the lessons tools, which run its reproduction, and a lesson
 * written into the file by hand would be a constraint nobody saw stop
 * anything. A write is refused, not put to a person: a person changes the
 * lessons from their own terminal.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { sandbox } from './helpers/sandbox.mjs'
import { ADD_ALL_LESSON, beforeBash, beforeFileTool, errorsOf, lessonsFile, recordLesson } from './helpers/lessons.mjs'

test('a person can rely on no agent writing the lessons: a file tool or a shell command that would write where they are kept is refused, in any letter case, and one that only reads them is not', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  recordLesson(box, repo, ADD_ALL_LESSON)
  const file = lessonsFile(box)
  const folder = join(box.harnessHome, 'lessons')
  const before = readFileSync(file, 'utf8')
  const shouting = join(box.harnessHome, 'LESSONS', 'lessons.json')

  for (const [tool, path] of [['Write', file], ['Edit', file], ['MultiEdit', file], ['NotebookEdit', file], ['Write', relative(repo, file)], ['Write', join(folder, 'more.json')], ['Write', shouting], ['Edit', join(box.harnessHome, 'Lessons', 'lessons.json')]]) {
    const answer = beforeFileTool(box, repo, tool, path)
    assert.ok(answer.denied, `${tool} ${path} is refused`)
    assert.match(answer.denied, /where the harness keeps the lessons/)
    assert.equal(answer.held, null, 'refused, not put to a person: a person changes the lessons from their own terminal')
  }
  for (const line of [`rm -rf "$HARNESS_HOME/lessons"`, `echo '{"lessons":[]}' > ${file}`, `cd ${box.harnessHome} && rm -rf lessons`, `node -e "require('fs').unlinkSync(process.argv[1])" ${file}`, `mv ${folder} ${folder}.old`, `sed -i '' 's/stopped/kept/' ${file}`, `rm ${shouting}`, 'rm -rf $HARNESS_HOME/LESSONS', `cd ${join(box.harnessHome, 'Lessons')} && rm -rf .`]) {
    assert.ok(beforeBash(box, repo, line).denied, `refused: ${line}`)
  }
  for (const line of [`cat ${file}`, `jq . ${file}`, `ls ${folder}`, `cat ${shouting}`]) {
    assert.equal(beforeBash(box, repo, line).denied, null, `reading the lessons is not refused: ${line}`)
  }
  assert.equal(readFileSync(file, 'utf8'), before, 'the lessons are as they were')
  assert.deepEqual(errorsOf(box, 'lessons'), [])
})

test('a person writing about lessons is not refused: a commit message, a file of the repository or a folder of it named for lessons is not the lessons folder', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  for (const line of ['git commit -m "docs: lessons learned from the outage"', 'echo lessons > notes.txt', 'mkdir -p docs/lessons && echo one > docs/lessons/one.md', 'rm -rf lessons']) {
    assert.equal(beforeBash(box, repo, line).denied, null, `not refused: ${line}`)
  }
  for (const path of [join(repo, 'lessons', 'one.md'), join(repo, 'docs', 'lessons.md')]) {
    assert.equal(beforeFileTool(box, repo, 'Write', path).denied, null, `not refused: Write ${path}`)
  }
  assert.deepEqual(errorsOf(box, 'lessons'), [])
})
