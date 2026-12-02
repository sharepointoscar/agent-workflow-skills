/**
 * #17 · [Task] Only the root-owned file can soften a mechanical rule or the
 * retry limit: a person who has set mechanical rules, a retry limit and a
 * repair-round limit can rely on them, because nothing an agent runs under
 * their own account can switch a rule off or raise a limit.
 *
 * The file itself. It is the one #16 · [Task] Only a root-owned file can
 * soften an approval gate built (a person can rely on their gates), read
 * through the same checks, and these tests show that what the rules, the
 * retry limit and the repair rounds read of it is what the gates read: the
 * same file counts or is ignored for the same reason, in the same words. They
 * call the functions that find and check the file, handing them a path in a
 * sandbox and a reader that says who owns it, because a test cannot make a
 * file that root owns.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readRootFile, readRootSettings, softenedIn } from '../lib/gates/root-settings.mjs'

/** What the system says of a file root owns, asked from another account: the one thing a test cannot make for real. */
const ROOT_OWNS = () => ({ uid: 0, writable: false })

/** A folder and a settings file in it, as `sudo` would leave them: the folder `755`, the file `644`. */
function rootOwned(t, value) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'harness-root-soften-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const folder = join(base, 'ClaudeCode')
  const file = join(folder, 'harness.json')
  mkdirSync(folder)
  chmodSync(folder, 0o755)
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  chmodSync(file, 0o644)
  return { base, folder, file }
}

const SOFTENING = { rules: { 'uncommitted-files': 'off', 'bare-issue-number': 'warn' }, retry: { limit: 'off', backstop: 20 }, rounds: { limit: 3 }, gates: { 'pr-merge': 'off' } }

test('the file that softens a rule or raises a limit is the file that softens a gate: when it counts, everything it holds is read, and when it does not, nothing in it is', (t) => {
  const { file } = rootOwned(t, SOFTENING)

  const read = readRootFile(file, ROOT_OWNS)
  assert.deepEqual({ ...read }, { file, present: true, counts: true, settings: SOFTENING, problems: [] }, 'a file root owns, in a folder root owns, that nobody else can write')
  assert.deepEqual(readRootSettings(file, ROOT_OWNS).gates, SOFTENING.gates, 'and the gates read the same file')

  writeFileSync(file, '{}')
  assert.deepEqual({ ...readRootFile(file, ROOT_OWNS) }, { file, present: true, counts: true, settings: {}, problems: [] }, 'a file that softens nothing is no mistake')

  rmSync(file)
  assert.deepEqual({ ...readRootFile(file, ROOT_OWNS) }, { file, present: false, counts: false, settings: {}, problems: [] }, 'most people never make one')
  assert.deepEqual({ ...readRootFile(null, ROOT_OWNS) }, { file: null, present: false, counts: false, settings: {}, problems: [] }, 'and a system with no such file looks for none')
})

test('a root-owned file an agent could have written softens no rule and raises no limit, and is named in the words the gates use for it', (t) => {
  const { base, folder, file } = rootOwned(t, SOFTENING)
  const cases = [
    ['owned by another account', () => {}, () => ({ uid: 501, writable: false })],
    ['writable by its group or by others', () => chmodSync(file, 0o664), ROOT_OWNS],
    ['in a folder its group can write', () => chmodSync(folder, 0o775), ROOT_OWNS],
    ['writable by the account the session runs as', () => {}, () => ({ uid: 0, writable: true })],
    ['a link to a file of this account', () => {
      const mine = join(base, 'mine.json')
      writeFileSync(mine, JSON.stringify(SOFTENING))
      rmSync(file)
      symlinkSync(mine, file)
    }, ROOT_OWNS],
    ['not JSON', () => writeFileSync(file, '{ "rules": { "uncommitted-files": "off" }'), ROOT_OWNS],
    ['not a JSON object', () => writeFileSync(file, JSON.stringify([SOFTENING])), ROOT_OWNS],
  ]
  for (const [what, make, ownerOf] of cases) {
    rmSync(file, { force: true })
    writeFileSync(file, JSON.stringify(SOFTENING))
    chmodSync(file, 0o644)
    chmodSync(folder, 0o755)
    make()

    const read = readRootFile(file, ownerOf)
    assert.equal(read.counts, false, `${what}: it does not count`)
    assert.deepEqual(read.settings, {}, `${what}: nothing in it is read`)
    assert.equal(read.present, true, `${what}: it is known to be there`)
    assert.equal(read.problems.length, 1, `${what}: one sentence says why: ${JSON.stringify(read.problems)}`)
    assert.ok(read.problems[0].includes(file), `${what}: the sentence names the file: ${read.problems[0]}`)
    assert.match(read.problems[0], /ignored/, what)
    assert.deepEqual(read.problems, readRootSettings(file, ownerOf).problems, `${what}: the same sentence the gates give, from the same check`)
  }
  chmodSync(file, 0o644)
  writeFileSync(file, JSON.stringify(SOFTENING))
  chmodSync(file, 0o664)
  assert.match(readRootFile(file, ROOT_OWNS).problems[0], /can be written by its group or by others \(mode 664\)/, 'the mode is named')
  assert.match(readRootFile(file, ROOT_OWNS).problems[0], /A file that softens a gate or a rule, raises a limit, or pins a repository has to be owned by root, in a folder owned by root, and writable by root alone\./, 'and what the file has to be')
})

test('a broken `gates` in the root-owned file is the gates\' own mistake: the rules, the retry limit and the repair rounds still read what the file says of them', (t) => {
  const { file } = rootOwned(t, { ...SOFTENING, gates: 'off' })
  assert.equal(readRootSettings(file, ROOT_OWNS).counts, false, 'the gates ignore it, as they always have')
  assert.match(readRootSettings(file, ROOT_OWNS).problems[0], /`gates` in .* is not an object/)
  const read = readRootFile(file, ROOT_OWNS)
  assert.equal(read.counts, true, 'the file itself passed every check')
  assert.deepEqual([read.settings.rules, read.settings.retry, read.settings.rounds], [SOFTENING.rules, SOFTENING.retry, SOFTENING.rounds])
})

test('a person told that a softer setting was ignored reads where a rule is softened, the retry limit raised, or the round limit raised: the root-owned file by its path, or that this system has none', () => {
  const file = '/etc/claude-code/harness.json'
  assert.equal(softenedIn(file, 'linux'), 'A gate is softened only in /etc/claude-code/harness.json, which root owns and `sudo` writes.', 'the gates read as they did')
  assert.equal(softenedIn(file, 'linux', 'gate'), softenedIn(file, 'linux'))
  assert.equal(softenedIn(file, 'linux', 'rule'), 'A rule is softened or switched off only in /etc/claude-code/harness.json, which root owns and `sudo` writes.')
  assert.equal(softenedIn(file, 'linux', 'retry'), 'The retry limit and its backstop are raised or switched off only in /etc/claude-code/harness.json, which root owns and `sudo` writes.')
  assert.equal(softenedIn(file, 'linux', 'rounds'), 'The round limit is raised only in /etc/claude-code/harness.json, which root owns and `sudo` writes.')

  assert.equal(softenedIn(null, 'win32', 'rule'), 'No rule can be softened or switched off on Windows: the harness cannot check there who owns a file, so it reads no file that could soften one.')
  assert.equal(softenedIn(null, 'win32', 'retry'), 'The retry limit and its backstop cannot be raised or switched off on Windows: the harness cannot check there who owns a file, so it reads no file that could raise them.')
  assert.equal(softenedIn(null, 'win32', 'rounds'), 'The round limit cannot be raised on Windows: the harness cannot check there who owns a file, so it reads no file that could raise it.')
  assert.equal(softenedIn(null, 'freebsd', 'rule'), 'No rule can be softened or switched off here: the harness reads no root-owned settings file on this system.')
  assert.equal(softenedIn(null, 'freebsd', 'retry'), 'The retry limit and its backstop cannot be raised or switched off here: the harness reads no root-owned settings file on this system.')
  assert.equal(softenedIn(null, 'freebsd', 'rounds'), 'The round limit cannot be raised here: the harness reads no root-owned settings file on this system.')
  assert.equal(softenedIn(null, 'win32'), 'No gate can be softened on Windows: the harness cannot check there who owns a file, so it reads no file that could soften one.')
  assert.equal(softenedIn(null, 'freebsd'), 'No gate can be softened here: the harness reads no root-owned settings file on this system.')

  assert.throws(() => softenedIn(file, 'linux', 'anything'), /no wording/, 'a thing with no wording is a mistake in the harness, not a sentence to guess')
})
