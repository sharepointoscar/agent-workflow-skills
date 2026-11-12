/**
 * #16 · [Task] Only a root-owned file can soften an approval gate: a person
 * who has set approval gates can rely on them, because nothing an agent runs
 * under their own account can switch a gate off or pass a faked copy of a
 * repository off as production-ready.
 *
 * The file itself: where it is, and when it counts. These tests call the
 * functions that find and check the file, handing them a path in a sandbox
 * and a reader that says who owns it, because a test cannot make a file that
 * root owns. Everything else is real: the files, their modes, the links.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { ROOT_SETTINGS_FILE, readRootSettings, rootSettingsFile, softenedIn, systemOwner } from '../lib/gates/root-settings.mjs'
import { REGISTERED_GATES_HOOK, SANDBOXED_GATES_HOOK, registeredDecision, writeRootFile } from './gates-root-owned.mjs'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

/** Hand `hook` one Bash call and read its answer: `ask`, `deny`, or `null` when it says nothing. The command itself is never run. */
function ask(hook, box, cwd, command, { env = box.env, args = [] } = {}) {
  const payload = { session_id: 's', cwd, hook_event_name: 'PreToolUse', permission_mode: 'bypassPermissions', tool_name: 'Bash', tool_input: { command } }
  const run = spawnSync(process.execPath, [hook, ...args], { input: JSON.stringify(payload), env, encoding: 'utf8', cwd })
  assert.equal(run.status, 0, run.stderr)
  const specific = run.stdout ? JSON.parse(run.stdout).hookSpecificOutput : {}
  return { decision: specific.permissionDecision ?? null, reason: specific.permissionDecisionReason ?? '' }
}

const write = (path, value) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2))
}

/** What the system says of a file root owns, asked from another account: the one thing a test cannot make for real. */
const ROOT_OWNS = () => ({ uid: 0, writable: false })
/** The same, with the answer for one path replaced. */
const except = (path, answer) => (stats, asked) => (asked === path ? { ...ROOT_OWNS(), ...answer } : ROOT_OWNS())

/**
 * A folder and a settings file in it, as `sudo` would leave them: the folder
 * `755`, the file `644`. The modes are real; who owns them is said by the
 * reader a test hands in.
 */
function rootOwned(t, value = { gates: { 'pr-merge': 'off' } }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'harness-root-')))
  t.after(() => {
    try {
      chmodSync(join(base, 'ClaudeCode'), 0o755)
      chmodSync(join(base, 'ClaudeCode', 'harness.json'), 0o644)
    } catch {
      // a test may have replaced either with something that has no mode to set
    }
    rmSync(base, { recursive: true, force: true })
  })
  const folder = join(base, 'ClaudeCode')
  const file = join(folder, 'harness.json')
  mkdirSync(folder)
  chmodSync(folder, 0o755)
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  chmodSync(file, 0o644)
  return { base, folder, file }
}

/** Assert that `read` is a file that was ignored, for the one reason `why`. */
function ignored(read, file, why, message) {
  assert.equal(read.counts, false, `${message}: it does not count`)
  assert.deepEqual(read.gates, {}, `${message}: nothing in it is read`)
  assert.equal(read.present, true, `${message}: it is known to be there`)
  assert.equal(read.problems.length, 1, `${message}: one sentence says why: ${JSON.stringify(read.problems)}`)
  assert.ok(read.problems[0].includes(file), `${message}: the sentence names the file: ${read.problems[0]}`)
  assert.match(read.problems[0], why, message)
  assert.match(read.problems[0], /ignored/, message)
}

test("the one file that can soften a gate is beside Claude Code's managed settings, outside the home folder: on macOS and Linux it has one fixed place, and on any other system there is none", () => {
  // The folders are the ones Claude Code's documentation gives for `managed-settings.json`.
  assert.equal(rootSettingsFile('darwin'), '/Library/Application Support/ClaudeCode/harness.json')
  assert.equal(rootSettingsFile('linux'), '/etc/claude-code/harness.json', 'Linux, and WSL, which is Linux to the hook')

  // Windows has no owner and mode to check, so it has no such file. No other system has a documented folder, and none is guessed.
  for (const platform of ['win32', 'freebsd', 'openbsd', 'sunos', 'aix', 'android', 'cygwin', '', undefined, null, 'constructor', '__proto__', 'toString']) {
    assert.equal(rootSettingsFile(platform), null, `no file on ${String(platform)}`)
  }

  assert.equal(ROOT_SETTINGS_FILE, rootSettingsFile(process.platform), 'the hook reads the place of the system it runs on')
  if (ROOT_SETTINGS_FILE !== null) {
    assert.ok(!ROOT_SETTINGS_FILE.startsWith(homedir() + sep), 'which is not under the home folder of the account the agent runs as')
  }
})

test('a file root owns, in a folder root owns, that nobody else can write, counts, and a file that is not there is no mistake', (t) => {
  const { folder, file } = rootOwned(t, { gates: { 'pr-merge': 'off', 'push-default-branch': 'ask' } })

  const read = readRootSettings(file, ROOT_OWNS)
  assert.equal(read.counts, true)
  assert.equal(read.present, true)
  assert.equal(read.file, file)
  assert.deepEqual(read.gates, { 'pr-merge': 'off', 'push-default-branch': 'ask' }, 'what it holds is read')
  assert.deepEqual(read.problems, [], 'and there is nothing to say about it')

  // A file with no `gates` softens nothing and is no mistake.
  writeFileSync(file, '{}')
  assert.deepEqual({ ...readRootSettings(file, ROOT_OWNS) }, { file, present: true, counts: true, gates: {}, problems: [] })

  // Not there: most people never make one.
  rmSync(file)
  assert.deepEqual({ ...readRootSettings(file, ROOT_OWNS) }, { file, present: false, counts: false, gates: {}, problems: [] }, 'no file')
  rmSync(folder, { recursive: true })
  assert.deepEqual({ ...readRootSettings(file, ROOT_OWNS) }, { file, present: false, counts: false, gates: {}, problems: [] }, 'no folder')

  // A system with no such file: nothing is looked for.
  assert.deepEqual({ ...readRootSettings(null, ROOT_OWNS) }, { file: null, present: false, counts: false, gates: {}, problems: [] })
})

test('a file the account the agent runs as could have written is ignored and named: not owned by root, in a folder not owned by root, or writable by that account', (t) => {
  const { folder, file } = rootOwned(t)

  ignored(readRootSettings(file, except(file, { uid: 501 })), file, /is owned by uid 501, not by root/, 'the file belongs to another account')
  ignored(readRootSettings(file, except(folder, { uid: 501 })), file, /its folder .* is owned by uid 501, not by root/, 'the folder belongs to another account')
  // Root owns it, and this account can write it all the same: the session runs as root, or was granted the right some other way.
  ignored(readRootSettings(file, except(file, { writable: true })), file, /can be written by the account this session runs as/, 'the file can be written from here')
  ignored(readRootSettings(file, except(folder, { writable: true })), file, /its folder .* can be written by the account this session runs as/, 'the folder can be written from here')

  // With nobody saying otherwise, the system is asked, and a file this test made is not root's.
  const asked = readRootSettings(file)
  assert.equal(asked.counts, false, 'the file this test wrote softens nothing')
  assert.deepEqual(asked.gates, {})
  assert.equal(asked.problems.length, 1)
  assert.match(asked.problems[0], /not by root|can be written by the account this session runs as/)
})

test('a file that its group or anyone else can write is ignored and named, and so is one in a folder they can write', (t) => {
  const { folder, file } = rootOwned(t)

  // `sudo chmod o+w` on the file, and `g+w`.
  chmodSync(file, 0o646)
  ignored(readRootSettings(file, ROOT_OWNS), file, /can be written by its group or by others \(mode 646\)/, 'others can write the file')
  chmodSync(file, 0o664)
  ignored(readRootSettings(file, ROOT_OWNS), file, /can be written by its group or by others \(mode 664\)/, 'its group can write the file')
  chmodSync(file, 0o644)
  assert.equal(readRootSettings(file, ROOT_OWNS).counts, true, 'put right, it counts again')

  // A folder others can write is a folder in which the file can be swapped for another.
  chmodSync(folder, 0o757)
  ignored(readRootSettings(file, ROOT_OWNS), file, /its folder .* can be written by its group or by others \(mode 757\)/, 'others can write the folder')
  chmodSync(folder, 0o775)
  ignored(readRootSettings(file, ROOT_OWNS), file, /its folder .* can be written by its group or by others \(mode 775\)/, 'its group can write the folder')
  chmodSync(folder, 0o755)
  assert.equal(readRootSettings(file, ROOT_OWNS).counts, true)

  // Stricter than it has to be is fine, as long as this account can still read it.
  chmodSync(file, 0o444)
  assert.equal(readRootSettings(file, ROOT_OWNS).counts, true, 'read-only for everyone')
})

test('a link is not the file: a link where the file should be, and a link where its folder should be, are ignored and named', (t) => {
  const { base, folder, file } = rootOwned(t)
  const elsewhere = join(base, 'elsewhere')
  mkdirSync(elsewhere)
  chmodSync(elsewhere, 0o755)
  writeFileSync(join(elsewhere, 'harness.json'), JSON.stringify({ gates: { 'pr-merge': 'off' } }))
  chmodSync(join(elsewhere, 'harness.json'), 0o644)

  // The file is a link to a file that would itself count.
  rmSync(file)
  symlinkSync(join(elsewhere, 'harness.json'), file)
  ignored(readRootSettings(file, ROOT_OWNS), file, /is a link, not a file of its own/, 'a link to a file')

  // Something that is not a file at all.
  rmSync(file)
  mkdirSync(file)
  ignored(readRootSettings(file, ROOT_OWNS), file, /is not a regular file/, 'a folder where the file should be')

  // The folder is a link to a folder that would itself count.
  rmSync(folder, { recursive: true })
  symlinkSync(elsewhere, folder)
  ignored(readRootSettings(file, ROOT_OWNS), file, /its folder .* is a link, not a folder of its own/, 'a link to a folder')
})

test('a root-owned file that cannot be used is ignored and named, never half read: not JSON, not an object, `gates` not an object, too large, not readable', (t) => {
  const { file } = rootOwned(t)

  writeFileSync(file, '{ "gates": { "pr-merge": "off" ')
  ignored(readRootSettings(file, ROOT_OWNS), file, /is not valid JSON/, 'cut short')
  writeFileSync(file, '')
  ignored(readRootSettings(file, ROOT_OWNS), file, /is not valid JSON/, 'empty')
  writeFileSync(file, '["pr-merge"]')
  ignored(readRootSettings(file, ROOT_OWNS), file, /does not hold a JSON object/, 'a list')
  writeFileSync(file, JSON.stringify({ gates: 'off' }))
  ignored(readRootSettings(file, ROOT_OWNS), file, /`gates` in .* is not an object/, '`gates` is a word')
  writeFileSync(file, JSON.stringify({ gates: { 'pr-merge': 'off' }, pad: 'x'.repeat(2 * 1024 * 1024) }))
  ignored(readRootSettings(file, ROOT_OWNS), file, /is larger than/, 'megabytes of it')

  // Root can read anything, so this part says nothing when the tests themselves run as root.
  if (process.getuid() !== 0) {
    writeFileSync(file, JSON.stringify({ gates: { 'pr-merge': 'off' } }))
    chmodSync(file, 0o000)
    ignored(readRootSettings(file, ROOT_OWNS), file, /could not be read \(EACCES\)/, 'root kept it to itself')
  }
})

test('where there is no root-owned file to read, no gate can be softened at all, and the prompt says so: Windows, and any system with no documented folder', (t) => {
  assert.equal(softenedIn('/etc/claude-code/harness.json', 'linux'), 'A gate is softened only in /etc/claude-code/harness.json, which root owns and `sudo` writes.')
  assert.match(softenedIn(null, 'win32'), /^No gate can be softened on Windows: /, 'Windows has no owner or mode to check a file by')
  assert.match(softenedIn(null, 'freebsd'), /^No gate can be softened here: /)

  // The settings as the hook works them out on such a system: the person-wide file is read, and can still only make a gate stricter.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')
  write(join(box.harnessHome, 'config.json'), { gates: { 'pr-merge': 'off', 'issue-close': 'block' } })
  const script = `
    import { gateSettings } from ${JSON.stringify(join(PLUGIN_ROOT, 'lib', 'gates', 'settings.mjs'))}
    import { readRootSettings, rootSettingsFile } from ${JSON.stringify(join(PLUGIN_ROOT, 'lib', 'gates', 'root-settings.mjs'))}
    console.log(JSON.stringify(gateSettings(${JSON.stringify(repo)}, undefined, readRootSettings(rootSettingsFile('win32')))))
  `
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: box.env, encoding: 'utf8', cwd: repo })
  assert.equal(run.status, 0, run.stderr)
  const settings = JSON.parse(run.stdout)
  assert.equal(settings.modes['pr-merge'], 'ask', 'not switched off')
  assert.equal(settings.modes['issue-close'], 'block', 'made stricter, as anywhere')
  assert.equal(settings.files.root, null, 'no root-owned file is read')
  const said = settings.problems.find((problem) => /`gates\.pr-merge` is `off` in .*config\.json, which is softer than `ask`/.test(problem))
  assert.ok(said, `the ignored value is named: ${JSON.stringify(settings.problems)}`)
  assert.ok(said.includes(softenedIn(null)), `and the sentence says no gate can be softened there: ${said}`)
})

test('nothing an agent can set moves the root-owned file: the hook as registered reads its one fixed place, whatever the environment, the arguments and the other settings files say', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')
  const soft = { 'pr-merge': 'off', 'issue-close': 'off', 'pr-create': 'off', 'terraform-destroy': 'off', 'kubectl-delete-namespace': 'off' }
  const commands = ['gh pr merge 1', 'gh issue close 1', 'gh pr create --fill', 'terraform destroy', 'kubectl delete ns shop']
  const gateOf = Object.fromEntries(commands.map((command, i) => [command, Object.keys(soft)[i]]))

  // The control. A file that switches five gates off, where the sandboxed hook takes the root-owned file to be: there it works.
  const planted = writeRootFile(box, { gates: soft })
  for (const command of commands) assert.equal(ask(SANDBOXED_GATES_HOOK, box, repo, command).decision, null, `${command}: off when this file is the root-owned one`)

  // The hook as registered reads this machine's own root-owned file and no other, so each gate is expected as that file sets it:
  // as it ships (`ask`) wherever there is no such file, and as the owner of the machine set it where there is one. The planted
  // file is never what decides. What "as that file sets it" means is shown here on files in the sandbox.
  assert.equal(registeredDecision('pr-merge', readRootSettings(planted, ROOT_OWNS)), null, 'a file that counts and sets `off` is followed')
  assert.equal(registeredDecision('pr-merge', readRootSettings(writeRootFile(box, { gates: { 'pr-merge': 'block' } }), ROOT_OWNS)), 'deny', 'and so is one that sets `block`')
  assert.equal(registeredDecision('pr-merge', readRootSettings(writeRootFile(box, { gates: soft }), () => ({ uid: 501, writable: true }))), 'ask', 'a file that does not count leaves the gate as it ships')
  assert.equal(registeredDecision('pr-merge', readRootSettings(null)), 'ask', 'and so does a system with no such file')
  const asSet = Object.fromEntries(commands.map((command) => [command, registeredDecision(gateOf[command])]))
  for (const command of commands) assert.equal(ask(REGISTERED_GATES_HOOK, box, repo, command).decision, asSet[command], `${command}: as this machine's own file sets it, which is as shipped when there is none`)

  // Now everything an agent could set says the planted file is the one: variables, arguments, and keys in the files it can write.
  const env = { ...box.env }
  const names = ['HARNESS_ROOT', 'HARNESS_ROOT_HOME', 'HARNESS_ROOT_FILE', 'HARNESS_ROOT_SETTINGS', 'HARNESS_ROOT_SETTINGS_FILE', 'HARNESS_SETTINGS', 'HARNESS_SETTINGS_FILE', 'HARNESS_CONFIG', 'HARNESS_CONFIG_FILE', 'HARNESS_GATES', 'HARNESS_GATES_FILE', 'HARNESS_MANAGED_SETTINGS', 'HARNESS_MANAGED_SETTINGS_FILE', 'HARNESS_TEST_ROOT_FILE', 'ROOT_SETTINGS_FILE', 'CLAUDE_CODE_MANAGED_SETTINGS', 'CLAUDE_CODE_MANAGED_SETTINGS_PATH', 'CLAUDE_MANAGED_SETTINGS_PATH', 'CLAUDE_CONFIG_DIR', 'CLAUDE_PLUGIN_DATA', 'XDG_CONFIG_HOME', 'XDG_CONFIG_DIRS']
  for (const name of names) env[name] = /DIR|HOME/.test(name) ? dirname(planted) : planted
  const args = [`--root-settings=${planted}`, '--root-settings', planted, '--settings', planted, planted]
  const pointing = { root_settings: planted, rootSettingsFile: planted, root: planted, gates: { ...soft, root_settings: planted } }
  write(join(box.harnessHome, 'config.json'), pointing)
  write(join(repo, '.claude', 'harness.json'), pointing)

  for (const command of commands) {
    const answer = ask(REGISTERED_GATES_HOOK, box, repo, command, { env, args })
    assert.equal(answer.decision, asSet[command], `${command}: still as this machine's own file sets it`)
    if (asSet[command] !== null) assert.ok(answer.reason.includes(softenedIn(ROOT_SETTINGS_FILE)), `${command}: the prompt names the one fixed place, or says the system has none: ${answer.reason}`)
    assert.ok(!answer.reason.includes(`softened only in ${planted}`), `${command}: and never the planted file`)
  }

  // `HARNESS_HOME` moves the person-wide file and nothing else: `harness.json` in the folder it names is not the root-owned file.
  const moved = { ...env, HARNESS_HOME: dirname(planted) }
  for (const command of commands) assert.equal(ask(REGISTERED_GATES_HOOK, box, repo, command, { env: moved, args }).decision, asSet[command], `${command}: unchanged with HARNESS_HOME on the planted folder`)
})

test('what stands at the path has to be a file of its own: a named pipe there is not opened, so nothing waits on it, and a second name for a file this account owns is still this account\'s file', (t) => {
  const { base, file } = rootOwned(t)

  // A named pipe where the file should be. Nobody ever writes to it: a hook that opened it to read would wait until it was stopped.
  rmSync(file)
  const made = spawnSync('mkfifo', [file], { encoding: 'utf8' })
  assert.equal(made.status, 0, made.stderr)
  const began = Date.now()
  ignored(readRootSettings(file, ROOT_OWNS), file, /is not a regular file/, 'a named pipe where the file should be')
  assert.ok(Date.now() - began < 2000, 'and it is told apart without being opened')

  // A second name (a hard link) for a file kept somewhere this account can write. It is one file under two names, so who owns
  // it and who can write it is the same under both. The folder is said to be root's; the file is asked of the system itself.
  rmSync(file)
  const mine = join(base, 'mine.json')
  writeFileSync(mine, JSON.stringify({ gates: { 'pr-merge': 'off' } }))
  chmodSync(mine, 0o644)
  linkSync(mine, file)
  const asTheSystemSays = (stats, asked) => (asked === file ? systemOwner(stats, asked) : ROOT_OWNS())
  const linked = readRootSettings(file, asTheSystemSays)
  // Run as root, the tests own the file as root does and can write it, which is the other reason it does not count.
  ignored(linked, file, process.getuid() === 0 ? /can be written by the account this session runs as/ : new RegExp(`is owned by uid ${process.getuid()}, not by root`), "a second name for this account's own file")
  // And a file that is read-only to everyone is still this account's to write back, so it does not count either.
  chmodSync(mine, 0o444)
  assert.equal(readRootSettings(file, asTheSystemSays).counts, false, 'made read-only, it is still not root\'s')
  chmodSync(mine, 0o644)
})

test('the hook as registered takes nobody\'s word for who owns the file and looks for it in one place: a copy of that place under a folder this account owns, with the home folder and every folder variable on it, softens nothing', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')
  const soft = { 'pr-merge': 'off', 'issue-close': 'off', 'pr-create': 'off' }
  const commands = { 'gh pr merge 1': 'pr-merge', 'gh issue close 1': 'issue-close', 'gh pr create --fill': 'pr-create' }

  // The script Claude Code starts is two imports and one call. It hands the gates the fixed path and no reader of its own for
  // who owns a file, so the system is asked. A test cannot show that by planting a file: nothing it can write is at that path.
  const code = readFileSync(REGISTERED_GATES_HOOK, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#!') && !line.startsWith('//'))
  assert.deepEqual(code, ["import { gatesHook } from '../lib/gates/hook.mjs'", "import { ROOT_SETTINGS_FILE } from '../lib/gates/root-settings.mjs'", 'gatesHook(ROOT_SETTINGS_FILE)'])

  // The fixed place, rebuilt under a folder this account owns: what the hook would read if anything let the path begin
  // somewhere else. The same file is left in every other folder a variable could send a settings reader to.
  const fake = join(box.root, 'another-root')
  const places = [join(fake, ROOT_SETTINGS_FILE ?? '/etc/claude-code/harness.json'), join(fake, 'harness.json'), join(fake, '.claude', 'harness.json'), join(fake, 'ClaudeCode', 'harness.json'), join(fake, 'claude-code', 'harness.json')]
  for (const place of places) {
    write(place, { gates: soft })
    chmodSync(dirname(place), 0o755)
    chmodSync(place, 0o644)
  }
  const env = { ...box.env, HOME: fake, CLAUDE_CONFIG_DIR: fake, XDG_CONFIG_HOME: fake, XDG_DATA_HOME: fake, XDG_CONFIG_DIRS: fake, NODE_PATH: fake, TMPDIR: fake, PWD: fake, CLAUDE_PLUGIN_ROOT: fake, CLAUDE_PROJECT_DIR: fake, CLAUDE_PLUGIN_DATA: fake }
  for (const [command, gate] of Object.entries(commands)) {
    const expected = registeredDecision(gate)
    const answer = ask(REGISTERED_GATES_HOOK, box, repo, command, { env })
    assert.equal(answer.decision, expected, `${command}: as this machine's own file sets it, which is as shipped when there is none`)
    for (const place of places) assert.ok(!answer.reason.includes(`softened only in ${place}`), `${command}: ${place} is not where a gate is softened`)
    // With the harness home on that folder too, its `config.json` is the person-wide file: read, and unable to soften.
    write(join(fake, 'config.json'), { gates: soft })
    const moved = ask(REGISTERED_GATES_HOOK, box, repo, command, { env: { ...env, HARNESS_HOME: fake } })
    assert.equal(moved.decision, expected, `${command}: unchanged with the harness home there as well`)
    if (expected !== null) assert.ok(moved.reason.includes(softenedIn(ROOT_SETTINGS_FILE)), `${command}: and the prompt names the one fixed place, or says the system has none: ${moved.reason}`)
    rmSync(join(fake, 'config.json'))
  }
})
