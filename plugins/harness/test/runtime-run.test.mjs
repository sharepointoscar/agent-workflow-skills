/**
 * `runtime/run`, the one script every hook, tool server and command of the
 * plugin is started through (`hooks/hooks.json`, `.claude-plugin/plugin.json`).
 *
 * Once the harness is installed with `sudo`, the Node.js that runs it is a
 * root-owned copy kept beside this script, `runtime/node`, so no `node` the
 * person's account can write or put first on PATH runs a hook. A checkout run
 * with `claude --plugin-dir plugins/harness` has no such copy, and then the
 * `node` on PATH runs it, as it always did.
 *
 * Each test runs a copy of the real script with `/bin/sh`, as Claude Code
 * does, and puts a stand-in for `node` where it should, and should not, be
 * found. The stand-in is a shell script that writes down how it was started.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

const RUN = join(PLUGIN_ROOT, 'runtime', 'run')

/** A shell word that `/bin/sh` reads back as `text`. */
const word = (text) => `'${text.replaceAll("'", `'\\''`)}'`

/**
 * A stand-in for `node` at `path`: it writes how it was started to `record`,
 * one argument per line in brackets, then the first line it read on stdin,
 * says how many arguments it had, and exits with `status`. It runs no other
 * program, so it works with an empty PATH.
 */
function fakeNode(path, record, status = 0) {
  writeFileSync(
    path,
    [
      '#!/bin/sh',
      `{ printf '%s\\n' "$0"; for a in "$@"; do printf '[%s]\\n' "$a"; done; IFS= read -r first; printf 'stdin [%s]\\n' "$first"; } > ${word(record)}`,
      'echo "ran with $# arguments"',
      `exit ${status}`,
      '',
    ].join('\n'),
  )
  chmodSync(path, 0o755)
}

/** A stand-in for a program that only notes it was run, so a test can show it never was. */
function tripwire(folder, name, record) {
  const path = join(folder, name)
  writeFileSync(path, `#!/bin/sh\nprintf '%s ran\\n' ${word(name)} >> ${word(record)}\n`)
  chmodSync(path, 0o755)
}

/** The plugin as installed: a copy of `runtime/run` in a folder whose name a shell would trip on. */
function installed(box) {
  const plugin = join(box.root, `Application Support's $HOME "dir"`, 'plugins', 'harness')
  mkdirSync(join(plugin, 'runtime'), { recursive: true })
  copyFileSync(RUN, join(plugin, 'runtime', 'run'))
  return plugin
}

/** A PATH of one folder, holding only what the test puts there. */
function pathOf(box, name) {
  const folder = join(box.root, name)
  mkdirSync(folder, { recursive: true })
  return folder
}

/** Start `runtime/run` as Claude Code does: `/bin/sh`, the script, then the hook's script and its arguments. */
const start = (run, args, env) => spawnSync('/bin/sh', [run, ...args], { env, input: 'what the hook was handed\n', encoding: 'utf8' })

test('a hook started through runtime/run is run by the node installed beside it, with every argument and its input as given, and never by a node on PATH', (t) => {
  const box = sandbox(t)
  const plugin = installed(box)
  const beside = join(box.root, 'beside.txt')
  fakeNode(join(plugin, 'runtime', 'node'), beside, 3)

  // A node an agent could have put first on PATH, and the programs a script might lean on to find its own folder.
  const onPath = pathOf(box, 'on-path')
  const trips = join(box.root, 'tripped.txt')
  fakeNode(join(onPath, 'node'), trips)
  for (const name of ['dirname', 'basename', 'readlink', 'realpath']) tripwire(onPath, name, trips)

  const script = join(plugin, 'hooks', 'state.mjs')
  const run = start(join(plugin, 'runtime', 'run'), [script, 'two words', `it's "$HOME" $(touch RAN)`], { PATH: onPath })

  assert.equal(run.status, 3, `the hook's own exit status reaches Claude Code; stderr: ${run.stderr}`)
  assert.equal(run.stdout, 'ran with 3 arguments\n', 'and its output')
  assert.equal(
    readFileSync(beside, 'utf8'),
    [join(plugin, 'runtime', 'node'), `[${script}]`, '[two words]', `[it's "$HOME" $(touch RAN)]`, 'stdin [what the hook was handed]', ''].join('\n'),
    'the node beside runtime/run was started, with each argument as one argument, unread by any shell, and the input the hook was handed',
  )
  assert.ok(!existsSync(trips), 'nothing on PATH was run: neither its node nor any program runtime/run could have used to find its folder')
})

test('with no node installed beside it, runtime/run starts the node on PATH, which is how a checkout run with --plugin-dir works', (t) => {
  const box = sandbox(t)
  const plugin = installed(box)
  const onPath = pathOf(box, 'on-path')
  const record = join(box.root, 'on-path.txt')
  fakeNode(join(onPath, 'node'), record)

  const script = join(plugin, 'servers', 'state.mjs')
  const run = start(join(plugin, 'runtime', 'run'), [script, '--args-stdin'], { PATH: onPath })

  assert.equal(run.status, 0, run.stderr)
  assert.equal(readFileSync(record, 'utf8'), [join(onPath, 'node'), `[${script}]`, '[--args-stdin]', 'stdin [what the hook was handed]', ''].join('\n'))
})

test('a node installed beside runtime/run that cannot be started stops the hook, and no node on PATH is started in its place', (t) => {
  const box = sandbox(t)
  const onPath = pathOf(box, 'on-path')
  const record = join(box.root, 'on-path.txt')
  fakeNode(join(onPath, 'node'), record)

  const broken = {
    'a file that is not executable': (node) => {
      writeFileSync(node, '#!/bin/sh\necho should not run\n')
      chmodSync(node, 0o644)
    },
    'a link to nothing': (node) => symlinkSync(join(box.root, 'gone', 'node'), node),
  }
  for (const [name, make] of Object.entries(broken)) {
    const plugin = installed(box)
    const node = join(plugin, 'runtime', 'node')
    if (existsSync(node)) throw new Error('each case starts from a fresh copy')
    make(node)
    const run = start(join(plugin, 'runtime', 'run'), [join(plugin, 'hooks', 'gates.mjs')], { PATH: onPath })
    assert.notEqual(run.status, 0, `${name}: the hook fails, which a hook registered to fail closed turns into a refusal`)
    assert.equal(run.stdout, '', `${name}: nothing ran`)
    assert.ok(!existsSync(record), `${name}: the node on PATH was not started in its place`)
    t.diagnostic(`${name}: exit ${run.status}, ${run.stderr.trim()}`)
    // The next case installs afresh at the same path.
    rmSync(join(plugin, '..', '..'), { recursive: true, force: true })
  }
})

test('the node installed beside runtime/run is never committed: each install copies it in with sudo', () => {
  const ignored = spawnSync('git', ['check-ignore', '--quiet', '--no-index', 'runtime/node'], { cwd: PLUGIN_ROOT })
  assert.equal(ignored.status, 0, 'git ignores plugins/harness/runtime/node')
  const tracked = spawnSync('git', ['ls-files', '--error-unmatch', 'runtime/run'], { cwd: PLUGIN_ROOT, encoding: 'utf8' })
  assert.equal(tracked.status, 0, `runtime/run itself is committed: ${tracked.stderr}`)
})
