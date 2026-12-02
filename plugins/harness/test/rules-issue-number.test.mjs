/**
 * #8 · [Task] Mechanical rules are refused at the tool call and at the end of a turn.
 *
 * What counts as naming an issue by its number alone. Each case is a last
 * message an agent might end a turn with, and the numbers in it that have no
 * title after them.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bareIssueNumbers, STATUS_WORDS } from '../lib/rules/issue-number.mjs'

const bare = (message) => bareIssueNumbers(message).map((found) => found.number)

test('an issue number is titled when its title follows it, in each of the ways a person writes one', () => {
  const titled = [
    'fixed #12 · Title',
    'fixed #12 · title in lower case',
    '#12: Upload endpoint',
    '#12 — Upload endpoint',
    '#12 – Upload endpoint',
    '#12 - Upload endpoint',
    '#12 Upload endpoint — multi-file',
    '#8 · [Task] Mechanical rules are refused at the tool call',
    '#8 [Task] Mechanical rules are refused at the tool call',
    '#12 · `upload` endpoint',
    '**#12** · Upload endpoint',
    '**#12 · Upload endpoint**',
    '[#12](https://github.com/acme/shop/issues/12) · Upload endpoint',
    '[#12 · Upload endpoint](https://github.com/acme/shop/issues/12)',
    '| #12 | Upload endpoint | a person uploads several files at once | Done |',
    'acme/shop#12 · Upload endpoint',
    'Closes #12 · Upload endpoint, and #13 · Download endpoint.',
  ]
  for (const message of titled) assert.deepEqual(bare(message), [], message)
})

test('an issue number with nothing after it, or with something that is not a title, is bare', () => {
  const cases = [
    ['fixed #12', ['#12']],
    ['fixed #12.', ['#12']],
    ['fixed #12 and #13', ['#12', '#13']],
    ['#12, #13 and #14 are done', ['#12', '#13', '#14']],
    ['#18–#32 is the second slice', ['#18', '#32']],
    ['#18-#32', ['#18', '#32']],
    ['see #12 for details', ['#12']],
    ['fix the upload (#12)', ['#12']],
    ['#12-related work', ['#12']],
    ['**#12** is fixed', ['#12']],
    ['[#12](https://github.com/acme/shop/issues/12) is fixed', ['#12']],
    ['acme/shop#12 is fixed', ['#12']],
    ['| #12 | | Done |', ['#12']],
    ['Fixed #12\nUpload endpoint', ['#12']], // a title is on the same line as its number
    ['#12 · Upload endpoint is done and #13 is not', ['#13']],
    ['#12 · Upload endpoint is done. More on #12 tomorrow.', ['#12']], // every mention is read on its own
  ]
  for (const [message, numbers] of cases) assert.deepEqual(bare(message), numbers, message)
})

test('an agent that sets the title off in brackets or quotes after the number has given the title, and is not sent back', () => {
  // "issue #12 (Upload endpoint) is fixed" names the issue with its title. Sending it back asks for what is already there.
  const titled = [
    'issue #12 (Upload endpoint) is fixed',
    '#12 (Upload endpoint)',
    "#12 'Upload endpoint'",
    '#12 ‘Upload endpoint’',
    '#12 "Upload endpoint"',
    '#12 “Upload endpoint”',
    '**#12** (Upload endpoint)',
    '[#12](https://github.com/acme/shop/issues/12) (Upload endpoint)',
  ]
  for (const message of titled) assert.deepEqual(bare(message), [], message)

  // Brackets do not make a title of what is not one: a capital still has to open it, and the number has to come first.
  const stillBare = [
    ['fix the upload (#12)', ['#12']],
    ['#12 (see below)', ['#12']],
    ["#12 'tis done", ['#12']],
    ['#12 (and #13)', ['#12', '#13']],
    ['#12 ()', ['#12']],
  ]
  for (const [message, numbers] of stillBare) assert.deepEqual(bare(message), numbers, message)
})

test('a title that starts with a number is a title, in a sentence and in the cell of a table, and a range of issues is still bare', () => {
  // An issue titled "3 files at once" or "404 page on logout" can be reported in a status table without the agent being sent back.
  const titled = [
    '#12 · 3 files at once',
    '#12 · 404 page on logout',
    '#12: 2FA login',
    '| #12 | 3 files uploaded | a person uploads three files in one go | Done |',
    '|#12|404 page on logout|',
    '**#12** · 3 files at once',
    '#12 · "3 files" upload',
  ]
  for (const message of titled) assert.deepEqual(bare(message), [], message)

  // A dash before a number is how a range is written, and a range names issues by number alone.
  const stillBare = [
    ['#12–14 are done', ['#12']],
    ['#12 – 14', ['#12']],
    ['#12 — 14', ['#12']],
    ['#12 - 14', ['#12']],
    ['#12 -- 14 of them', ['#12']],
    ['#12 3 files at once', ['#12']], // a space alone still needs a capital
    ['#12 · ', ['#12']],
    ['| #12 | | 3 |', ['#12']],
    ['#12 · #13', ['#12', '#13']],
  ]
  for (const [message, numbers] of stillBare) assert.deepEqual(bare(message), numbers, message)
})

test('code and a link address are not an agent naming an issue, so they are not read', () => {
  const notRead = [
    '```\ngit commit -m "fix #12"\n```',
    'Ran this:\n\n```sh\necho "#12"\n```\n\nand it passed.',
    '~~~\n#12\n~~~',
    '```\nan unclosed block runs to the end\n#12',
    'Ran `git log --grep "#12"` to find it.',
    'The colour is `#333`.',
    'A span of ``code with a ` and #12 in it`` is still code.',
    'See https://example.com/notes#12 for the notes.',
    'See <https://example.com/notes#12>.',
    '[the notes](https://example.com/notes#12)',
    'Ran `gh pr view #12` to read it.',
    'The span `PR #12 Done` is code.',
    '```\nCloses #12\n#13 Done\n```',
    'The entity &#12; is a form feed.',
    'issue 12 is fixed', // only the `#12` form is read
    '#0 and #007 are not issue numbers', // an issue number does not start with 0
    'the colour #12ab34',
    'C#12',
    '## 12 things to know',
    'No numbers here at all.',
    '',
  ]
  for (const message of notRead) assert.deepEqual(bare(message), [], message)

  assert.deepEqual(bare('```\n#12\n```\nfixed #13'), ['#13'], 'what follows a closed block is read')
  assert.deepEqual(bare('PR #12 closes #13'), ['#12', '#13'], 'a pull request is named by its number like an issue, and both need a title (ruling 8)')
  assert.deepEqual(bare('an odd ` backtick and then #12'), ['#12'], 'a backtick with no partner does not hide the rest of the message')
})

test('a pull request needs its title after its number like an issue does', () => {
  // Ruling 8: `PR #12` and `pull request #12` were not read before; a person cannot tell what `PR #12` is either.
  const cases = [
    ['merged PR #12', ['#12']],
    ['Merged pull request #12.', ['#12']],
    ['PRs #12, #13 and #14 are merged', ['#12', '#13', '#14']],
    ['pull requests #12 and #13', ['#12', '#13']],
    ['opened pull-request #12', ['#12']],
  ]
  for (const [message, numbers] of cases) assert.deepEqual(bare(message), numbers, message)
  for (const message of ['merged PR #12 · Upload endpoint', 'pull request #12: Upload endpoint', 'PR #12 — Upload endpoint, closing #8 · Rules at the tool call']) assert.deepEqual(bare(message), [], message)
})

test('a status after the number is not its title, so `#12 Done` is still a bare number', () => {
  // Ruling 8: an agent reporting a board writes `#12 Done`, and the person still does not know what #12 is.
  const cases = [
    ['#12 Done', ['#12']],
    ['#12 Open', ['#12']],
    ['#12 In review', ['#12']],
    ['#12 closed', ['#12']],
    ['#12: done', ['#12']],
    ['#6 In progress', ['#6']],
    ['#12 · Done', ['#12']],
    ['#12 — Merged.', ['#12']],
    ['| #12 | Done |', ['#12']],
    ['#12 (Done)', ['#12']],
    ['**#12** Done', ['#12']],
    ['#12 Done, #13 Open', ['#12', '#13']],
    ['#12 Done and #13 In review', ['#12', '#13']],
    ['#12 In progress; #13 Blocked', ['#12', '#13']],
    ['PR #12 Merged', ['#12']],
  ]
  for (const [message, numbers] of cases) assert.deepEqual(bare(message), numbers, message)

  // A title may start with a word that is also a status, and a status may follow a title.
  const titled = [
    '#12 Open source license page',
    '#12 · Done screen shows the receipt',
    '#12 Ready-to-ship checklist',
    '#12 · Upload endpoint — Done',
    '| #12 | Upload endpoint | a person uploads several files at once | Done |',
  ]
  for (const message of titled) assert.deepEqual(bare(message), [], message)

  // The statuses are one list, kept in one place, and every one of them is read as a status.
  assert.ok(Array.isArray(STATUS_WORDS) && STATUS_WORDS.length > 0)
  for (const word of STATUS_WORDS) {
    assert.deepEqual(bare(`#12 ${word}`), ['#12'], word)
    assert.deepEqual(bare(`#12 · ${word[0].toUpperCase()}${word.slice(1)}.`), ['#12'], word)
  }
})

test('a pull request may close an issue with `Closes #12` alone on its own line, as GitHub reads it', () => {
  // Ruling 8: the closing lines a pull request body ends with name the number alone, and GitHub needs exactly that.
  for (const message of ['Closes #12', 'Fixes #12', 'Resolves #12', 'closes #12', '  Closes #12  ', 'Closes acme/shop#12', '## Fixes\n- the upload\n\nCloses #12\nFixes #13']) assert.deepEqual(bare(message), [], message)
  const cases = [
    ['Closes #12 and #13', ['#12', '#13']], // not alone on its line
    ['This closes #12', ['#12']],
    ['Closes #12, Fixes #13', ['#12', '#13']],
    ['Closed #12', ['#12']], // a status, not the closing keyword of a pull request
    ['Fixed #12', ['#12']],
    ['- Closes #12', ['#12']],
    ['Closes #12 Done', ['#12']],
  ]
  for (const [message, numbers] of cases) assert.deepEqual(bare(message), numbers, message)
})

test('what the rule cannot tell from an issue it reads as one, and it does not check that a title is the real one', () => {
  // Sent back although no issue was meant: the words give no way to know.
  assert.deepEqual(bare('the #1 reason this failed'), ['#1'])
  assert.deepEqual(bare('the border is #333 now'), ['#333'])
  // Let through although no title was given: words in the place of a title are taken for one.
  assert.deepEqual(bare('about #12: it works now'), [])
  assert.deepEqual(bare('#12 Then I ran the tests'), [])
})

test('each bare number comes with the line it is on, cut short around the number when the line is long', () => {
  assert.deepEqual(bareIssueNumbers('Done.\n  fixed #12  \nMore tomorrow.'), [{ number: '#12', context: 'fixed #12' }])

  const [long] = bareIssueNumbers(`${'a'.repeat(300)} fixed #12 today ${'b'.repeat(300)}`)
  assert.equal(long.number, '#12')
  assert.ok(long.context.includes('fixed #12 today'), long.context)
  assert.ok(long.context.startsWith('…') && long.context.endsWith('…'), 'both cuts are marked')
  assert.ok(long.context.length <= 100, `the line is cut to at most a hundred characters: ${long.context.length}`)

  assert.deepEqual(bareIssueNumbers('no text'), [])
  for (const nothing of [undefined, null, 12, {}]) assert.deepEqual(bareIssueNumbers(nothing), [], 'a message that is not text has no numbers in it')
})
