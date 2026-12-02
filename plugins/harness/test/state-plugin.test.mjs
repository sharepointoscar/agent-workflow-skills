/**
 * #10 · [Task] A new session inherits the state of the task, not a retelling.
 *
 * The wiring of the state: that Claude Code is told to run the hook whenever a
 * session starts, that `/harness:state` runs the command that ships in the
 * plugin and shows the record, and that the README says what a person and an
 * agent need to know.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { TOOL_PREFIX, recordState } from './helpers/state-server.mjs'

const readJson = (...parts) => JSON.parse(readFileSync(join(PLUGIN_ROOT, ...parts), 'utf8'))

test('Claude Code runs the state hook every time a session starts: new, resumed, forked, cleared or compacted', () => {
  const groups = readJson('hooks', 'hooks.json').hooks.SessionStart ?? []
  const handlers = groups.flatMap((group) => group.hooks.map((handler) => ({ matcher: group.matcher ?? null, ...handler })))
  const state = handlers.filter((handler) => (handler.args ?? []).some((arg) => arg === '${CLAUDE_PLUGIN_ROOT}/hooks/state.mjs'))

  assert.equal(state.length, 1, 'exactly one state hook on SessionStart')
  assert.equal(state[0].type, 'command')
  assert.deepEqual([state[0].command, state[0].args[0]], ['/bin/sh', '${CLAUDE_PLUGIN_ROOT}/runtime/run'], 'started by /bin/sh through runtime/run, so the node installed beside it runs the script, and the path stays one argument that no shell re-reads')
  assert.equal(state[0].matcher, null, 'no matcher: SessionStart is matched on how the session started, and the state is wanted however it did')
  assert.notEqual(state[0].async, true, 'the context must be there before the first prompt is answered')
  assert.ok(state[0].timeout <= 30, 'a session start is not kept waiting long')
  assert.ok(existsSync(join(PLUGIN_ROOT, 'hooks', 'state.mjs')))
})

/**
 * What typing `/harness:state <given>` runs, and what an agent runs when it
 * calls the command. Claude Code puts the plugin's folder and what was given
 * into the command's text, and the agent runs the command line it is handed
 * (seen live on 2.1.311 for `/harness:receipt`, which is defined the same
 * way). So this is that line, run by a real shell.
 */
function typeStateCommand(box, cwd, given) {
  const { content } = readJson('.claude-plugin', 'plugin.json').commands.state
  const lines = content.split('\n')
  const start = lines.findIndex((line) => line.startsWith('/bin/sh '))
  const blank = lines.findIndex((line, i) => i > start && line.trim() === '')
  const commandLine = lines.slice(start, blank === -1 ? undefined : blank).join('\n').replaceAll('${CLAUDE_PLUGIN_ROOT}', PLUGIN_ROOT).replaceAll('$ARGUMENTS', given)
  return spawnSync('/bin/sh', ['-c', commandLine], { cwd, env: box.env, encoding: 'utf8' })
}

test('/harness:state runs the state command that ships in the plugin, and its description tells an agent when to record and with which tool', () => {
  // Ruling of 2026-11-11: an agent records through the tool server, and the command keeps show only.
  const state = readJson('.claude-plugin', 'plugin.json').commands?.state
  assert.ok(state, 'the manifest declares a `state` command, which Claude Code offers as /harness:state')

  const script = /\$\{CLAUDE_PLUGIN_ROOT\}(\/[\w./-]+\.mjs)/.exec(state.content)?.[1]
  assert.equal(script, '/scripts/state.mjs')
  assert.ok(existsSync(join(PLUGIN_ROOT, script)), 'the script the command runs exists')
  assert.match(state.content, /\$ARGUMENTS/, 'what is given after the command reaches the script')
  assert.equal(state.allowedTools, undefined, 'the command pre-approves nothing: running it is asked for like any other Bash call')

  // The description is all an agent sees of the command before it calls it.
  for (const word of ['step', 'decision', 'failure', 'artifact', 'approval']) assert.match(state.description, new RegExp(`\\b${word}`), `the description names the ${word}`)
  assert.match(state.description, /next session/, 'and says why to record: the next session inherits it')
  assert.ok(state.description.includes(`${TOOL_PREFIX}record`), 'and names the tool an agent records with')
  for (const word of ['show', '--json', '--offline']) assert.ok(state.argumentHint.includes(word), `the hint offers ${word}`)
  for (const word of ['step', 'decision', 'failure', 'artifact', 'approval']) assert.ok(!state.argumentHint.includes(word), `and no longer offers ${word}, which the command does not record`)
})

test('what is given after /harness:state is never run by the shell, and a word that used to record is refused with the tool that records now', (t) => {
  // Ruling of 2026-11-11: recording goes through the tool server; the command keeps show only.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  box.fakeGh({ issue: null }) // the tests may not talk to GitHub
  const given = 'Use $(touch RAN-ONE) and `touch RAN-TWO`; touch RAN-THREE & it\'s "quoted" #10 > RAN-FOUR'

  const refused = typeStateCommand(box, repo, `decision ${given}`)

  assert.equal(refused.status, 2)
  assert.equal(refused.stdout, '')
  assert.match(refused.stderr, /^This command no longer records: record the decision with the mcp__plugin_harness_state__record tool/)
  assert.deepEqual(box.files(), [], 'nothing was recorded')
  assert.deepEqual(readdirSync(repo).sort(), ['.git', 'note.txt'], 'nothing in the text was run')

  recordState(box, repo, 'decision', given)
  const file = join(box.harnessHome, 'state', 'shop', '10.json')
  const shown = typeStateCommand(box, repo, '')
  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /^State of #10\n/, 'with nothing given, the state is shown')
  assert.ok(typeStateCommand(box, repo, 'show --offline').stdout.includes(`1. ${given} (`), 'and what was recorded is shown as written')
  assert.equal(typeStateCommand(box, repo, '--json').stdout, readFileSync(file, 'utf8'))
  assert.equal(typeStateCommand(box, repo, 'step Reading the review').status, 2)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).current_step, null, 'the step was not set through the command')
  assert.deepEqual(readdirSync(repo).sort(), ['.git', 'note.txt'])
})

test('the README says where the state is kept, how an agent adds to it, and how much of it a session is handed', async () => {
  // Ruling of 2026-11-11: recording moved to the tool server, so the README names its tools and says where the recording words went.
  const { CONTEXT_MAX, KINDS, STEP, TEXT_MAX } = await import('../lib/state.mjs')
  const readme = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8')
  const start = readme.indexOf('\n## The harness plugin\n')
  const next = readme.indexOf('\n## ', start + 1)
  const harness = readme.slice(start, next === -1 ? undefined : next)
  const from = harness.indexOf('\n### The state of a task\n')
  assert.notEqual(from, -1, 'the harness section has a part for the state of a task')
  const to = harness.indexOf('\n### ', from + 1)
  const section = harness.slice(from, to === -1 ? undefined : to)

  const number = (n) => n.toLocaleString('en-US')
  for (const needle of [
    '~/.claude/harness/state/<host>/<owner>/<repo>/<task>.json',
    '/harness:state',
    'SessionStart',
    'HARNESS_HOME',
    '--args-stdin',
    '--json',
    '--offline',
    `${number(TEXT_MAX)} characters`,
    `${number(CONTEXT_MAX)} characters`,
    '.damaged-',
    STEP,
    ...Object.keys(KINDS),
    ...Object.values(KINDS).map((kind) => kind.list),
    'current_step',
    'updated_at',
    `${TOOL_PREFIX}record`,
    `${TOOL_PREFIX}show`,
    'mcpServers',
    'This command no longer records',
  ]) {
    assert.ok(section.includes(needle), `the section mentions ${needle}`)
  }
})
