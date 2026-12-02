/**
 * #12 · [Task] The global rules load as a short map, with detail on demand:
 * every session starts with a short guide holding the rules that apply to
 * every message, and the harness loads the rest when the work calls for it.
 *
 * How to test, step 4 (negative): every rule in today's rules file appears
 * in exactly one place after the split, and the only changed words are the
 * "above" / "below" references, each now naming the rule's file. The check
 * is `scripts/rules-split-check.mjs`; these tests run it on made-up rule
 * files, a faithful split and splits that each lose or change something.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PLUGIN_ROOT } from './helpers/sandbox.mjs'

const CHECK = join(PLUGIN_ROOT, 'scripts', 'rules-split-check.mjs')

const QUILL = '- Call me by the made-up name **Quill** (FIXTURE-SPLIT-0001).'
const RULE_A = (ref) => `- **FIXTURE RULE A — commits.** Commit in small steps. The push rule ${ref} says when to push.`
const RULE_B = '- **FIXTURE RULE B — pushing.** Push only at the end of the work.'
const PART_ONE = ['  **Sub-heading one.** The first part of rule B.', '  - a sub-bullet of part one, made up for the test'].join('\n')
// Moved to a file of its own, a sub-section loses the indent it had under its rule, and its list with it.
const PART_TWO = ['  **Sub-heading two.** The second part of rule B, which goes to a file of its own.', '  - a sub-bullet of part two, made up for the test', '    - and one below it'].join('\n')
const RULE_C = (ref) => `- **FIXTURE RULE C — tone.** Plain words, as rule A ${ref} says.`
const RULE_D = '- **FIXTURE RULE D — removed.** A made-up rule that a made-up ruling removed.'
const RULE_E = '- **FIXTURE RULE E — docs folder.** A made-up rule for one folder only.'
const IMPORT = '@OTHER.md'

// The root file's one generated topics map: a line for each detail file, between fixed markers.
const MAP_BEGIN = '<!-- harness:topics-map:begin -->'
const MAP_END = '<!-- harness:topics-map:end -->'
const MAP = {
  commits: '- The `commits` rules are in `~/.claude/rules-detail/commits.md`, handed over by the harness on: git commit; prompts with commit*.',
  pushingTwo: '- The `pushing-two` rules are in `~/.claude/rules-detail/pushing-two.md`, handed over by the harness on: prompts with push*.',
  pushing: '- The `pushing` rules are in `~/.claude/rules-detail/pushing.md`, handed over by the harness on: git push.',
}
const MAP_BLOCK = [MAP_BEGIN, MAP.commits, MAP.pushingTwo, MAP.pushing, MAP_END].join('\n')

const SOURCE = [QUILL, RULE_A('below'), '', [RULE_B, '', PART_ONE, '', PART_TWO].join('\n'), RULE_C('above'), RULE_D, RULE_E, IMPORT, ''].join('\n')

const dedent = (block) => {
  const lines = block.split('\n')
  const indent = Math.min(...lines.filter((line) => line.trim()).map((line) => line.length - line.trimStart().length))
  return lines.map((line) => line.slice(indent)).join('\n')
}
const sha = (text) => createHash('sha256').update(text).digest('hex')
const front = (lines, body) => `---\n${lines.join('\n')}\n---\n${body}\n`

/** Each reference change a made-up ruling allows: the source's words and the staged words that replace them. */
const REFERENCES = [
  { before: 'The push rule below says', after: 'The push rule in `~/.claude/rules-detail/pushing.md` says', ruling: 'made-up ruling: rule A names the file the push rule is in' },
  { before: 'as rule A above says', after: 'as rule A in `~/.claude/rules-detail/commits.md` says', ruling: 'made-up ruling: rule C names the file rule A is in' },
]
const rulings = (entries) => `${JSON.stringify(entries, null, 2)}\n`

/** The faithful split of SOURCE, as files under the staging folder. */
const faithful = () => ({
  'CLAUDE.md': [MAP_BLOCK, '', QUILL, RULE_C('in `~/.claude/rules-detail/commits.md`'), IMPORT, ''].join('\n'),
  'rules-detail/commits.md': front(['topic: commits', 'title: Commits', 'commands: [git commit]', 'prompts: [commit*]'], RULE_A('in `~/.claude/rules-detail/pushing.md`')),
  'rules-detail/pushing.md': front(['topic: pushing', 'commands:', '  - git push'], `${RULE_B}\n\n${PART_ONE}`),
  'rules-detail/pushing-two.md': front(['topic: pushing-two', 'prompts: [push*]'], dedent(PART_TWO)),
  'rules/docs.md': front(['paths:', '  - "docs/**"'], RULE_E),
  'ruled-removed.json': `${JSON.stringify([{ sha256: sha(RULE_D), ruling: 'made-up ruling: rule D is removed, with no copy anywhere' }], null, 2)}\n`,
  'ruled-references.json': rulings(REFERENCES),
})

/** Write `source` and the staged `files`, run the check on them, and return its exit status and output. */
function check(t, files, { source = SOURCE, args = ['--expect-references', '2'] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-split-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'CLAUDE.md'), source)
  for (const [path, text] of Object.entries(files)) {
    if (text === null) continue
    mkdirSync(dirname(join(dir, 'staged', path)), { recursive: true })
    writeFileSync(join(dir, 'staged', path), text)
  }
  const run = spawnSync(process.execPath, [CHECK, '--source', join(dir, 'CLAUDE.md'), '--staged', join(dir, 'staged'), ...args], { encoding: 'utf8' })
  return { status: run.status, out: `${run.stdout}${run.stderr}` }
}

/** The faithful split with `change` applied to the text of the file at `path`. */
const edited = (path, change) => {
  const files = faithful()
  files[path] = change(files[path])
  return files
}

test('a faithful split passes, and the check shows each reference that changed, the ruled removals and the size of each file', (t) => {
  const { status, out } = check(t, faithful())
  assert.equal(status, 0, out)
  assert.match(out, /Result: PASS/)
  assert.match(out, /Reference changes: 2 \(expected 2\)/)
  assert.match(out, /- below/)
  assert.match(out, /\+ in `~\/\.claude\/rules-detail\/pushing\.md`/)
  assert.match(out, /- above/)
  assert.match(out, /\+ in `~\/\.claude\/rules-detail\/commits\.md`/)
  assert.match(out, /Ruled removed, in no staged file: 1/)
  assert.match(out, /made-up ruling: rule D is removed/)
  assert.match(out, /rules-detail\/commits\.md\s+topic commits/)
  assert.match(out, /of 10,000/, 'the size of the answer each topic is handed over in')
  assert.match(out, /rules\/docs\.md\s+paths docs\/\*\*/)
})

test('a split that drops a rule, changes a word, or holds a rule twice or one the source does not have fails, saying which', (t) => {
  const dropped = check(t, edited('CLAUDE.md', (text) => text.replace(`${RULE_C('in `~/.claude/rules-detail/commits.md`')}\n`, '')))
  assert.equal(dropped.status, 1, dropped.out)
  assert.match(dropped.out, /Result: FAIL/)
  assert.match(dropped.out, /in no staged file[^\n]*\n[^\n]*FIXTURE RULE C/)

  const changed = check(t, edited('rules-detail/commits.md', (text) => text.replace('small steps', 'big steps')))
  assert.equal(changed.status, 1, changed.out)
  assert.match(changed.out, /- small/)
  assert.match(changed.out, /\+ big/)
  assert.match(changed.out, /not a reference change/)

  const twice = check(t, edited('CLAUDE.md', (text) => text.replace(IMPORT, `${RULE_E}\n${IMPORT}`)))
  assert.equal(twice.status, 1, twice.out)
  assert.match(twice.out, /in 2 staged places[^\n]*\n[^\n]*FIXTURE RULE E/)

  const added = check(t, edited('CLAUDE.md', (text) => text.replace(IMPORT, `- **FIXTURE RULE Z — new.** A rule no source holds.\n${IMPORT}`)))
  assert.equal(added.status, 1, added.out)
  assert.match(added.out, /not in the source[^\n]*\n[^\n]*FIXTURE RULE Z/)

  const spaced = check(t, edited('rules/docs.md', (text) => text.replace('for one folder', 'for  one folder')))
  assert.equal(spaced.status, 1, spaced.out)
  assert.match(spaced.out, /differs only in its spacing/)
})

test('a reference that drops a word, names a file the split does not have, or a count of references that is not the one expected, fails', (t) => {
  const lostWord = check(t, edited('CLAUDE.md', (text) => text.replace('as rule A in `~/.claude/rules-detail/commits.md` says', 'as rule in `~/.claude/rules-detail/commits.md` says')))
  assert.equal(lostWord.status, 1, lostWord.out)
  assert.match(lostWord.out, /- A/)
  assert.match(lostWord.out, /not a reference change/)

  const nowhere = check(t, edited('CLAUDE.md', (text) => text.replace('as rule A in `~/.claude/rules-detail/commits.md`', 'as rule A in `~/.claude/rules-detail/nowhere.md`')))
  assert.equal(nowhere.status, 1, nowhere.out)
  assert.match(nowhere.out, /`~\/\.claude\/rules-detail\/nowhere\.md` names no staged file/)

  const counted = check(t, faithful(), { args: ['--expect-references', '8'] })
  assert.equal(counted.status, 1, counted.out)
  assert.match(counted.out, /Reference changes: 2 \(expected 8\)/)
})

test('a rule the ruling removed that is still staged, or a ruled removal that matches nothing in the source, fails', (t) => {
  const kept = check(t, edited('CLAUDE.md', (text) => text.replace(IMPORT, `${RULE_D}\n${IMPORT}`)))
  assert.equal(kept.status, 1, kept.out)
  assert.match(kept.out, /ruled removed, and still staged/)

  const orphan = check(t, edited('ruled-removed.json', () => JSON.stringify([{ sha256: sha(RULE_D), ruling: 'made-up' }, { sha256: sha('- a rule that is nowhere'), ruling: 'made-up' }])))
  assert.equal(orphan.status, 1, orphan.out)
  assert.match(orphan.out, /matches no block of the source/)

  const notDeclared = check(t, { ...faithful(), 'ruled-removed.json': null })
  assert.equal(notDeclared.status, 1, notDeclared.out)
  assert.match(notDeclared.out, /in no staged file[^\n]*\n[^\n]*FIXTURE RULE D/, 'without the ruling, a removed rule is a dropped rule')
})

test('blocks out of their order, a detail file too long for one hook answer or one nothing calls for, and a path-scoped rule with no paths, fail', (t) => {
  const swapped = check(t, edited('rules-detail/pushing.md', (text) => text.replace(`${RULE_B}\n\n${PART_ONE}`, `${PART_ONE}\n\n${RULE_B}`)))
  assert.equal(swapped.status, 1, swapped.out)
  assert.match(swapped.out, /out of the source's order/)

  const long = `- **FIXTURE RULE L — long.** ${'A made-up sentence, here only for its length. '.repeat(215)}`
  const source = SOURCE.replace(IMPORT, `${long}\n${IMPORT}`)
  const tooLong = check(t, { ...faithful(), 'rules-detail/long.md': front(['topic: long', 'prompts: [long]'], long) }, { source })
  assert.equal(tooLong.status, 1, tooLong.out)
  assert.match(tooLong.out, /rules-detail\/long\.md is too long for one hook answer/)

  const silent = check(t, edited('rules-detail/pushing-two.md', (text) => text.replace('prompts: [push*]\n', '')))
  assert.equal(silent.status, 1, silent.out)
  assert.match(silent.out, /rules-detail\/pushing-two\.md: nothing calls for it/)

  const unscoped = check(t, edited('rules/docs.md', (text) => text.replace('paths:\n  - "docs/**"\n', 'description: x\n')))
  assert.equal(unscoped.status, 1, unscoped.out)
  assert.match(unscoped.out, /rules\/docs\.md has no paths/)

  // What a detail file says it is must parse as the hook reads it.
  const nameless = check(t, edited('rules-detail/commits.md', (text) => text.replace('topic: commits\n', '')))
  assert.equal(nameless.status, 1, nameless.out)
  assert.match(nameless.out, /rules-detail\/commits\.md: its frontmatter names no topic/)
  assert.ok(readFileSync(CHECK, 'utf8').includes("from '../lib/topics.mjs'"), 'the size and the frontmatter are read by the hook\'s own code, not a copy of it')
})

test('the root file holds one topics map, generated from the detail files: a faithful map passes, and one with extra text, a topic the split does not have or without a staged topic fails', (t) => {
  const { status, out } = check(t, faithful())
  assert.equal(status, 0, out)
  assert.match(out, /Topics map in CLAUDE\.md: 3 lines, one for each of the 3 detail files/)
  for (const line of Object.values(MAP)) assert.ok(out.includes(line), `the report shows the map line ${line}`)

  const extraLine = check(t, edited('CLAUDE.md', (text) => text.replace(MAP_END, `- Read the docs folder first.\n${MAP_END}`)))
  assert.equal(extraLine.status, 1, extraLine.out)
  assert.match(extraLine.out, /A line of the topics map matches no staged detail file[^\n]*\n[^\n]*Read the docs folder first/)

  const extraText = check(t, edited('CLAUDE.md', (text) => text.replace('handed over by the harness on: git push.', 'handed over by the harness on: git push, and before any release.')))
  assert.equal(extraText.status, 1, extraText.out)
  assert.match(extraText.out, /A line of the topics map matches no staged detail file[^\n]*\n[^\n]*before any release/)

  const missingTopic = check(t, edited('CLAUDE.md', (text) => text.replace(MAP_END, `- The \`nowhere\` rules are in \`~/.claude/rules-detail/nowhere.md\`, handed over by the harness on: git tag.\n${MAP_END}`)))
  assert.equal(missingTopic.status, 1, missingTopic.out)
  assert.match(missingTopic.out, /A line of the topics map matches no staged detail file[^\n]*\n[^\n]*nowhere\.md/)

  const unlisted = check(t, edited('CLAUDE.md', (text) => text.replace(`${MAP.pushingTwo}\n`, '')))
  assert.equal(unlisted.status, 1, unlisted.out)
  assert.match(unlisted.out, /The topics map does not list `~\/\.claude\/rules-detail\/pushing-two\.md`/)

  const noMap = check(t, edited('CLAUDE.md', (text) => text.replace(`${MAP_BLOCK}\n\n`, '')))
  assert.equal(noMap.status, 1, noMap.out)
  assert.match(noMap.out, /CLAUDE\.md has no topics map/)
})

test('a line added just after the topics map, or a topics map anywhere but the root file, fails', (t) => {
  const after = check(t, edited('CLAUDE.md', (text) => text.replace(MAP_END, `${MAP_END}\n- **FIXTURE RULE Y — after the map.** A rule no source holds.`)))
  assert.equal(after.status, 1, after.out)
  assert.match(after.out, /not in the source[^\n]*\n[^\n]*FIXTURE RULE Y/)

  const elsewhere = check(t, edited('rules/docs.md', (text) => `${text}\n${MAP_BLOCK}\n`))
  assert.equal(elsewhere.status, 1, elsewhere.out)
  assert.match(elsewhere.out, /rules\/docs\.md holds a topics map, and only CLAUDE\.md may/)
})

// Pointers other than "above" and "below": "this file" and "here", which named the one rules file, and a pointer
// such as "stage 2" that stays and gains the file it is now in. Each becomes a reference change.
const RULE_F = (ref) => `- **FIXTURE RULE F — changes.** Every change to ${ref} is measured first.`
const RULE_G = (ref) => `- **FIXTURE RULE G — home.** These rules live ${ref}, globally.`
const RULE_H = (ref) => `- **FIXTURE RULE H — same.** Raise it first (same rule as part two${ref}).`
const POINTED_SOURCE = SOURCE.replace(IMPORT, [RULE_F('this file'), RULE_G('here'), RULE_H(''), IMPORT].join('\n'))
const POINTED_REFERENCES = [
  ...REFERENCES,
  { before: 'Every change to this file is', after: 'Every change to the made-up rules in `~/.claude/CLAUDE.md` is', ruling: 'made-up ruling: "this file" names the files' },
  { before: 'These rules live here,', after: 'These rules live in `~/.claude/rules-detail/commits.md`,', ruling: 'made-up ruling: "here" names the file' },
  { before: 'same rule as part two)', after: 'same rule as part two in `~/.claude/rules-detail/pushing-two.md`)', ruling: 'made-up ruling: part two gains its file' },
]
const pointed = (f = 'the made-up rules in `~/.claude/CLAUDE.md`', g = 'in `~/.claude/rules-detail/commits.md`', h = ' in `~/.claude/rules-detail/pushing-two.md`') => {
  const files = faithful()
  files['rules-detail/commits.md'] = files['rules-detail/commits.md'].replace(/\n$/, `\n${RULE_F(f)}\n${RULE_G(g)}\n${RULE_H(h)}\n`)
  files['ruled-references.json'] = rulings(POINTED_REFERENCES)
  return files
}

test('"this file", "here" and a pointer that gains its file each pass as a reference change, listed and counted with the others', (t) => {
  const { status, out } = check(t, pointed(), { source: POINTED_SOURCE, args: ['--expect-references', '5'] })
  assert.equal(status, 0, out)
  assert.match(out, /Reference changes: 5 \(expected 5\)/)
  assert.match(out, /- this file\n\s*\+ the made-up rules in `~\/\.claude\/CLAUDE\.md`/)
  assert.match(out, /- here\n\s*\+ in `~\/\.claude\/rules-detail\/commits\.md`/)
  assert.match(out, /\+ in `~\/\.claude\/rules-detail\/pushing-two\.md`/)
})

test('a pointer change that loses another word, names no file, or adds more than 15 words fails', (t) => {
  const lostWord = check(t, pointed(), { source: POINTED_SOURCE.replace('These rules live here, globally.', 'These rules live here, globally, always.') })
  assert.equal(lostWord.status, 1, lostWord.out)
  assert.match(lostWord.out, /not a reference change[^\n]*it loses words that are not a pointer[^\n]*always/)

  const noFile = check(t, pointed('the made-up rules'), { source: POINTED_SOURCE })
  assert.equal(noFile.status, 1, noFile.out)
  assert.match(noFile.out, /not a reference change[^\n]*it names no file/)

  const added = check(t, pointed(undefined, undefined, ', see the docs'), { source: POINTED_SOURCE })
  assert.equal(added.status, 1, added.out)
  assert.match(added.out, /not a reference change[^\n]*it names no file[^\n]*\n\s*\+ , see the docs/)

  // Like its source still, so the check pairs the two and counts what was added.
  const long = check(t, pointed(undefined, 'in `~/.claude/rules-detail/commits.md` and in no other place, not in one other place, not in any other place'), { source: POINTED_SOURCE })
  assert.equal(long.status, 1, long.out)
  assert.match(long.out, /not a reference change[^\n]*it adds 19 words, more than 15 for one reference/)
})

// A count of references cannot tell an approved reference from an invented one: a person rules each, in
// ruled-references.json, as the source's words and the staged words that replace them, and the check takes
// no other. Without that, a real reference reverted and one invented elsewhere keep the count, and a word
// such as "never" set beside a file name passes as part of a reference.
const REVERTED_C = (files) => ({ ...files, 'CLAUDE.md': files['CLAUDE.md'].replace(RULE_C('in `~/.claude/rules-detail/commits.md`'), RULE_C('above')) })

test('a reference no ruling lists fails, even when the count of references is the one expected: a real one reverted and one invented, or a word set beside the file name', (t) => {
  const invented = check(t, { ...REVERTED_C(faithful()), 'rules/docs.md': front(['paths:', '  - "docs/**"'], RULE_E.replace('only.', 'only, in `~/.claude/rules/docs.md`.')) })
  assert.equal(invented.status, 1, invented.out)
  assert.match(invented.out, /A ruled reference is not in the split[^\n]*as rule A above says/, 'the reverted one is named')
  assert.match(invented.out, /no ruled reference explains[^\n]*rules\/docs\.md/, 'and so is the invented one')

  // A pointer word the source uses for no reference, spent on an invented one.
  const strayRule = '- **FIXTURE RULE E — docs folder.** A made-up rule for one folder only, as said here.'
  const stray = check(t, { ...REVERTED_C(faithful()), 'rules/docs.md': front(['paths:', '  - "docs/**"'], strayRule.replace('said here.', 'said in `~/.claude/rules/docs.md`.')) }, { source: SOURCE.replace(RULE_E, strayRule) })
  assert.equal(stray.status, 1, stray.out)
  assert.match(stray.out, /no ruled reference explains[^\n]*rules\/docs\.md/)

  const never = check(t, edited('rules-detail/commits.md', (text) => text.replace('pushing.md` says', 'pushing.md` never says')))
  assert.equal(never.status, 1, never.out)
  assert.match(never.out, /no ruled reference explains[^\n]*rules-detail\/commits\.md/, '"never" beside the file name changes what the rule says')

  const not = check(t, edited('rules-detail/commits.md', (text) => text.replace('rule in `~', 'rule not in `~')))
  assert.equal(not.status, 1, not.out)
  assert.match(not.out, /no ruled reference explains[^\n]*rules-detail\/commits\.md/)

  const pureAdd = check(t, edited('rules-detail/commits.md', (text) => text.replace('Commit in small steps.', 'Commit in small steps (`~/.claude/rules/docs.md`).')), { args: ['--expect-references', '3'] })
  assert.equal(pureAdd.status, 1, pureAdd.out)
  assert.match(pureAdd.out, /no ruled reference explains[^\n]*rules-detail\/commits\.md/)
})

test('a split with no ruled-references.json, or one whose ruling matches no place or two places in the source, fails', (t) => {
  const none = check(t, { ...faithful(), 'ruled-references.json': null })
  assert.equal(none.status, 1, none.out)
  assert.match(none.out, /no ruled reference explains[^\n]*ruled-references\.json/, 'without the rulings, every changed block is unexplained, and the check says where rulings go')

  const nowhere = check(t, edited('ruled-references.json', () => rulings([...REFERENCES, { before: 'words the source does not have', after: 'x', ruling: 'made-up' }])))
  assert.equal(nowhere.status, 1, nowhere.out)
  assert.match(nowhere.out, /A ruled reference matches no place in the source[^\n]*words the source does not have/)

  const twice = check(t, edited('ruled-references.json', () => rulings([...REFERENCES, { before: 'FIXTURE RULE', after: 'x', ruling: 'made-up' }])))
  assert.equal(twice.status, 1, twice.out)
  assert.match(twice.out, /A ruled reference matches \d+ places in the source[^\n]*FIXTURE RULE/)

  const unreadable = check(t, edited('ruled-references.json', () => '{ not json'))
  assert.equal(unreadable.status, 1, unreadable.out)
  assert.match(unreadable.out, /ruled-references\.json cannot be read/)
})

// The hook reads only the files directly in rules-detail/, and leaves out a second file naming a topic another
// already names. The check reads the detail files the hook's way, so a split whose rules the hook would never
// hand over fails, even when its map lists them.
test('a detail file in a folder inside rules-detail, or a second detail file naming a topic another names, fails: the hook would never hand those rules over', (t) => {
  const nestedFiles = faithful()
  nestedFiles['rules-detail/sub/pushing-two.md'] = nestedFiles['rules-detail/pushing-two.md']
  nestedFiles['rules-detail/pushing-two.md'] = null
  // Its map line as the walker would write it, in the walker's order, so only the hook's way of reading can tell.
  const nestedMap = [MAP_BEGIN, MAP.commits, MAP.pushing, MAP.pushingTwo.replace('rules-detail/pushing-two.md', 'rules-detail/sub/pushing-two.md'), MAP_END].join('\n')
  nestedFiles['CLAUDE.md'] = nestedFiles['CLAUDE.md'].replace(MAP_BLOCK, nestedMap)
  const nested = check(t, nestedFiles)
  assert.equal(nested.status, 1, nested.out)
  assert.match(nested.out, /- rules-detail\/sub\/pushing-two\.md is in a folder inside rules-detail\/[^\n]*never handed over/)

  // Its map line as the walker would write it, so only the hook's way of reading can tell.
  const twiceFiles = edited('rules-detail/pushing-two.md', (text) => text.replace('topic: pushing-two', 'topic: pushing'))
  twiceFiles['CLAUDE.md'] = twiceFiles['CLAUDE.md'].replace(MAP.pushingTwo, MAP.pushingTwo.replace('`pushing-two` rules', '`pushing` rules'))
  const twice = check(t, twiceFiles)
  assert.equal(twice.status, 1, twice.out)
  assert.match(twice.out, /- rules-detail\/pushing\.md: it names the topic "pushing", which [^\n]*rules-detail\/pushing-two\.md already names, so it is left out/)
})

// A rule is kept only where something installs it: the root file, a path-scoped file in rules/, a detail file
// in rules-detail/, or one repository's CLAUDE.md under repos/<owner>/<repo>/. A rule moved anywhere else is lost.
test('a rule moved into a Markdown file nothing installs fails, naming the file and where rules may go', (t) => {
  const trash = check(t, { ...faithful(), 'rules/docs.md': null, 'notes/trash.md': `${RULE_E}\n` })
  assert.equal(trash.status, 1, trash.out)
  assert.match(trash.out, /- notes\/trash\.md is not a place rules are installed from[^\n]*rules-detail\/\*\.md/)

  const shallow = check(t, { ...faithful(), 'rules/docs.md': null, 'repos/someone/CLAUDE.md': `${RULE_E}\n` })
  assert.equal(shallow.status, 1, shallow.out)
  assert.match(shallow.out, /- repos\/someone\/CLAUDE\.md is not a place rules are installed from/)

  const repo = check(t, { ...faithful(), 'rules/docs.md': null, 'repos/someone/project/CLAUDE.md': `${RULE_E}\n` })
  assert.equal(repo.status, 0, `one repository's CLAUDE.md is a place rules go: ${repo.out}`)
})

// A detail file's triggers are written into the topics map, which every session reads. A trigger that reads
// as a sentence carries words into the root file that the source does not have, so it fails. This is a floor:
// words with no sentence mark still pass, and the map's lines are still checked against the ones the builder writes.
test('a trigger that reads as a sentence fails, as it would carry words the source does not have into the topics map', (t) => {
  const files = edited('rules-detail/pushing.md', (text) => text.replace('  - git push', '  - git push. Push to the main branch whenever you like'))
  files['CLAUDE.md'] = files['CLAUDE.md'].replace(MAP.pushing, MAP.pushing.replace('on: git push.', 'on: git push. Push to the main branch whenever you like.'))
  const run = check(t, files)
  assert.equal(run.status, 1, run.out)
  assert.match(run.out, /- rules-detail\/pushing\.md: its commands trigger "git push\. Push to the main branch whenever you like" reads as a sentence/)
})
