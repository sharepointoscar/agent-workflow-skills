/**
 * #18 · The harness itself cannot be switched off without sudo: a person can
 * rely on the harness being there, because an agent running under their
 * account cannot disable the plugin, edit its code or remove its hooks.
 *
 * What root installs in "Locking the harness" comes from its publishers, never
 * from the person: the plugin from GitHub, at the `main` commit the person
 * approved and read there themselves, and Node.js from nodejs.org, at a pinned
 * release, checked against that release's `SHASUMS256.txt`. A checkout or a
 * Node.js of the person's is no source for it, since an agent running as the
 * person can change either.
 *
 * A test can neither run `sudo` nor depend on GitHub or nodejs.org, so the
 * README's own lines are run here as this account, in a sandbox: `sudo ` and
 * the owner arguments are taken out, and the two URLs point at a local
 * repository and a local copy of a release. The clone is copied only when it
 * is at exactly the commit given, and Node.js is put in place only when its
 * archive matches its line. What a sandbox cannot show is held to the text:
 * the URLs, that Git and curl run with nothing of the person's, and that the
 * source folder is in a folder only root can write.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

const README = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8')

/** The text of the README section headed `heading`, up to the next heading of its level or above. */
function section(heading) {
  const level = heading.match(/^#+/)[0].length
  const start = README.split('\n').findIndex((line) => line === heading)
  assert.notEqual(start, -1, `the README has a section ${heading}`)
  const lines = README.split('\n').slice(start + 1)
  const end = lines.findIndex((line) => new RegExp(`^#{1,${level}} `).test(line))
  return lines.slice(0, end === -1 ? undefined : end).join('\n')
}

/** The first fenced bash block of `text` after `marker`. */
function blockAfter(text, marker) {
  const at = text.indexOf(marker)
  assert.notEqual(at, -1, `the README says ${marker}`)
  const found = /```bash\n([\s\S]*?)\n```/.exec(text.slice(at))
  assert.ok(found, `a bash block follows ${marker}`)
  return found[1]
}

const LOCK = section('### Locking the harness')
const INSTALL = blockAfter(LOCK, '**To lock it.**')
const UPDATE = blockAfter(LOCK, '**To update it**')
const SCRIPT = [...LOCK.matchAll(/```bash\n([\s\S]*?)\n```/g)].map((match) => match[1]).join('\n')

const ROOT = { darwin: '/Library/Application Support/ClaudeCode/harness-marketplace', linux: '/opt/claude-harness-marketplace' }
const SRC = { darwin: '/Library/Application Support/ClaudeCode/harness-source', linux: '/opt/claude-harness-source' }
const REPO = 'https://github.com/sharepointoscar/agent-workflow-skills.git'
const DIST = 'https://nodejs.org/dist/'
/** Git as root, with the person's environment and every Git setting outside the clone shut out. */
const GIT = 'sudo /usr/bin/env -i PATH=/usr/bin:/bin GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null /usr/bin/git'
/** curl as root, with the person's environment and `.curlrc` shut out (`-q` first). */
const CURL = 'sudo /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/curl -q -fsSL -o'
const CLONE = `${GIT} clone --quiet --no-checkout ${REPO} "$SRC/code"`
const CHECKOUT = `${GIT} -C "$SRC/code" checkout --quiet --detach "$COMMIT"`
/**
 * The plugin is replaced only when the clone is at exactly `COMMIT` (a short
 * hash or a branch name is not) and that commit holds `plugins/harness`: the
 * old plugin is never removed for a copy that cannot happen.
 */
const GUARD = `if [ "$(${GIT} -C "$SRC/code" rev-parse HEAD)" != "$COMMIT" ]; then echo "STOP: the clone is not at $COMMIT, so the plugin was not copied"; elif [ -d "$SRC/code/plugins/harness" ]; then sudo /bin/rm -Rf "$ROOT/plugins/harness" && sudo /bin/cp -RP "$SRC/code/plugins/harness" "$ROOT/plugins/"; else echo "STOP: $COMMIT has no plugins/harness, so the plugin was not copied"; fi`
const SHASUMS = `${CURL} "$SRC/SHASUMS256.txt" "${DIST}$NODE/SHASUMS256.txt"`
const ARCHIVE = `${CURL} "$SRC/node-$NODE-$ARCH.tar.gz" "${DIST}$NODE/node-$NODE-$ARCH.tar.gz"`
/** Only an archive that matches its line in SHASUMS256.txt is opened, and only its `bin/node` comes out, owned by root. */
const CHECK = `/usr/bin/awk -v f="node-$NODE-$ARCH.tar.gz" -v d="$SRC" '$2 == f { print $1 "  " d "/" $2 }' "$SRC/SHASUMS256.txt" | /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/shasum -a 256 -c - && sudo /usr/bin/tar -xzf "$SRC/node-$NODE-$ARCH.tar.gz" --no-same-owner --strip-components=2 -C "$ROOT/plugins/harness/runtime" "node-$NODE-$ARCH/bin/node"   # Linux: /usr/bin/sha256sum -c -, and /bin/tar`
const ARCH = 'case "$(/usr/bin/uname -sm)" in "Darwin arm64") ARCH=darwin-arm64 ;; "Darwin x86_64") ARCH=darwin-x64 ;; "Linux x86_64") ARCH=linux-x64 ;; "Linux aarch64") ARCH=linux-arm64 ;; *) ARCH=unknown ;; esac   # Linux: /bin/uname'
const RM_NODE = 'sudo /bin/rm -f "$ROOT/plugins/harness/runtime/node"'
const VERSION = '"$ROOT/plugins/harness/runtime/node" --version'

const linesOf = (block) => block.split('\n')

/** Where `line` is in `block`, which must hold it exactly `times` times; the first place. */
function lineAt(block, line, times = 1) {
  const at = linesOf(block).flatMap((text, i) => (text === line ? [i] : []))
  assert.equal(at.length, times, `the block runs, ${times} times: ${line}`)
  return at[0]
}

/** The source folder is removed twice: before the clone, and once the lock is done. */
const RM_SRC = 'sudo /bin/rm -Rf "$SRC"'

for (const [name, block] of [['locking', INSTALL], ['updating', UPDATE]]) {
  test(`${name} takes the plugin from GitHub at the commit the person approved, and replaces it only when the clone is at exactly that commit`, () => {
    assert.match(block, /^COMMIT=""   # .*GitHub/m, 'COMMIT is set by the person, from GitHub')
    const order = [lineAt(block, RM_SRC, 2), ...['sudo /usr/bin/install -d -o 0 -g 0 -m 755 "$SRC"', CLONE, CHECKOUT, GUARD].map((line) => lineAt(block, line))]
    assert.deepEqual(order, [...order].sort((a, b) => a - b), 'old source removed, a fresh root-owned folder, the clone, the commit, then the guarded copy')
    assert.deepEqual(linesOf(block).filter((line) => line.includes('/bin/cp ')), [GUARD], 'the guarded line is the only copy, and it copies from the clone')
  })

  test(`${name} takes Node.js from nodejs.org at the pinned release, and extracts it only from an archive that matches its line in SHASUMS256.txt`, () => {
    assert.match(block, /^NODE=v22\.\d+\.\d+   # /m, 'a pinned release of the Node.js the harness is developed on')
    lineAt(block, ARCH)
    const order = [SHASUMS, ARCHIVE, RM_NODE, CHECK, VERSION].map((line) => lineAt(block, line))
    assert.deepEqual(order, [...order].sort((a, b) => a - b), 'both downloads, then runtime/node removed, then the check and the extraction, then the version')
    assert.equal(order[3], order[2] + 1, 'runtime/node is removed on the line before it is extracted')
    assert.equal(linesOf(block).at(-1), RM_SRC, 'the source folder is removed at the end')
  })
}

test('nothing root installs comes from the person: no checkout, no Node.js of theirs, and Git and curl run with nothing of theirs', () => {
  assert.ok(!SCRIPT.includes('command -v node'), 'no Node.js found on PATH')
  assert.ok(!/cp -RP plugins\/harness/.test(SCRIPT), 'no copy from a checkout')
  assert.ok(!/nvm/i.test(SCRIPT))
  const gits = SCRIPT.split('/usr/bin/git ').length - 1
  assert.equal(SCRIPT.split(`${GIT} `).length - 1, gits, 'every git run is run with an empty environment and without the system\'s or the person\'s Git settings')
  const curls = SCRIPT.split('/usr/bin/curl ').length - 1
  assert.equal(SCRIPT.split(`${CURL} `).length - 1, curls, 'every curl run is run with an empty environment and without a .curlrc')
  for (const url of SCRIPT.match(/https:\/\/\S+/g) ?? []) assert.ok(url === REPO || url.startsWith(`${DIST}$NODE/`), `only GitHub and nodejs.org are fetched from: ${url}`)
  for (const program of [...SCRIPT.matchAll(/\/usr\/bin\/env -i (?:[A-Z_0-9]+=\S+ )+(\S+)/g)].map((match) => match[1])) {
    assert.match(program, /^\/(usr\/)?(s?bin)\/[a-z0-9]+$/, `what env runs is named by its full path: ${program}`)
  }
})

test('the source folder is beside the marketplace, in a folder only root can write, made root\'s before anything is cloned, and never in a temporary folder', () => {
  assert.ok(INSTALL.includes(`SRC="${SRC.darwin}"   # Linux: ${SRC.linux}`), 'the source folder, for macOS and for Linux')
  for (const platform of ['darwin', 'linux']) assert.equal(dirname(SRC[platform]), dirname(ROOT[platform]), `the session-start check holds the marketplace's folders to root, so the source folder's too (${platform})`)
  const first = lineAt(INSTALL, 'sudo /usr/bin/install -d -o 0 -g 0 -m 755 "${SRC%/*}" "$ROOT" "$ROOT/.claude-plugin" "$ROOT/plugins" "$SETTINGS"')
  assert.ok(first < lineAt(INSTALL, RM_SRC, 2), 'the folder above it is root\'s before the old source is removed, so nothing can be put in its place')
  assert.ok(!/\/(var\/)?tmp\b/.test(SCRIPT), 'a temporary folder can be written by anyone, who could put a folder or a link in its place')
})

test('the README says why: the commit is read on GitHub, and Node.js is checked against what nodejs.org publishes', () => {
  const text = LOCK.replace(/\s+/g, ' ')
  assert.ok(text.includes('SHASUMS256.txt'))
  assert.ok(text.includes('read `COMMIT` on GitHub yourself, not from a terminal'), 'the lock cannot stop a COMMIT an agent chose')
  assert.ok(!text.includes('from a checkout of this repository'), 'the sudo steps need no checkout')
  assert.ok(!text.includes('otool'), 'the person\'s own Node.js is no longer used, so its libraries are not the question')
})

// ---- The README's lines, run as this account in a sandbox ----

/** The plugin files the local repository holds at each commit. */
const AT_FIRST = { 'plugins/harness/hooks/state.mjs': 'first\n', 'plugins/harness/runtime/run': '#!/bin/sh\nexit 0\n', 'plugins/harness/old.txt': 'gone at the second commit\n' }
const AT_SECOND = { 'plugins/harness/hooks/state.mjs': 'second\n', 'plugins/harness/runtime/run': '#!/bin/sh\nexit 0\n', 'plugins/harness/new.txt': 'new at the second commit\n' }
/** A commit with no plugin at all, as every commit on `main` before the harness was merged. */
const AT_NONE = { 'README.md': 'no plugins/harness at this commit\n' }

/** `git` in `cwd`, with no Git settings but the repository's own; its trimmed stdout. */
function git(home, cwd, ...args) {
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
  const run = spawnSync('git', args, { cwd, env, encoding: 'utf8' })
  assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`)
  return run.stdout.trim()
}

/** A repository standing in for GitHub's, in `folder`, with two commits on main: its URL and their full hashes. */
function upstream(folder) {
  const repo = join(folder, 'upstream')
  mkdirSync(repo)
  git(folder, repo, 'init', '--quiet', '--initial-branch=main')
  const commit = (files, message) => {
    for (const path of readdirSync(repo).filter((name) => name !== '.git')) rmSync(join(repo, path), { recursive: true })
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true })
      writeFileSync(join(repo, path), text)
    }
    git(folder, repo, 'add', '-A')
    git(folder, repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', message)
    return git(folder, repo, 'rev-parse', 'HEAD')
  }
  const first = commit(AT_FIRST, 'first')
  const second = commit(AT_SECOND, 'second')
  const none = commit(AT_NONE, 'no plugin')
  return { url: `file://${repo}`, first, second, none }
}

/** What `ARCH` the README's own `case` line gives on this machine. */
function archHere() {
  const run = spawnSync('/bin/sh', ['-c', `${ARCH.replace(/\s+# Linux: .*$/, '').replace('/usr/bin/uname', existsSync('/usr/bin/uname') ? '/usr/bin/uname' : '/bin/uname')}\nprintf %s "$ARCH"`], { encoding: 'utf8' })
  return run.stdout
}

/** A release standing in for nodejs.org's, in `folder`: one archive, and a SHASUMS256.txt with its line and others; its URL. */
function release(folder, node, arch, { tamper = false, listed = true } = {}) {
  const dist = join(folder, 'dist')
  const name = `node-${node}-${arch}`
  const staging = join(folder, 'staging')
  mkdirSync(join(staging, name, 'bin'), { recursive: true })
  writeFileSync(join(staging, name, 'bin', 'node'), `#!/bin/sh\necho ${node}-from-the-release\n`)
  chmodSync(join(staging, name, 'bin', 'node'), 0o755)
  writeFileSync(join(staging, name, 'bin', 'npm'), '#!/bin/sh\nexit 0\n')
  writeFileSync(join(staging, name, 'README.md'), 'not extracted\n')
  mkdirSync(join(dist, node), { recursive: true })
  const archive = join(dist, node, `${name}.tar.gz`)
  const made = spawnSync('tar', ['-czf', archive, '-C', staging, name], { encoding: 'utf8' })
  assert.equal(made.status, 0, made.stderr)
  const sum = createHash('sha256').update(readFileSync(archive)).digest('hex')
  const lines = [`${'0'.repeat(64)}  node-${node}-aix-ppc64.tar.gz`, ...(listed ? [`${sum}  ${name}.tar.gz`] : []), `${'f'.repeat(64)}  node-${node}.tar.gz`]
  writeFileSync(join(dist, node, 'SHASUMS256.txt'), `${lines.join('\n')}\n`)
  if (tamper) {
    const bytes = readFileSync(archive)
    bytes[bytes.length - 9] ^= 0xff
    writeFileSync(archive, bytes)
  }
  return `file://${dist}/`
}

/** The folders a `sudo` install uses, inside `box`, with spaces in them as on macOS. */
function folders(box) {
  const base = join(box.root, 'Library', 'Application Support', 'ClaudeCode')
  return { root: join(base, 'harness-marketplace'), src: join(base, 'harness-source'), settings: join(base, 'managed-settings.d') }
}

/** A shell word that `/bin/sh` reads back as `text`. */
const word = (text) => `'${text.replaceAll("'", `'\\''`)}'`

/**
 * `block` as this account can run it: `sudo ` and the owner arguments taken
 * out, the person's own lines (COMMIT, ROOT, SRC, SETTINGS, the uninstall)
 * replaced by the sandbox's, and the URLs pointed at `upstreamUrl` and
 * `distUrl`. Nothing else changes.
 */
function runnable(block, { commit, at, upstreamUrl, distUrl }) {
  const own = /^(COMMIT|ROOT|SRC|SETTINGS)=|^claude plugin /
  const body = linesOf(block)
    .filter((line) => !own.test(line))
    .map((line) => {
      let out = line.replaceAll('sudo ', '').replaceAll('-o 0 -g 0 ', '').replace(/-exec \/usr\/sbin\/chown 0:0 \{\} \+ /g, '')
      out = out.replaceAll(REPO, upstreamUrl).replaceAll(DIST, distUrl)
      if (process.platform === 'linux') out = out.replace('/usr/bin/shasum -a 256 -c -', '/usr/bin/sha256sum -c -').replace('/usr/bin/uname', '/bin/uname')
      return out
    })
  return [`COMMIT=${word(commit)}`, `ROOT=${word(at.root)}`, `SRC=${word(at.src)}`, `SETTINGS=${word(at.settings)}`, ...body, ''].join('\n')
}

/** Run `script` with `shell`, under the sandbox's environment. */
function run(box, shell, script) {
  const file = join(box.root, `script-${Math.random().toString(36).slice(2)}.sh`)
  writeFileSync(file, script)
  return spawnSync(shell, [file], { env: box.env, encoding: 'utf8', cwd: box.root })
}

const NODE_PIN = /^NODE=(v\d+\.\d+\.\d+)/m.exec(INSTALL)?.[1] ?? 'v0.0.0'
const pluginOf = (at) => join(at.root, 'plugins', 'harness')

let made = null

/**
 * The stand-ins for GitHub and nodejs.org, made once for this test file and
 * only read by its tests: the repository, and three releases (as published,
 * with its archive changed, and with no line for its archive).
 */
function fixtures() {
  if (made === null) {
    const folder = mkdtempSync(join(realpathSync(tmpdir()), 'harness-lock-source-'))
    process.on('exit', () => rmSync(folder, { recursive: true, force: true }))
    const arch = archHere()
    const releaseIn = (name, options) => {
      mkdirSync(join(folder, name))
      return release(join(folder, name), NODE_PIN, arch, options)
    }
    made = { up: upstream(folder), published: releaseIn('published'), changed: releaseIn('changed', { tamper: true }), unlisted: releaseIn('unlisted', { listed: false }) }
  }
  return made
}

/** The README's `block` with `commit`, run by `shell` in a new sandbox of `t`, against `distUrl`; the folders and the run. */
function lockedBy(t, shell, block, commit, distUrl, box = sandbox(t)) {
  const at = folders(box)
  return { at, out: run(box, shell, runnable(block, { commit, at, upstreamUrl: fixtures().up.url, distUrl })) }
}

/** The lock as it should go: the plugin at the approved commit, only `bin/node` from the archive, and the source folder gone. */
function assertLocked({ at, out }, state) {
  assert.ok(!out.stdout.includes('STOP'), out.stdout + out.stderr)
  assert.equal(readFileSync(join(pluginOf(at), 'hooks', 'state.mjs'), 'utf8'), state, 'the plugin is the one at the approved commit')
  assert.deepEqual(readdirSync(join(pluginOf(at), 'runtime')).sort(), ['node', 'run'], 'only bin/node comes out of the archive')
  assert.ok(out.stdout.includes(`${NODE_PIN}-from-the-release`), `the version line ran the extracted Node.js: ${out.stdout}${out.stderr}`)
  assert.equal(JSON.parse(readFileSync(join(at.root, '.claude-plugin', 'marketplace.json'), 'utf8')).name, 'harness-managed')
  assert.ok(!existsSync(at.src), 'the source folder is removed at the end')
}

// Every case under /bin/sh; the shells a person pastes into run the lock as it should go.
for (const shell of ['/bin/zsh', '/bin/bash'].filter((path) => existsSync(path))) {
  test(`run by ${shell} as this account, the README's lock copies the plugin at the approved commit and the Node.js from a matching archive, and nothing else`, (t) => {
    assertLocked(lockedBy(t, shell, INSTALL, fixtures().up.first, fixtures().published), 'first\n')
  })
}

test('run by /bin/sh as this account, the README\'s lock copies the plugin at the approved commit and the Node.js from a matching archive, and nothing else', (t) => {
  assertLocked(lockedBy(t, '/bin/sh', INSTALL, fixtures().up.first, fixtures().published), 'first\n')
})

test('run by /bin/sh, the README\'s lock copies no plugin when COMMIT is a short hash or a branch name, not the full hash the clone is at', (t) => {
  for (const commit of [fixtures().up.second.slice(0, 12), 'main']) {
    const { at, out } = lockedBy(t, '/bin/sh', INSTALL, commit, fixtures().published)
    assert.ok(out.stdout.includes(`STOP: the clone is not at ${commit}, so the plugin was not copied`), `${commit}: ${out.stdout}${out.stderr}`)
    assert.ok(!existsSync(pluginOf(at)), `${commit}: no plugin is put in place`)
  }
})

test('run by /bin/sh, the README\'s lock puts no Node.js in place from an archive that does not match its line in SHASUMS256.txt, or that has no line there', (t) => {
  for (const [how, distUrl, said] of [['changed', fixtures().changed, 'FAILED'], ['not listed', fixtures().unlisted, 'no properly formatted']]) {
    const { at, out } = lockedBy(t, '/bin/sh', INSTALL, fixtures().up.first, distUrl)
    assert.ok(existsSync(join(pluginOf(at), 'hooks', 'state.mjs')), `${how}: the plugin is in place`)
    assert.ok(!existsSync(join(pluginOf(at), 'runtime', 'node')), `${how}: no Node.js is put in place: ${out.stdout}${out.stderr}`)
    assert.ok(`${out.stdout}${out.stderr}`.includes(said), `${how}: the check says why: ${out.stdout}${out.stderr}`)
    assert.ok(!out.stdout.includes('from-the-release'), `${how}: the version line has nothing to run`)
  }
})

test('run by /bin/sh, the README\'s update replaces the plugin with the one at the newly approved commit, and leaves it alone for any other', (t) => {
  const box = sandbox(t)
  const { up, published } = fixtures()
  const { at } = lockedBy(t, '/bin/sh', INSTALL, up.first, published, box)
  assert.ok(existsSync(join(pluginOf(at), 'old.txt')))
  const refused = lockedBy(t, '/bin/sh', UPDATE, 'main', published, box)
  assert.ok(refused.out.stdout.includes('STOP'), refused.out.stdout + refused.out.stderr)
  assert.equal(readFileSync(join(pluginOf(at), 'hooks', 'state.mjs'), 'utf8'), 'first\n', 'a refused update leaves the plugin that was there')
  const updated = lockedBy(t, '/bin/sh', UPDATE, up.second, published, box)
  assertLocked(updated, 'second\n')
  assert.ok(!existsSync(join(pluginOf(at), 'old.txt')), 'no file the new commit no longer has is left behind')
  assert.ok(existsSync(join(pluginOf(at), 'new.txt')))
})

test('run by /bin/sh, the README\'s lock copies no plugin, and says why, when COMMIT is a full hash whose commit has no plugins/harness', (t) => {
  const { up, published } = fixtures()
  const { at, out } = lockedBy(t, '/bin/sh', INSTALL, up.none, published)
  assert.ok(out.stdout.includes(`STOP: ${up.none} has no plugins/harness, so the plugin was not copied`), out.stdout + out.stderr)
  assert.ok(!existsSync(pluginOf(at)), 'no plugin is put in place')
})

test('run by /bin/sh, the README\'s update leaves the locked plugin in place when COMMIT is a full hash whose commit has no plugins/harness', (t) => {
  const box = sandbox(t)
  const { up, published } = fixtures()
  const { at } = lockedBy(t, '/bin/sh', INSTALL, up.first, published, box)
  const refused = lockedBy(t, '/bin/sh', UPDATE, up.none, published, box)
  assert.ok(refused.out.stdout.includes(`STOP: ${up.none} has no plugins/harness, so the plugin was not copied`), refused.out.stdout + refused.out.stderr)
  assert.equal(readFileSync(join(pluginOf(at), 'hooks', 'state.mjs'), 'utf8'), 'first\n', 'the plugin that was locked is still there, not removed for a copy that cannot happen')
})
