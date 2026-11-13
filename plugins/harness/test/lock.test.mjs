/**
 * #18 · The harness itself cannot be switched off without sudo: a person can
 * rely on the harness being there, because an agent running under their
 * account cannot disable the plugin, edit its code or remove its hooks.
 *
 * The check behind the line a session starts with (`lib/lock.mjs`). The
 * harness is locked when three things are out of the account's reach: its
 * code, the Node.js that runs it, and the managed setting that keeps it
 * switched on. When one is not, the line names the first path that lets an
 * agent change it.
 *
 * Each test builds an installation in a sandbox and hands the check two
 * things a test cannot have for real, as the tests of #16 · Only a root-owned
 * file can soften an approval gate (a person can rely on their gates) do:
 *
 * - Who owns what. A test cannot make a file root owns, so every path is said
 *   to be root's and out of this account's reach, except the ones a test
 *   names, which are reported as the system has them.
 * - The modes of the folders above the sandbox, which a test neither makes
 *   nor may depend on (the system temp folder can be writable by everyone).
 *   They are read without the bits that let a group or others write. Inside
 *   the sandbox every mode is real, and each test sets the ones it is about.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, lstatSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sandbox } from './helpers/sandbox.mjs'

const { DROP_IN_NAME, PLUGIN_ID, dropInFile, lockLine, lockProblem } = await import('../lib/lock.mjs')

/** The drop-in a `sudo` install writes, as the README gives it. */
const LOCKED = (root) => ({ extraKnownMarketplaces: { 'harness-managed': { source: { source: 'directory', path: root } } }, enabledPlugins: { [PLUGIN_ID]: true } })

/**
 * An installation in `box`, laid out as the README's `sudo` commands leave
 * one on Linux: the marketplace folder with the plugin in it under `opt/`, a
 * Node.js in the plugin, and the managed setting under `etc/claude-code/`.
 * Folders `755`, files `644`, `runtime/run` and the Node.js `755`.
 */
function installation(box) {
  const market = join(box.root, 'opt', 'claude-harness-marketplace')
  const plugin = join(market, 'plugins', 'harness')
  for (const folder of ['.claude-plugin', 'hooks', 'lib/gates', 'runtime']) mkdirSync(join(plugin, folder), { recursive: true })
  mkdirSync(join(market, '.claude-plugin'), { recursive: true })
  const files = {
    [join(market, '.claude-plugin', 'marketplace.json')]: '{}',
    [join(plugin, '.claude-plugin', 'plugin.json')]: '{}',
    [join(plugin, 'hooks', 'hooks.json')]: '{}',
    [join(plugin, 'hooks', 'gates.mjs')]: '',
    [join(plugin, 'lib', 'gates', 'hook.mjs')]: '',
    [join(plugin, 'runtime', 'run')]: '#!/bin/sh\n',
    [join(plugin, 'runtime', 'node')]: '#!/bin/sh\n',
  }
  for (const [path, text] of Object.entries(files)) writeFileSync(path, text)
  const node = join(plugin, 'runtime', 'node')
  const dropIn = join(box.root, 'etc', 'claude-code', 'managed-settings.d', DROP_IN_NAME)
  mkdirSync(join(dropIn, '..'), { recursive: true })
  writeFileSync(dropIn, JSON.stringify(LOCKED(market)))
  // As sudo leaves them, whatever this account's umask.
  const set = (path, mode) => chmodSync(path, mode)
  const walk = (folder) => {
    set(folder, 0o755)
    for (const entry of Object.keys(files).filter((path) => path.startsWith(`${folder}/`) && !path.slice(folder.length + 1).includes('/'))) set(entry, entry.endsWith('/run') || entry === node ? 0o755 : 0o644)
  }
  for (const folder of [box.root, join(box.root, 'opt'), join(box.root, 'etc'), join(box.root, 'etc', 'claude-code'), market, join(market, '.claude-plugin'), join(market, 'plugins'), plugin, join(plugin, '.claude-plugin'), join(plugin, 'hooks'), join(plugin, 'lib'), join(plugin, 'lib', 'gates'), join(plugin, 'runtime'), join(dropIn, '..')]) walk(folder)
  set(dropIn, 0o644)
  return { market, plugin, node, dropIn }
}

/** Who owns what, as a test may say it: root, out of reach, except the paths in `notRoot`, which are as the system has them. */
const ownerOf = (notRoot = []) => (stats, path) => (notRoot.includes(path) ? { uid: stats.uid, writable: true } : { uid: 0, writable: false })

/** The modes of every path above the sandbox, read without group or other write; inside it, as they are. */
const lstatIn = (box) => (path) => {
  const stats = lstatSync(path)
  if (path === box.root || path.startsWith(`${box.root}/`)) return stats
  return Object.create(stats, { mode: { value: stats.mode & ~0o022 } })
}

/** The check, run on the installation `at` in `box`, with `notRoot` reported as the system has them. */
function check(box, at, { notRoot = [], interpreter = at.node, dropIn = at.dropIn, platform = 'darwin' } = {}) {
  return lockProblem({ pluginRoot: at.plugin, interpreter, dropIn, platform }, { ownerOf: ownerOf(notRoot), lstat: lstatIn(box) })
}

const UNLOCKED = /^The harness is not locked: /
const UNTIL = ' Until it is locked, an agent running as you can switch the harness off or change it; "Locking the harness" in the README gives the sudo commands that lock it.'

test('an installation whose code, Node.js and managed setting are all root\'s and out of the account\'s reach is locked, and the session is told nothing', (t) => {
  const box = sandbox(t)
  const at = installation(box)
  assert.equal(check(box, at), null)
  assert.equal(lockLine(null), null, 'no line at all')
})

test('a file of the harness code that the account owns is named, and so is the code it belongs to', (t) => {
  const box = sandbox(t)
  const at = installation(box)
  const file = join(at.plugin, 'lib', 'gates', 'hook.mjs')
  const problem = check(box, at, { notRoot: [file] })
  assert.deepEqual({ ...problem }, { check: 'code', target: at.plugin, path: file, reason: `is owned by uid ${lstatSync(file).uid}, not by root` })
  assert.equal(lockLine(problem), `The harness is not locked: its code in ${at.plugin} can be changed without sudo, because ${file} is owned by uid ${lstatSync(file).uid}, not by root.${UNTIL}`)
})

test('a folder of the harness code that its group or others can write is named with its mode', (t) => {
  const box = sandbox(t)
  const at = installation(box)
  const folder = join(at.plugin, 'hooks')
  chmodSync(folder, 0o775)
  assert.match(lockLine(check(box, at)), new RegExp(`because ${folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} can be written by its group or by others \\(mode 775\\)\\.`))
})

test('a link inside the harness code is named, since what it points at is not checked', (t) => {
  const box = sandbox(t)
  const at = installation(box)
  const link = join(at.plugin, 'hooks', 'state.mjs')
  symlinkSync(join(box.root, 'elsewhere.mjs'), link)
  const problem = check(box, at)
  assert.equal(problem.check, 'code')
  assert.equal(problem.path, link)
  assert.equal(problem.reason, 'is a link, not a file or folder of its own')
})

test('a harness Claude Code reached through a link is named by that link, the plugin folder itself or a folder above it, even with every file root\'s', (t) => {
  // Whoever can write the folder a link is in can point it at another harness, and what it points at now is not what runs next.
  const box = sandbox(t)
  const at = installation(box)
  const toPlugin = join(box.root, 'plugin-link')
  symlinkSync(at.plugin, toPlugin)
  const toMarket = join(box.root, 'market-link')
  symlinkSync(at.market, toMarket)
  for (const [reached, link] of [[toPlugin, toPlugin], [join(toMarket, 'plugins', 'harness'), toMarket]]) {
    const problem = lockProblem({ pluginRoot: reached, interpreter: at.node, dropIn: at.dropIn, platform: 'darwin' }, { ownerOf: ownerOf(), lstat: lstatIn(box) })
    assert.deepEqual({ ...problem }, { check: 'code', target: reached, path: link, reason: 'is a link, not a file or folder of its own' }, reached)
    assert.equal(lockLine(problem), `The harness is not locked: its code in ${reached} can be changed without sudo, because ${link} is a link, not a file or folder of its own.${UNTIL}`)
  }
  assert.equal(check(box, at), null, 'reached where it really is, the same installation is locked')
})

test('a folder above the harness code that the account owns is named: whoever can write it can put another harness in its place', (t) => {
  const box = sandbox(t)
  const at = installation(box)
  const above = join(box.root, 'opt')
  const problem = check(box, at, { notRoot: [above] })
  assert.equal(problem.check, 'code')
  assert.equal(problem.path, above)
})

test('of two paths the account owns, the one nearest the code is named: the code itself, then what is in it, then the folders above it', (t) => {
  const box = sandbox(t)
  const at = installation(box)
  const inside = join(at.plugin, 'runtime', 'run')
  const above = join(box.root, 'opt')
  assert.equal(check(box, at, { notRoot: [above, inside] }).path, inside, 'what is in it before the folders above')
  assert.equal(check(box, at, { notRoot: [above, inside, at.plugin] }).path, at.plugin, 'the plugin folder itself first')
})

test('a Node.js that the account owns is named, as the one that runs the harness', (t) => {
  const box = sandbox(t)
  const at = installation(box)
  const node = join(box.root, 'nvm', 'bin', 'node')
  mkdirSync(join(node, '..'), { recursive: true })
  writeFileSync(node, '#!/bin/sh\n')
  chmodSync(node, 0o755)
  const problem = check(box, at, { interpreter: node, notRoot: [node] })
  assert.deepEqual({ ...problem }, { check: 'interpreter', target: node, path: node, reason: `is owned by uid ${lstatSync(node).uid}, not by root` })
  assert.equal(lockLine(problem), `The harness is not locked: the Node.js that runs it, ${node}, can be changed without sudo, because ${node} is owned by uid ${lstatSync(node).uid}, not by root.${UNTIL}`)
})

test('a Node.js in a folder the account owns is named by that folder', (t) => {
  const box = sandbox(t)
  const at = installation(box)
  const folder = join(box.root, 'nvm', 'bin')
  const node = join(folder, 'node')
  mkdirSync(folder, { recursive: true })
  writeFileSync(node, '#!/bin/sh\n')
  chmodSync(node, 0o755)
  const problem = check(box, at, { interpreter: node, notRoot: [folder] })
  assert.equal(problem.check, 'interpreter')
  assert.equal(problem.path, folder)
})

test('a Node.js reached through a link is checked where it really is, which is the file that runs', (t) => {
  const box = sandbox(t)
  const at = installation(box)
  const real = join(box.root, 'usr', 'bin', 'node')
  mkdirSync(join(real, '..'), { recursive: true })
  for (const folder of [join(box.root, 'usr'), join(box.root, 'usr', 'bin')]) chmodSync(folder, 0o755)
  writeFileSync(real, '#!/bin/sh\n')
  chmodSync(real, 0o755)
  const link = join(box.root, 'bin', 'node')
  symlinkSync(real, link)
  assert.equal(check(box, at, { interpreter: link, notRoot: [link] }), null, 'the link itself is not what runs')
  assert.deepEqual({ ...check(box, at, { interpreter: link, notRoot: [real] }) }, { check: 'interpreter', target: real, path: real, reason: `is owned by uid ${lstatSync(real).uid}, not by root` })
})

test('the code is checked before the Node.js, and the Node.js before the managed setting: the line names one thing', (t) => {
  const box = sandbox(t)
  const at = installation(box)
  const file = join(at.plugin, 'hooks', 'hooks.json')
  assert.equal(check(box, at, { notRoot: [file, at.node, at.dropIn] }).check, 'code')
  assert.equal(check(box, at, { notRoot: [at.node, at.dropIn] }).check, 'code', 'runtime/node is part of the code it is installed in')
  const node = join(box.root, 'node')
  writeFileSync(node, '')
  chmodSync(node, 0o755)
  assert.equal(check(box, at, { interpreter: node, notRoot: [node, at.dropIn] }).check, 'interpreter')
})

test('with no managed setting, nothing root-owned keeps the harness switched on, and the line names the file that would', (t) => {
  const box = sandbox(t)
  const at = installation(box)
  const gone = join(box.root, 'nowhere', 'managed-settings.d', DROP_IN_NAME)
  const problem = check(box, at, { dropIn: gone })
  assert.deepEqual({ ...problem }, { check: 'setting', target: gone, path: gone, reason: 'is not there' })
  assert.equal(lockLine(problem), `The harness is not locked: nothing root-owned keeps it switched on, because ${gone} is not there.${UNTIL}`)
})

test('a managed setting the account could change is named, the file, its folder or a folder above them', (t) => {
  const cases = {
    'the file writable by others': (at) => {
      chmodSync(at.dropIn, 0o666)
      return { path: at.dropIn, reason: 'can be written by its group or by others (mode 666)' }
    },
    'the file owned by the account': (at) => ({ notRoot: [at.dropIn], path: at.dropIn, reason: `is owned by uid ${lstatSync(at.dropIn).uid}, not by root` }),
    'its folder owned by the account': (at) => ({ notRoot: [join(at.dropIn, '..')], path: join(at.dropIn, '..'), reason: `is owned by uid ${lstatSync(at.dropIn).uid}, not by root` }),
    'a folder above them owned by the account': (at) => ({ notRoot: [join(at.dropIn, '..', '..')], path: join(at.dropIn, '..', '..'), reason: `is owned by uid ${lstatSync(at.dropIn).uid}, not by root` }),
  }
  for (const [name, make] of Object.entries(cases)) {
    const box = sandbox(t)
    const at = installation(box)
    const { notRoot = [], path, reason } = make(at)
    const problem = check(box, at, { notRoot })
    assert.deepEqual({ ...problem }, { check: 'setting', target: at.dropIn, path: join(path), reason }, name)
    assert.equal(lockLine(problem), `The harness is not locked: the managed setting that keeps it switched on, ${at.dropIn}, can be changed without sudo, because ${join(path)} ${reason}.${UNTIL}`, name)
  }
})

test('a managed setting that is a link, or not a file, is named, since what it points at is not checked', (t) => {
  const box = sandbox(t)
  const at = installation(box)
  const real = join(box.root, 'real.json')
  writeFileSync(real, JSON.stringify(LOCKED(at.market)))
  const link = join(at.dropIn, '..', 'link.json')
  symlinkSync(real, link)
  assert.equal(check(box, at, { dropIn: link }).reason, 'is a link, not a file or folder of its own')
  const folder = join(at.dropIn, '..', 'folder.json')
  mkdirSync(folder)
  assert.equal(check(box, at, { dropIn: folder }).reason, 'is not a regular file')
})

test('a managed setting that does not switch the harness on, or cannot be read as one, does not lock it', (t) => {
  const box = sandbox(t)
  const at = installation(box)
  const off = {
    'switched off': { enabledPlugins: { [PLUGIN_ID]: false } },
    'the plugin of another marketplace': { enabledPlugins: { 'harness@claude-skills': true } },
    'true as a string': { enabledPlugins: { [PLUGIN_ID]: 'true' } },
    'no enabledPlugins': { extraKnownMarketplaces: LOCKED(at.market).extraKnownMarketplaces },
  }
  for (const [name, value] of Object.entries(off)) {
    writeFileSync(at.dropIn, JSON.stringify(value))
    const problem = check(box, at)
    assert.equal(problem.check, 'setting', name)
    assert.equal(lockLine(problem), `The harness is not locked: ${at.dropIn} does not set "enabledPlugins": {"${PLUGIN_ID}": true}, so nothing root-owned keeps it switched on.${UNTIL}`, name)
  }
  for (const [name, text] of Object.entries({ 'not JSON': '{ "enabledPlugins": ', 'not an object': '[]' })) {
    writeFileSync(at.dropIn, text)
    const line = lockLine(check(box, at))
    assert.ok(line.startsWith(`The harness is not locked: the managed setting that keeps it switched on could not be used: ${at.dropIn} `), `${name}: ${line}`)
    assert.ok(line.endsWith(UNTIL), name)
  }
})

test('where the harness cannot check who owns a file, the line says it cannot be locked there, and never stays silent', () => {
  assert.equal(dropInFile('win32'), null)
  assert.equal(dropInFile('aix'), null)
  const windows = lockProblem({ pluginRoot: 'C:\\harness', interpreter: 'C:\\node.exe', dropIn: null, platform: 'win32' })
  assert.equal(lockLine(windows), 'The harness cannot check on Windows whether it is locked: it cannot tell there who owns a file, so it cannot say whether an agent running as you can switch it off.')
  const other = lockProblem({ pluginRoot: '/opt/harness', interpreter: '/usr/bin/node', dropIn: null, platform: 'aix' })
  assert.equal(lockLine(other), "The harness cannot check here whether it is locked: Claude Code's documentation names no managed settings folder for this system, so nothing root-owned is known to keep it switched on.")
})

test('on WSL the line says the harness cannot be locked there, even with every path root\'s, because Claude Code says its managed settings folder there is user-writable', (t) => {
  // Claude Code's managed settings page: "On WSL, `/etc/claude-code` is user-writable as well".
  const box = sandbox(t)
  const at = installation(box)
  const wsl = 'The harness cannot be locked on WSL: Claude Code\'s documentation says the folder it reads managed settings from there, /etc/claude-code, is user-writable, so an agent running as you can switch the harness off.'
  // The kernel names itself so on WSL 2 and on WSL 1, in `uname -r` and in /proc/version.
  for (const release of ['5.15.153.1-microsoft-standard-WSL2', '4.4.0-19041-Microsoft', '6.8.0-45-generic\nLinux version 5.15.167.4-microsoft-standard-WSL2 (root@f9c826d3017f) (gcc (GCC) 11.2.0)']) {
    const problem = lockProblem({ pluginRoot: at.plugin, interpreter: at.node, dropIn: at.dropIn, platform: 'linux', release }, { ownerOf: ownerOf(), lstat: lstatIn(box) })
    assert.deepEqual(problem, { check: 'platform', platform: 'wsl' }, release)
    assert.equal(lockLine(problem), wsl)
  }
  // Any other Linux is checked as it is.
  const linux = lockProblem({ pluginRoot: at.plugin, interpreter: at.node, dropIn: at.dropIn, platform: 'linux', release: '6.8.0-45-generic\nLinux version 6.8.0-45-generic (buildd@lcy02-amd64-075)' }, { ownerOf: ownerOf(), lstat: lstatIn(box) })
  assert.equal(linux, null)
})

test('the managed setting is looked for in the folder Claude Code reads managed settings from, as a drop-in of its own', () => {
  assert.equal(dropInFile('darwin'), '/Library/Application Support/ClaudeCode/managed-settings.d/50-harness.json')
  assert.equal(dropInFile('linux'), '/etc/claude-code/managed-settings.d/50-harness.json')
  assert.equal(PLUGIN_ID, 'harness@harness-managed')
})
