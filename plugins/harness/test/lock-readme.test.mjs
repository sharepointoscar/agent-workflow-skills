/**
 * #18 · The harness itself cannot be switched off without sudo: a person can
 * rely on the harness being there, because an agent running under their
 * account cannot disable the plugin, edit its code or remove its hooks.
 *
 * The README's "Locking the harness" is what a person runs, with `sudo`, to
 * lock it. A test cannot run `sudo`, so this holds the commands to what the
 * harness checks: the marketplace and the drop-in they write are the ones
 * `lib/lock.mjs` asks for, at the places it looks, in the order that never
 * leaves every call refused, each program run as root is named by its full
 * path, and nothing run as root follows a link. Where root takes the code
 * and the Node.js from is `test/lock-source.test.mjs`.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PLUGIN_ROOT } from './helpers/sandbox.mjs'

const { DROP_IN_NAME, PLUGIN_ID, dropInFile } = await import('../lib/lock.mjs')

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

/** The fenced blocks of `text` in `language`, in order. */
const blocks = (text, language) => [...text.matchAll(new RegExp('```' + language + '\\n([\\s\\S]*?)\\n```', 'g'))].map((match) => match[1])

/** The JSON a heredoc writes to the file whose path ends with `ending`, in `text`. */
function heredoc(text, ending) {
  const found = new RegExp(`/usr/bin/tee "[^"]*${ending.replace(/[.]/g, '\\.')}" >/dev/null <<'?EOF'?\\n([\\s\\S]*?)\\nEOF`).exec(text)
  assert.ok(found, `a heredoc writes ${ending}`)
  return found[1]
}

const LOCK = section('### Locking the harness')
const SCRIPT = blocks(LOCK, 'bash').join('\n')
const ROOT = { darwin: '/Library/Application Support/ClaudeCode/harness-marketplace', linux: '/opt/claude-harness-marketplace' }
/** How `runtime/run` and `runtime/node` get their exec bit: through find, on regular files only. */
const EXEC_BITS = 'sudo /usr/bin/find "$ROOT/plugins/harness/runtime" -type f \\( -name run -o -name node \\) -exec /bin/chmod 755 {} +'

test('the README locks the harness under "The harness plugin", in the folders the harness checks', () => {
  assert.ok(section('## The harness plugin').includes('### Locking the harness'))
  assert.ok(SCRIPT.includes(`ROOT="${ROOT.darwin}"   # Linux: ${ROOT.linux}`), 'the marketplace folder, for macOS and for Linux')
  for (const platform of ['darwin', 'linux']) assert.ok(dropInFile(platform).endsWith(`/managed-settings.d/${DROP_IN_NAME}`))
  assert.ok(SCRIPT.includes(`SETTINGS="${dirname(dropInFile('darwin'))}"   # Linux: ${dirname(dropInFile('linux'))}`), 'the drop-in folder is the one the session-start check reads')
  assert.ok(SCRIPT.includes(`"$SETTINGS/${DROP_IN_NAME}"`))
})

test('the README says where the lock does not hold: Windows and WSL, and a machine whose organization delivers managed settings another way', () => {
  const text = LOCK.replace(/\s+/g, ' ')
  assert.ok(!SCRIPT.includes('WSL'), 'no command is offered for WSL')
  assert.ok(text.includes('Windows and WSL have no lock'))
  assert.ok(text.includes('skips the files in the managed settings folder'), 'a policy from claude.ai or MDM leaves the drop-in unread')
  for (const flag of ['--bare', '--safe-mode']) assert.ok(text.includes(`\`${flag}\``), flag)
})

test('the README says, in Claude Code\'s words, that safe mode loads no managed plugin, and names the issue that keeps an agent from starting such a session', () => {
  const text = LOCK.replace(/\s+/g, ' ')
  // https://code.claude.com/docs/en/env-vars, CLAUDE_CODE_SAFE_MODE: "managed plugins, managed skills, managed CLAUDE.md, and policy-configured MCP servers do not".
  assert.ok(text.includes('"managed plugins, managed skills, managed CLAUDE.md, and policy-configured MCP servers do not"'), 'the documented answer, quoted')
  assert.ok(text.includes('`CLAUDE_CODE_SAFE_MODE`'), 'the variable does what the flag does')
  assert.ok(text.includes('"Directly spawned child processes inherit the variable"'))
  assert.ok(!text.includes('its help does not say which of the two holds'), 'the question the documentation answers is no longer left open')
  assert.ok(text.includes('#22 · An agent cannot start a Claude session without the harness'), 'the work that refuses an agent\'s launch of such a session, by number and title')
})

test('the marketplace the README writes holds the harness alone, under the name the drop-in switches on', () => {
  const market = JSON.parse(heredoc(SCRIPT, '/.claude-plugin/marketplace.json'))
  assert.equal(market.name, 'harness-managed')
  assert.equal(`harness@${market.name}`, PLUGIN_ID)
  assert.equal(typeof market.owner?.name, 'string', 'claude plugin validate requires an owner')
  assert.deepEqual(market.plugins, [{ name: 'harness', source: './plugins/harness' }])
})

test('the drop-in the README writes names the marketplace folder and switches the harness on', () => {
  const text = heredoc(SCRIPT, `/${DROP_IN_NAME}`)
  assert.ok(new RegExp(`<<EOF\\n${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\nEOF`).test(SCRIPT), 'an unquoted heredoc, so $ROOT is written as the folder it names')
  const setting = JSON.parse(text.replace('$ROOT', ROOT.darwin))
  assert.deepEqual(setting, { extraKnownMarketplaces: { 'harness-managed': { source: { source: 'directory', path: ROOT.darwin } } }, enabledPlugins: { [PLUGIN_ID]: true } })
})

test('the README installs in the order that never leaves every call refused, and removes in the reverse order', () => {
  const at = (needle) => {
    const i = SCRIPT.indexOf(needle)
    assert.notEqual(i, -1, `the README runs ${needle}`)
    return i
  }
  assert.ok(at('sudo /usr/bin/tar -xzf "$SRC/node-$NODE-$ARCH.tar.gz"') < at('"$ROOT/plugins/harness/runtime/node" --version'))
  assert.ok(at('"$ROOT/plugins/harness/runtime/node" --version') < at(`sudo /usr/bin/tee "$SETTINGS/${DROP_IN_NAME}"`), 'the copied Node.js is seen to start before the drop-in switches the plugin on')
  assert.ok(at(EXEC_BITS) < at(`sudo /usr/bin/tee "$SETTINGS/${DROP_IN_NAME}"`))
  const lines = SCRIPT.split('\n')
  const removed = (line) => {
    const i = lines.indexOf(line)
    assert.notEqual(i, -1, `the README runs ${line}`)
    return i
  }
  assert.ok(removed(`sudo /bin/rm "$SETTINGS/${DROP_IN_NAME}"`) < removed('sudo /bin/rm -R "$ROOT"'), 'the drop-in goes before the folder it switches on')
})

test('every program the README runs as root is named by its full path, and nothing is left for PATH to pick', () => {
  const sudos = [...SCRIPT.matchAll(/sudo (\S+)/g)].map((match) => match[1])
  assert.ok(sudos.length >= 10)
  for (const program of sudos) assert.match(program, /^\/(usr\/)?(s?bin)\/[a-z]+$/, `sudo ${program}`)
  const execs = [...SCRIPT.matchAll(/-exec (\S+)/g)].map((match) => match[1])
  assert.ok(execs.length >= 4)
  for (const program of execs) assert.match(program, /^\/(usr\/)?(s?bin)\/[a-z]+$/, `what find runs as root is named too: ${program}`)
})

test('nothing the README runs as root follows a link the checkout could hold', () => {
  const lines = SCRIPT.split('\n')
  const asRoot = lines.filter((line) => line.startsWith('sudo '))
  // The copy keeps a link as a link: `-P` is "No symbolic links are followed" (macOS) and "never follow symbolic links in SOURCE" (GNU).
  const copies = lines.filter((line) => line.includes('/bin/cp '))
  assert.equal(copies.length, 2, 'the plugin is copied when locking and when updating')
  for (const line of copies) assert.ok(line.includes(' sudo /bin/cp -RP "$SRC/code/plugins/harness" "$ROOT/plugins/"; else '), line)
  // Owners and modes are set through find, which never follows a link, and only on folders and regular files.
  for (const line of asRoot.filter((line) => /\/(chown|chmod) /.test(line) && line.includes('$ROOT'))) {
    assert.match(line, /^sudo \/usr\/bin\/find "\$ROOT[^"]*" (-type d|-type f) /, `set through find: ${line}`)
  }
  for (const program of ['/usr/sbin/chown', '/bin/chmod']) assert.ok(asRoot.some((line) => line.includes(`-exec ${program} `)), program)
  // A runtime/node already there, a link perhaps, is removed before Node.js is extracted, so the extraction writes a file of its own.
  const at = lines.flatMap((line, i) => (line.includes('sudo /usr/bin/tar -xzf ') ? [i] : []))
  assert.equal(at.length, 2, 'Node.js is extracted when locking and when updating')
  for (const i of at) assert.equal(lines[i - 1], 'sudo /bin/rm -f "$ROOT/plugins/harness/runtime/node"', 'the line before the extraction of Node.js')
  for (const i of at) assert.ok(lines[i].includes(' --no-same-owner '), 'the extracted file is root\'s from the start, not the archive\'s owner\'s')
  assert.equal(lines.filter((line) => line === EXEC_BITS).length, 2, 'the two scripts get their exec bit when locking and when updating')
  const text = LOCK.replace(/\s+/g, ' ')
  assert.ok(text.includes('No command run as root follows a link'), 'the README says why')
})

test('the README ends the install by checking where Claude Code reads the plugin from, and says to stop on a copy under the home folder', () => {
  assert.ok(SCRIPT.includes(`claude plugin list --json | /usr/bin/grep -A 9 '"${PLUGIN_ID}"'`))
  assert.ok(LOCK.includes('`"scope": "managed"`'))
  assert.ok(LOCK.replace(/\s+/g, ' ').includes('If it shows a path under `~/.claude`, stop'))
})

test('the README no longer offers disabling as the way out of a refused call for a locked harness, and shows a hook registered through runtime/run', () => {
  const failing = README.slice(README.indexOf('**When the gates hook cannot start.**'), README.indexOf('A hook that runs and has nothing to say is not a failure'))
  assert.ok(failing.includes('Locking the harness'), 'a locked harness is unlocked with the sudo commands, not disabled')
  assert.ok(!failing.includes('[node ${CLAUDE_PLUGIN_ROOT}/hooks/gates.mjs]'), 'the command it names is no longer node')
  const [snippet] = blocks(section('### Adding a hook to the harness'), 'json')
  const handler = JSON.parse(snippet).hooks[0]
  assert.equal(handler.command, '/bin/sh')
  assert.deepEqual(handler.args, ['${CLAUDE_PLUGIN_ROOT}/runtime/run', '${CLAUDE_PLUGIN_ROOT}/hooks/<concern>.mjs'])
})
