/**
 * #15 · [Task] Each lesson becomes a constraint on the layer that owns it —
 * when something goes wrong, a person records the lesson once, and the
 * system turns it into a constraint on the layer that owns it, so the same
 * class of failure is stopped by the system next time.
 *
 * A lesson kept as an entry in a rules file counts as an artifact only where
 * a mechanical check can see it: the file is the global rules file, whose
 * version every receipt records, or one the agent's own transcript shows was
 * loaded, whose hash the receipt records too; and the file holds the entry
 * word for word. A rules-file entry refuses nothing, so its reproduction is
 * never run. A lesson that changes the global rules is kept only on a
 * measured gain: it stays awaiting baseline until a person records the
 * comparison's result, at the approval prompt. The harness does not run the
 * comparison; it records what the person says it showed.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sandbox } from './helpers/sandbox.mjs'
import { DECIDED, SESSION, transcriptOf } from './helpers/check.mjs'
import { callLessons, listLessons, readLessonsFile } from './helpers/lessons.mjs'
import { Transcript } from './helpers/transcript.mjs'

const ENTRY = 'Never stage files with `git add .`; add each by its path.'

const RULES_LESSON = {
  failure: 'An agent staged every file with `git add .`, and nothing in the rules it read said not to.',
  class: 'staging files nobody named',
  layer: 'harness: memory',
  artifact: { kind: 'memory', file: '~/.claude/CLAUDE.md', entry: ENTRY },
  reproduction: { command: 'git add .' },
}

test('a person can rely on a lesson that changes the global rules staying awaiting baseline until a person records the comparison result at the approval prompt', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  box.writeRules(`# Rules\n\n- ${ENTRY}\n`)

  const recorded = callLessons(box, repo, 'record', RULES_LESSON)
  assert.equal(recorded.held, null, 'recording it accepts nothing, so it is not put to a person')
  assert.equal(recorded.isError, false, recorded.text)
  assert.match(recorded.text, /^Lesson `lesson-1` recorded, awaiting baseline/)
  let listed = listLessons(box, repo)
  assert.match(listed, /1 awaiting baseline/)
  assert.match(listed, /Reproduction: the command `git add \.`: not run, as an entry in a rules file refuses nothing/)

  const absent = callLessons(box, repo, 'baseline', { lesson: 'lesson-1', result: 'gain' }, { person: 'absent' })
  assert.ok(absent.held, 'the result of the comparison is held for a person')
  assert.match(absent.held, /measured gain/)
  assert.match(listLessons(box, repo), /1 awaiting baseline/, 'with nobody there it stays awaiting baseline')

  const byMode = callLessons(box, repo, 'baseline', { lesson: 'lesson-1', result: 'gain' }, { decided: DECIDED.MODE })
  assert.equal(byMode.isError, false, byMode.text)
  listed = listLessons(box, repo)
  assert.match(listed, /1 awaiting baseline/, 'a result the permission mode let through is not a person recording it')
  assert.match(listed, /the result recorded does not count: the transcript records the tool call \S+ as let through by the settings/)

  const kept = callLessons(box, repo, 'baseline', { lesson: 'lesson-1', result: 'gain', note: 'Fewer review findings on all three baseline tasks.' })
  assert.ok(kept.held)
  assert.equal(kept.isError, false, kept.text)
  listed = listLessons(box, repo)
  assert.match(listed, /0 awaiting baseline/)
  assert.match(listed, /Kept on a measured gain, recorded by a person at the approval prompt: "Fewer review findings on all three baseline tasks\."/)
})

test('a person can rely on a rules-file entry counting as an artifact only where a mechanical check can see it: an entry the file does not hold, or a file no receipt records, is refused', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  box.writeRules('# Rules\n\n- Something else entirely.\n')

  const missing = callLessons(box, repo, 'record', RULES_LESSON)
  assert.equal(missing.isError, true, missing.text)
  assert.match(missing.text, /~\/\.claude\/CLAUDE\.md does not hold the entry word for word/)

  const unseen = callLessons(box, repo, 'record', { ...RULES_LESSON, artifact: { kind: 'memory', file: join(repo, 'NOTES.md'), entry: ENTRY } })
  assert.equal(unseen.isError, true, unseen.text)
  assert.match(unseen.text, /is not a file a mechanical check can see/)
  assert.equal(readLessonsFile(box), null, 'nothing is stored')
})

test('a person can rely on an entry in a loaded rules file other than the global rules being guidance only: it is put to them at the approval prompt, never counted as enforced, and listed as unenforced', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  const project = join(repo, 'CLAUDE.md')
  writeFileSync(project, `# Project\n\n- ${ENTRY}\n`)
  new Transcript({ sessionId: SESSION, cwd: repo, branch: 'feat/15-lessons' })
    .instructions([{ path: project, type: 'Project', content: `# Project\n\n- ${ENTRY}\n` }])
    .prompt('Record the lesson about staging every file.')
    .write(transcriptOf(box))
  const lesson = { ...RULES_LESSON, artifact: { kind: 'memory', file: project, entry: ENTRY } }

  const absent = callLessons(box, repo, 'record', lesson, { person: 'absent' })
  assert.ok(absent.held, 'an entry outside the global rules is held for a person')
  assert.match(absent.held, /accept a lesson as guidance only: its artifact, the entry .* refuses nothing, so nothing stops this failure/)
  assert.equal(readLessonsFile(box), null, 'with nobody there to approve it, nothing is stored')

  const approved = callLessons(box, repo, 'record', lesson)
  assert.ok(approved.held)
  assert.equal(approved.isError, false, approved.text)
  assert.match(approved.text, /^Lesson `lesson-1` recorded as guidance only/)
  assert.equal(readLessonsFile(box).lessons[0].accepted_as, 'guidance only', 'it is kept as guidance only, not as a rules change')

  const listed = listLessons(box, repo)
  assert.match(listed, /1 lesson recorded: 0 enforced, 0 not stopped now, 0 awaiting baseline, 1 unenforced \(guidance only\)/)
  const unenforced = listed.slice(listed.indexOf('Unenforced, guidance only:'))
  assert.notEqual(listed.indexOf('Unenforced, guidance only:'), -1, listed)
  assert.ok(unenforced.includes(`in ${project}, which holds it now`), unenforced)
  assert.match(unenforced, /accepted as guidance only by a person at the approval prompt/)
})
