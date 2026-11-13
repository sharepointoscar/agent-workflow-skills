/**
 * #18 · The harness itself cannot be switched off without sudo: a person can
 * rely on the harness being there, because an agent running under their
 * account cannot disable the plugin, edit its code or remove its hooks.
 *
 * A locked harness on macOS lives in
 * `/Library/Application Support/ClaudeCode/harness-marketplace/`, a path with
 * a space in it, and Claude Code starts every hook as
 * `/bin/sh "<plugin>/runtime/run" "<plugin>/hooks/<script>.mjs"`. These tests
 * copy the whole plugin into a folder of that name in a sandbox and start its
 * real `SessionStart` hook that way, with the payload Claude Code hands it on
 * stdin: once with a Node.js installed beside `runtime/run`, as a `sudo`
 * install leaves it, and once without one, as in a checkout, where the `node`
 * on PATH runs it. `test/runtime-run.test.mjs` holds `runtime/run` on its own,
 * with stand-ins for Node.js; here the hook and the Node.js are real.
 *
 * The copy is the account's own, so the hook's one line says the harness is
 * not locked, naming the copy's folder: that line is how a test can see the
 * hook ran from where it was started, spaces and all.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, constants, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

const SESSION = '77777777-8888-4999-aaaa-bbbbbbbbbbbb'

/** A shell word that `/bin/sh` reads back as `text`. */
const word = (text) => `'${text.replaceAll("'", `'\\''`)}'`

/** The whole plugin copied to where a `sudo` install puts it on macOS, inside `box`, without any Node.js of the checkout's. */
function installed(box) {
  const plugin = join(box.root, 'Library', 'Application Support', 'ClaudeCode', 'harness-marketplace', 'plugins', 'harness')
  cpSync(PLUGIN_ROOT, plugin, { recursive: true, verbatimSymlinks: true, filter: (source) => source !== join(PLUGIN_ROOT, 'runtime', 'node') })
  assert.ok(!existsSync(join(plugin, 'runtime', 'node')), 'the copy starts with no runtime/node')
  return plugin
}

/** A folder for PATH holding one `node`, which writes `name` to `record` and then does `then`. */
function pathWithNode(box, name, record, then) {
  const folder = join(box.root, name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'node'), `#!/bin/sh\nprintf '%s\\n' ${word(name)} >> ${word(record)}\n${then}\n`)
  chmodSync(join(folder, 'node'), 0o755)
  return folder
}

/** Start the plugin's `SessionStart` hook as Claude Code does, with `PATH` as given, and return the process. */
function sessionStart(box, plugin, path) {
  const payload = {
    session_id: SESSION,
    transcript_path: join(box.projects, 'project', `${SESSION}.jsonl`),
    cwd: box.folder('not-a-repository'),
    hook_event_name: 'SessionStart',
    source: 'startup',
    model: 'claude-test-model-1',
  }
  return spawnSync('/bin/sh', [join(plugin, 'runtime', 'run'), join(plugin, 'hooks', 'state.mjs')], {
    input: JSON.stringify(payload),
    env: { ...box.env, PATH: path },
    encoding: 'utf8',
    cwd: box.root,
  })
}

/** What the hook must answer from the copy at `plugin`: one line, naming that folder, and nothing else. */
function assertToldFrom(run, plugin, how) {
  assert.equal(run.status, 0, `${how}: the session starts; stderr: ${run.stderr}`)
  assert.equal(run.stderr, '', `${how}: the hook writes nothing to stderr`)
  const told = JSON.parse(run.stdout)
  assert.deepEqual(Object.keys(told), ['systemMessage'], `${how}: one line for the person, and no context outside a repository`)
  assert.ok(
    told.systemMessage.startsWith(`The harness is not locked: its code in ${plugin} can be changed without sudo, because ${plugin} `),
    `${how}: the line names the folder the hook was started from, spaces and all: ${told.systemMessage}`,
  )
}

test('a hook started from a plugin folder whose path has a space in it is run by the Node.js installed beside runtime/run, and never by the node on PATH', (t) => {
  const box = sandbox(t)
  const plugin = installed(box)
  // A real Node.js where a sudo install puts one; a clone where the file system can make one, a copy where it cannot.
  copyFileSync(process.execPath, join(plugin, 'runtime', 'node'), constants.COPYFILE_FICLONE)
  chmodSync(join(plugin, 'runtime', 'node'), 0o755)
  const tripped = join(box.root, 'tripped.txt')
  const onPath = pathWithNode(box, 'node-on-path', tripped, 'exit 97')

  const run = sessionStart(box, plugin, `${onPath}:/usr/bin:/bin`)

  assertToldFrom(run, plugin, 'with runtime/node')
  assert.ok(!existsSync(tripped), 'the node on PATH was never started')
})

test('a hook started from a plugin folder whose path has a space in it, with no Node.js installed beside runtime/run, is run by the node on PATH', (t) => {
  const box = sandbox(t)
  const plugin = installed(box)
  const ran = join(box.root, 'ran.txt')
  const onPath = pathWithNode(box, 'node-on-path', ran, `exec ${word(process.execPath)} "$@"`)

  const run = sessionStart(box, plugin, `${onPath}:/usr/bin:/bin`)

  assertToldFrom(run, plugin, 'without runtime/node')
  assert.equal(readFileSync(ran, 'utf8'), 'node-on-path\n', 'the node on PATH ran the hook, once')
})
