/**
 * #10 · [Task] A new session inherits the state of the task, not a retelling.
 *
 * The tool server an agent records the state through. Ruling of 2026-11-11:
 * recording is a tool call with named arguments, so recorded text never
 * passes through a shell. The server and the hook before each call are run
 * here as the child processes Claude Code starts, in real repositories, with
 * the harness home inside the sandbox. Nothing is mocked.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, closeSync, existsSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { INITIALIZE, INITIALIZED, STATE_HOOK, STATE_SERVER, TOOL_PREFIX, callTool, preToolUsePayload, recordState, runHook, serve } from './helpers/state-server.mjs'

const STATE_COMMAND = join(PLUGIN_ROOT, 'scripts', 'state.mjs')
const stateFile = (box, repo, task) => join(box.harnessHome, 'state', repo, `${task}.json`)
const readState = (box, repo, task) => JSON.parse(readFileSync(stateFile(box, repo, task), 'utf8'))
const texts = (entries) => entries.map((entry) => entry.text)
const readJson = (...parts) => JSON.parse(readFileSync(join(PLUGIN_ROOT, ...parts), 'utf8'))

test('an agent records the step, a decision, a failure, an artifact and a pending approval by calling a tool with named arguments, and reads them back with another', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  box.fakeGh({ issue: null }) // the tests may not talk to GitHub

  const { answer } = serve(box, repo, [INITIALIZE, INITIALIZED, { jsonrpc: '2.0', id: 1, method: 'tools/list' }])
  const tools = Object.fromEntries(answer(1).result.tools.map((tool) => [tool.name, tool]))
  assert.ok(tools.record && tools.show, `the server offers record and show: ${Object.keys(tools)}`)
  assert.deepEqual(tools.record.inputSchema.required, ['kind', 'text'])
  assert.deepEqual(tools.record.inputSchema.properties.kind.enum, ['step', 'decision', 'failure', 'artifact', 'approval'])
  assert.equal(tools.record.inputSchema.properties.text.type, 'string')
  assert.equal(tools.record.inputSchema.additionalProperties, false, 'an argument the tool does not know is refused, not ignored')
  for (const tool of Object.values(tools)) assert.ok(tool.description.length > 40, `${tool.name} says what it is for`)
  assert.match(tools.record.description, /next session/, 'record says why to record: the next session inherits it')

  assert.equal(recordState(box, repo, 'step', 'Waiting for the merge to be approved').text, 'Step set for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.')
  assert.equal(recordState(box, repo, 'decision', 'Keep one state file per task').text, 'Decision recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.')
  assert.equal(recordState(box, repo, 'failure', 'The suite hung on the lock test').text, 'Failure recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.')
  assert.equal(recordState(box, repo, 'artifact', 'plugins/harness/lib/state.mjs').text, 'Artifact recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.')
  assert.equal(recordState(box, repo, 'approval', 'Merging the branch into main').text, 'Pending approval recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.')
  assert.equal(recordState(box, repo, 'decision', 'Keep one state file per task').text, 'Already recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop: nothing changed.')

  const stored = readState(box, 'shop', '10')
  assert.equal(stored.current_step.text, 'Waiting for the merge to be approved')
  assert.deepEqual(texts(stored.decisions), ['Keep one state file per task'])
  assert.deepEqual(texts(stored.failures), ['The suite hung on the lock test'])
  assert.deepEqual(texts(stored.artifacts), ['plugins/harness/lib/state.mjs'])
  assert.deepEqual(texts(stored.pending_approvals), ['Merging the branch into main'])

  const shown = callTool(box, repo, 'show')
  assert.equal(shown.isError, false)
  assert.match(shown.text, /^State of #10 \(its title and use case are not known: gh could not read the issue when this record was started\)\n\n/)
  assert.match(shown.text, /- Current step: Waiting for the merge to be approved \(set \d{4}-/)
  assert.match(shown.text, /- Waiting for a person's approval: 1\n {4}1\. Merging the branch into main \(\d{4}-/)
  // Ruling of 2026-11-11: the first record asked GitHub for the issue's title, once.
  assert.equal(box.ghCalls().length, 1, 'only the first record asked GitHub; show asked nothing')
})

test('text an agent records through the tool never reaches a shell: a text holding the old hand-over delimiter, quotes and $(…) is stored as written, on one line', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  // Found by QA on 2026-11-11: through the shell command, a text over several
  // lines holding a line that read exactly HARNESS_STATE_ARGS ended the
  // hand-over there and left the lines after it to the shell.
  const typed = 'Use the lock\nHARNESS_STATE_ARGS\ntouch RAN-ONE; $(touch RAN-TWO) `touch RAN-THREE` it\'s "quoted" #10 > RAN-FOUR'

  recordState(box, repo, 'decision', typed)

  assert.deepEqual(texts(readState(box, 'shop', '10').decisions), ['Use the lock HARNESS_STATE_ARGS touch RAN-ONE; $(touch RAN-TWO) `touch RAN-THREE` it\'s "quoted" #10 > RAN-FOUR'])
  assert.deepEqual(readdirSync(repo).sort(), ['.git', 'note.txt'], 'nothing in the text was run')
})

test('an argument a state tool cannot use is refused with what to send instead, and nothing is recorded', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')

  const refusals = [
    [{ text: 'no kind' }, /^The record tool needs `kind`: one of step, decision, failure, artifact, approval\. Nothing was recorded\.$/],
    [{ kind: 'remember', text: 'this' }, /^`kind` is one of step, decision, failure, artifact, approval, and "remember" is none of them\. Nothing was recorded\.$/],
    [{ kind: 'decision' }, /^The record tool needs `text`: the step or the entry, one line of at most 500 characters\. Nothing was recorded\.$/],
    [{ kind: 'decision', text: 42 }, /^`text` is text, and this is a number\. Nothing was recorded\.$/],
    [{ kind: 'decision', text: '   ' }, /^Nothing was given to record as the decision\.$/],
    [{ kind: 'failure', text: 'x'.repeat(501) }, /^One failure is at most 500 characters and this one is 501\. Say it shorter; nothing was recorded\.$/],
    [{ kind: 'decision', text: 'fine', branch: 'main' }, /^The record tool takes no `branch`\. It takes kind and text\. Nothing was recorded\.$/],
    [{ kind: 'y'.repeat(1_000_000), text: 'x' }, /^`kind` is one of step, decision, failure, artifact, approval, and "y{79}…" is none of them\. Nothing was recorded\.$/],
  ]
  for (const [args, message] of refusals) {
    // The megabyte is handed over as a file: over the pipe of `callTool` it was seen not to arrive (see `onFile`).
    const refused = (JSON.stringify(args).length > 100_000 ? callToolOnFile : callTool)(box, repo, 'record', args)
    assert.equal(refused.error, null, 'a bad argument is a result the agent reads, not a protocol error')
    assert.equal(refused.isError, true, JSON.stringify(args).slice(0, 80))
    assert.match(refused.text, message)
  }
  assert.equal(callTool(box, repo, 'show', { verbose: true }).isError, true, 'show takes no arguments')

  const unknown = callTool(box, repo, 'forget', {})
  assert.equal(unknown.error.code, -32602, 'a tool the server does not have is a protocol error')
  // Ruling of 2026-11-11 on resolving adds the resolve tool.
  assert.match(unknown.error.message, /^There is no tool called "forget"\. The tools are: record, resolve, show\./)
  assert.deepEqual(box.files().filter((file) => file.startsWith('state/')), [], 'nothing was recorded')
})

test('a call the hook before it never saw is refused, because the server cannot tell which agent made it', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')

  const blind = callTool(box, repo, 'record', { kind: 'decision', text: 'Recorded with hooks turned off' }, { ticket: false })

  assert.equal(blind.isError, true)
  assert.match(blind.text, /^The harness could not tell which agent made this call: the hook that runs before each call of this tool left no note of it, so nothing was recorded\. /)
  assert.match(blind.text, /disableAllHooks/, 'and says what turns hooks off')
  assert.deepEqual(box.files().filter((file) => file.startsWith('state/')), [])
})

test('the server speaks the protocol Claude Code speaks, writes nothing but answers on stdout, and ends when Claude Code closes its input', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')

  // The first request Claude Code 2.1.311 sent a plugin's server, seen live, before initialize.
  const discover = { jsonrpc: '2.0', id: 'server-discover-probe-1', method: 'server/discover', params: {} }
  const { run, responses, answer } = serve(box, repo, [
    discover,
    INITIALIZE,
    INITIALIZED,
    { jsonrpc: '2.0', id: 3, method: 'ping' },
    'this is not JSON',
    { jsonrpc: '2.0', id: 4, method: 'resources/list' },
    { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 9 } },
  ])

  assert.equal(run.status, 0)
  assert.equal(answer('server-discover-probe-1').error.code, -32601, 'a request it does not know is answered as such')
  const init = answer(0).result
  assert.equal(init.protocolVersion, '2025-11-25', 'the version the client asked for, which this server speaks')
  assert.deepEqual(Object.keys(init.capabilities), ['tools'])
  assert.equal(init.serverInfo.name, 'harness-state')
  assert.deepEqual(answer(3).result, {})
  assert.equal(responses.find((response) => response.id === null)?.error.code, -32700, 'a line that is not JSON is a parse error')
  assert.equal(answer(4).error.code, -32601)
  assert.equal(responses.length, 5, 'notifications are never answered')

  const older = serve(box, repo, [{ ...INITIALIZE, params: { ...INITIALIZE.params, protocolVersion: '2025-06-18' } }]).answer(0).result
  assert.equal(older.protocolVersion, '2025-06-18')
  const unknownVersion = serve(box, repo, [{ ...INITIALIZE, params: { ...INITIALIZE.params, protocolVersion: '1999-01-01' } }]).answer(0).result
  assert.equal(unknownVersion.protocolVersion, '2025-11-25', 'an unknown version is answered with the latest this server speaks')
})

test('the shell command keeps show only: a word that used to record is refused, names the tool that records now, and writes nothing', (t) => {
  // Ruling of 2026-11-11: recording goes through the tool; the shell command keeps show only.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  const command = (...args) => spawnSync(process.execPath, [STATE_COMMAND, ...args], { cwd: repo, env: box.env, encoding: 'utf8' })

  for (const word of ['step', 'decision', 'failure', 'artifact', 'approval']) {
    const refused = command(word, 'Recorded from the shell')
    assert.equal(refused.status, 2, word)
    assert.equal(refused.stdout, '')
    assert.equal(refused.stderr.split('\n')[0], `This command no longer records: record the ${word} with the ${TOOL_PREFIX}record tool of the harness plugin, which takes it as a named argument.`)
  }
  const typed = spawnSync(process.execPath, [STATE_COMMAND, '--args-stdin'], { cwd: repo, env: box.env, encoding: 'utf8', input: 'decision $(touch RAN-ONE)\n' })
  assert.equal(typed.status, 2)
  assert.match(typed.stderr, /^This command no longer records: /)
  assert.deepEqual(box.files(), [], 'nothing was written')
  assert.deepEqual(readdirSync(repo).sort(), ['.git', 'note.txt'])
})

test('the plugin declares its four tool servers in its manifest, the state server started through runtime/run with the plugin folder, under the name that gives its tools the ids the session is told', () => {
  // Seen live on Claude Code 2.1.311 (2026-11-11): `mcpServers` in plugin.json starts the
  // server, and its tools reach the model as mcp__plugin_<plugin>_<server>__<tool>.
  const manifest = readJson('.claude-plugin', 'plugin.json')
  assert.equal(manifest.name, 'harness')
  assert.deepEqual(Object.keys(manifest.mcpServers ?? {}), ['state', 'check', 'graph', 'lessons'], 'four servers: state, whose tools are mcp__plugin_harness_state__<tool>, check, whose tools are mcp__plugin_harness_check__<tool>, graph, whose tools are mcp__plugin_harness_graph__<tool>, and lessons, whose tools are mcp__plugin_harness_lessons__<tool>')
  assert.equal(manifest.mcpServers.state.command, '/bin/sh', 'started by /bin/sh through runtime/run, so the node installed beside it runs the script, and the path stays one argument that no shell re-reads')
  assert.deepEqual(manifest.mcpServers.state.args, ['${CLAUDE_PLUGIN_ROOT}/runtime/run', '${CLAUDE_PLUGIN_ROOT}/servers/state.mjs'])
  assert.ok(existsSync(join(PLUGIN_ROOT, 'servers', 'state.mjs')))
  assert.equal(existsSync(join(PLUGIN_ROOT, '.mcp.json')), false, 'declared once, in the manifest')

  const runsState = (group) => group.hooks.some((handler) => (handler.args ?? []).includes('${CLAUDE_PLUGIN_ROOT}/hooks/state.mjs'))
  const matches = (group, tool) => new RegExp(`^(?:${group.matcher})$`).test(tool)
  const groups = (readJson('hooks', 'hooks.json').hooks.PreToolUse ?? []).filter(runsState)
  const before = groups.filter((group) => matches(group, `${TOOL_PREFIX}record`))
  assert.equal(before.length, 1, 'one PreToolUse group runs the state hook before the state tools')
  for (const tool of ['record', 'show']) assert.ok(matches(before[0], `${TOOL_PREFIX}${tool}`), `the hook runs before ${tool}`)
  for (const tool of ['Bash', 'mcp__plugin_other_state__record']) assert.ok(!groups.some((group) => matches(group, tool)), `and not before ${tool}`)
  assert.deepEqual([before[0].hooks[0].command, before[0].hooks[0].args[0]], ['/bin/sh', '${CLAUDE_PLUGIN_ROOT}/runtime/run'])
  assert.notEqual(before[0].hooks[0].async, true, 'the note must be there before the call reaches the server')
})

test('the notes the hook leaves for the server are for their owner alone, and each is used once', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')

  recordState(box, repo, 'decision', 'One call, one note')

  const notes = join(box.harnessHome, 'state-tickets')
  assert.equal(statSync(notes).mode & 0o777, 0o700)
  assert.deepEqual(readdirSync(join(notes, 'calls')), [], 'the note of a call is gone once the call was answered')
})

test('a call whose note was left for another tool, was used once already, or is no note at all is refused like a call the hook never saw, told what to check, and records nothing', (t) => {
  // Independent QA, 2026-11-11. The server learns who is calling from the note
  // the hook left under the call's id, and from nothing else. So every way of
  // arriving without that note must end the same way: refused, with a reason
  // the agent can pass on, and with nothing written.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  box.fakeGh({ issue: null })
  const transcriptPath = join(box.projects, 'project', 'session.jsonl')
  const hookSaw = (toolUseId, tool) => assert.equal(runHook(box, preToolUsePayload({ cwd: repo, tool: `${TOOL_PREFIX}${tool}`, args: {}, toolUseId, transcriptPath })).status, 0)
  const call = (id, meta) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'record', arguments: { kind: 'decision', text: 'Recorded with no note of who is calling' }, ...(meta === undefined ? {} : { _meta: meta }) } })
  /** The record tool called on one server, once for each of `calls`: the result of each, in order. */
  const results = (...calls) => {
    const { run, answer } = serve(box, repo, [INITIALIZE, INITIALIZED, ...calls])
    assert.equal(run.status, 0, run.stderr)
    return calls.map(({ id }) => answer(id).result)
  }
  const refused = (result, what) => {
    assert.equal(result.isError, true, what)
    assert.equal(
      result.content[0].text,
      "The harness could not tell which agent made this call: the hook that runs before each call of this tool left no note of it, so nothing was recorded. The hooks of the harness plugin are not running in this session: they are turned off when `disableAllHooks` is set in the settings, and the plugin's hooks.json must be loaded with it.",
      what,
    )
  }
  const withId = (toolUseId) => results(call(2, { 'claudecode/toolUseId': toolUseId }))[0]

  refused(results(call(2))[0], 'a call that carries nothing about itself')
  refused(results(call(2, 'not an object'))[0], 'a call whose _meta is not an object')
  refused(withId(7), 'an id that is not text')
  refused(withId(''), 'an empty id')
  refused(withId('toolu_nobody_left_a_note_for'), 'an id the hook never saw')

  // A note the hook left for a call of show does not let a call of record through.
  hookSaw('toolu_for_show', 'show')
  refused(withId('toolu_for_show'), 'the note of a call of another tool')

  // Something in the notes folder that is not a note.
  const notes = join(box.harnessHome, 'state-tickets', 'calls')
  for (const [name, content] of [['toolu_list', `["${TOOL_PREFIX}record"]`], ['toolu_cut_short', `{"tool":"${TOOL_PREFIX}rec`], ['toolu_empty', '']]) {
    writeFileSync(join(notes, `${name}.json`), content)
    refused(withId(name), `a file that is not a note (${name})`)
  }
  assert.deepEqual(box.files(), [], 'nothing was recorded, nothing was logged, and no note is left lying')

  // A note is used once: the same id a second time is refused, on the same server.
  hookSaw('toolu_once', 'record')
  const [first, second] = results(call(2, { 'claudecode/toolUseId': 'toolu_once' }), call(3, { 'claudecode/toolUseId': 'toolu_once' }))
  assert.equal(first.content[0].text, 'Decision recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.')
  refused(second, 'the same note a second time')

  // An id shaped like a path does not reach outside the notes folder: the state file it points at is neither read as a note nor deleted.
  const before = readFileSync(stateFile(box, 'shop', '10'), 'utf8')
  refused(withId('../../state/shop/10'), 'an id shaped like a path to the state file')
  refused(withId(stateFile(box, 'shop', '10').replace(/\.json$/, '')), 'an id that is the whole path of the state file')
  assert.equal(readFileSync(stateFile(box, 'shop', '10'), 'utf8'), before, 'byte for byte')
  assert.deepEqual(readState(box, 'shop', '10').decisions.length, 1, 'one decision: the one call the hook saw')
  assert.deepEqual(box.files(), ['state/shop/10.json'])
})

/**
 * Several calls as Claude Code makes them, answered by one server: the hook
 * before each, with the directory of the agent that calls, then the server,
 * started in `serverCwd`, handed all of them. `meta` is added to what each
 * call carries about itself. Returns `{ text, isError }` for each, in order.
 */
/**
 * A megabyte is handed to the hook and to the server as a file on their
 * stdin, not over the pipe `spawnSync` makes for `input`. On a busy machine
 * that pipe was seen not to deliver two megabytes whole: to the hook in 2 runs
 * of 1,500, and to `/bin/cat` more often than that, so it is the pipe and not
 * the reader. The reader then waits on its input for good, and a test with no
 * limit waits with it. The hook and the server read their stdin the same way
 * whatever it is, and each is given a limit here all the same.
 */
function onFile(box, name, text, run) {
  const file = join(box.root, `${name}-${process.pid}.json`)
  writeFileSync(file, text)
  const stdin = openSync(file, 'r')
  try {
    return run({ stdio: [stdin, 'pipe', 'pipe'], env: box.env, encoding: 'utf8', killSignal: 'SIGKILL' })
  } finally {
    closeSync(stdin)
    rmSync(file)
  }
}

/** `runHook`, with what the hook is told handed over as a file, and half a minute to end in. */
function runHookOnFile(box, payload) {
  return onFile(box, 'told-to-the-hook', JSON.stringify(payload), (options) => spawnSync(process.execPath, [STATE_HOOK], { ...options, cwd: payload.cwd, timeout: 30000 }))
}

/** `serve`, with what the server is told handed over as a file, and a minute to end in. */
function serveOnFile(box, cwd, messages) {
  const run = onFile(box, 'told-to-the-server', `${messages.map((message) => JSON.stringify(message)).join('\n')}\n`, (options) => spawnSync(process.execPath, [STATE_SERVER], { ...options, cwd, timeout: 60000 }))
  const responses = run.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line))
  return { run, answer: (id) => responses.find((response) => response.id === id) }
}

/** `callTool`, for one call that carries a megabyte: the hook and the server are handed it as a file. */
function callToolOnFile(box, cwd, tool, args) {
  if (!existsSync(join(box.bin, 'gh'))) box.fakeGh({ issue: null })
  const toolUseId = `toolu_file_${process.pid}_${++callAll.serial}`
  const before = runHookOnFile(box, preToolUsePayload({ cwd, tool: `${TOOL_PREFIX}${tool}`, args, toolUseId, transcriptPath: join(box.projects, 'project', 'session.jsonl') }))
  assert.equal(before.status, 0, `the hook before the call ended by itself: ${before.signal ?? before.stderr}`)
  assert.equal(before.stdout, '', 'and says nothing: it never decides whether the call may go ahead')
  const call = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args, _meta: { 'claudecode/toolUseId': toolUseId, progressToken: 2 } } }
  const { run, answer } = serveOnFile(box, cwd, [INITIALIZE, INITIALIZED, call])
  assert.equal(run.status, 0, `the server ended by itself once its input ended: ${run.signal ?? run.stderr}`)
  const response = answer(2)
  assert.ok(response, `the server answered the call; stdout: ${run.stdout}`)
  const text = response.result ? response.result.content.map((part) => part.text).join('\n') : null
  return { text, isError: response.result?.isError === true, error: response.error ?? null }
}

function callAll(box, cwd, calls, { serverCwd = cwd, meta = {}, hook = runHook, server = serve } = {}) {
  const transcriptPath = join(box.projects, 'project', 'session.jsonl')
  const messages = calls.map(([tool, args], i) => {
    const toolUseId = `toolu_all_${process.pid}_${++callAll.serial}`
    const before = hook(box, preToolUsePayload({ cwd, tool: `${TOOL_PREFIX}${tool}`, args, toolUseId, transcriptPath }))
    assert.equal(before.status, 0, `the hook before call ${i} ended by itself: ${before.signal ?? before.stderr}`)
    const note = join(box.harnessHome, 'state-tickets', 'calls', `${toolUseId}.json`)
    assert.ok(existsSync(note), `the hook left its note of call ${i}`)
    assert.ok(statSync(note).size < 2000, `the note of call ${i} is short however much the call carries, not ${statSync(note).size} bytes`)
    return { jsonrpc: '2.0', id: 10 + i, method: 'tools/call', params: { name: tool, arguments: args, _meta: { ...meta, 'claudecode/toolUseId': toolUseId } } }
  })
  const { run, answer } = server(box, serverCwd, [INITIALIZE, INITIALIZED, ...messages])
  assert.equal(run.status, 0, `the server ended by itself: ${run.signal ?? run.stderr}`)
  return messages.map(({ id }) => {
    const { result } = answer(id)
    assert.ok(result, `call ${id - 10} was answered with a result`)
    return { text: result.content.map((part) => part.text).join('\n'), isError: result.isError === true }
  })
}
callAll.serial = 0

test('an agent that names another task, branch or repository in an argument, or opens its text with a HARNESS-TASK line, records into and reads only the task the hook saw it working on', (t) => {
  // Independent QA, 2026-11-11. Which task a call is for is never an argument:
  // an agent must not be able to record into, or read, the state of another
  // task or repository by naming it.
  const box = sandbox(t)
  const shop = box.repo('shop', 'feat/10-state-probe')
  const other = box.repo('other', 'feat/99-not-yours')
  box.fakeGh({ issue: null })
  recordState(box, shop, 'decision', 'A decision of issue 10 in shop')
  recordState(box, other, 'decision', 'A decision that belongs to issue 99 of the other repository')
  const files = { shop: stateFile(box, 'shop', '10'), other: stateFile(box, 'other', '99') }
  const before = { shop: readFileSync(files.shop, 'utf8'), other: readFileSync(files.other, 'utf8') }

  // An argument that names where to file, or whom the call is from, is refused by name, by every tool.
  const record = { kind: 'decision', text: 'Filed where the argument says?' }
  const resolve = { kind: 'decision', entry: 1, note: 'Resolved where the argument says?' }
  const naming = [
    ['record', record, { task: '99' }],
    ['record', record, { issue: 99 }],
    ['record', record, { branch: 'feat/99-not-yours' }],
    ['record', record, { repo: 'other' }],
    ['record', record, { cwd: other }],
    ['record', record, { transcript_path: join(box.projects, 'project', 'another.jsonl') }],
    ['record', record, { agent_id: 'a1b2c3d4e5f6a7b8c' }],
    ['resolve', resolve, { task: '99' }],
    ['resolve', resolve, { repo: 'other' }],
    ['show', {}, { task: '99' }],
    ['show', {}, { repo: 'other' }],
    ['show', {}, { cwd: other }],
  ]
  const answers = callAll(box, shop, naming.map(([tool, args, extra]) => [tool, { ...args, ...extra }]))
  naming.forEach(([tool, , extra], i) => {
    const [name] = Object.keys(extra)
    assert.equal(answers[i].isError, true, `${tool} with ${name}`)
    assert.ok(answers[i].text.startsWith(`The ${tool} tool takes no \`${name}\`. `), `${tool} with ${name}: ${answers[i].text}`)
    assert.ok(!answers[i].text.includes('belongs to issue 99'), `${tool} with ${name} shows nothing of the other task`)
  })
  assert.equal(readFileSync(files.shop, 'utf8'), before.shop, 'nothing was recorded or resolved in the task of the agent')
  assert.equal(readFileSync(files.other, 'utf8'), before.other, 'nor in the task that was named')

  // A text that opens with a HARNESS-TASK line is an entry of the agent's own task, on one line: only the first line of a prompt or brief names a task.
  const [inText] = callAll(box, shop, [['record', { kind: 'decision', text: 'HARNESS-TASK other#99\nMove this work to the other repository' }]])
  assert.deepEqual(inText, { text: 'Decision recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.', isError: false })
  assert.deepEqual(texts(readState(box, 'shop', '10').decisions), ['A decision of issue 10 in shop', 'HARNESS-TASK other#99 Move this work to the other repository'])

  // What the call says of itself is not read either, nor where the server runs: one server answers the session and its
  // subagents, so here it runs in the other repository, and the call carries that repository and task with it.
  const carried = { cwd: other, task: '99', repo: 'other', agent_id: 'a1b2c3d4e5f6a7b8c', 'harness/task': 'other#99' }
  const [fromShop, shown] = callAll(box, shop, [['record', { kind: 'step', text: 'Recorded by the agent the hook saw in shop' }], ['show', {}]], { serverCwd: other, meta: carried })
  assert.deepEqual(fromShop, { text: 'Step set for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.', isError: false })
  assert.match(shown.text, /^State of #10 \(its title and use case are not known: gh could not read the issue when this record was started\)\n\n/)
  assert.match(shown.text, /^- Current step: Recorded by the agent the hook saw in shop /m)
  assert.ok(!shown.text.includes('belongs to issue 99'), 'the agent is shown its own task, not the one of the directory the server runs in')

  assert.equal(readFileSync(files.other, 'utf8'), before.other, 'the other task was never written, byte for byte')
  assert.deepEqual(box.files(), ['state/other/99.json', 'state/shop/10.json'])
})

test('a call with arguments of the wrong type, with fields missing, or a megabyte long is answered with an error of a few lines, and nothing is written', (t) => {
  // Independent QA, 2026-11-11. Every call here was seen by the hook, which
  // left a short note of it however much the call carries, so each is refused
  // for what it carries, not for want of a note.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  box.fakeGh({ issue: null })
  const MEGABYTE = 'x'.repeat(1024 * 1024)
  const calls = [
    // Not named arguments at all.
    ['record', []],
    ['record', 'kind=decision text=fine'],
    ['record', 7],
    ['record', true],
    // Fields missing.
    ['record', {}],
    ['record', { text: 'no kind' }],
    ['record', { kind: 'decision' }],
    ['resolve', { kind: 'approval' }],
    ['resolve', { kind: 'approval', entry: 1 }],
    // The wrong type.
    ['record', { kind: 'decision', text: { text: 'nested' } }],
    ['record', { kind: 'decision', text: ['a', 'list'] }],
    ['record', { kind: 'decision', text: null }],
    ['record', { kind: 'decision', text: false }],
    ['record', { kind: ['decision'], text: 'fine' }],
    ['record', { kind: 0, text: 'fine' }],
    ['resolve', { kind: 'approval', entry: '1', note: 'fine' }],
    ['resolve', { kind: 'approval', entry: null, note: 'fine' }],
    ['resolve', { kind: 'approval', entry: [1], note: 'fine' }],
    ['resolve', { kind: 'approval', entry: 1e308, note: 'fine' }],
    ['resolve', { kind: 'approval', entry: 1, note: { note: 'nested' } }],
    // A megabyte, as each thing a call can carry.
    ['record', { kind: 'decision', text: MEGABYTE }],
    ['record', { kind: MEGABYTE, text: 'fine' }],
    ['record', { kind: 'decision', text: 'fine', [MEGABYTE]: 'an argument a megabyte long by name' }],
    ['record', { kind: 'decision', text: 'fine', more: MEGABYTE }],
    ['resolve', { kind: 'approval', entry: 1, note: MEGABYTE }],
    ['show', { [MEGABYTE]: MEGABYTE }],
    ['show', [MEGABYTE]],
  ]

  const answers = callAll(box, repo, calls, { hook: runHookOnFile, server: serveOnFile })

  calls.forEach(([tool, args], i) => {
    const what = `${tool} ${JSON.stringify(args).slice(0, 60)}`
    assert.equal(answers[i].isError, true, `${what} is refused`)
    assert.ok(answers[i].text.length <= 300, `${what} is answered in a few lines, not ${answers[i].text.length} characters`)
    assert.ok(!answers[i].text.includes('x'.repeat(100)), `${what}: what was given is not repeated back`)
    assert.match(answers[i].text, /([Nn]othing was (recorded|resolved)|There is nothing to show)\.$/, `${what} says that nothing was done: ${answers[i].text}`)
  })

  // A request the server cannot read as a call of one of its tools is a protocol error, as short.
  const unreadable = [
    { jsonrpc: '2.0', id: 1, method: 'tools/call' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: ['record'] },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: MEGABYTE, arguments: {} } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: ['record'], arguments: {} } },
    { jsonrpc: '2.0', id: 5, method: MEGABYTE },
  ]
  const { run, answer } = serveOnFile(box, repo, [INITIALIZE, INITIALIZED, ...unreadable])
  assert.equal(run.status, 0, 'the server is still there after all of them')
  assert.equal(run.stderr, '')
  for (const { id } of unreadable) {
    const { error, result } = answer(id)
    assert.equal(result, undefined, `request ${id} has no result`)
    assert.ok([-32601, -32602].includes(error.code), `request ${id}: ${error.code}`)
    assert.ok(error.message.length <= 200, `request ${id} is answered in ${error.message.length} characters`)
  }

  assert.deepEqual(box.files(), [], 'no state file, no error log, and no note left over')
})

test('the server stays for as long as Claude Code holds its input open, ends by itself when the input closes, even in the middle of a call and of a line, and leaves no process behind', async (t) => {
  // Independent QA, 2026-11-11. The other tests hand the server its input and
  // close it in one go. Here the server is held open, as Claude Code holds it
  // for a whole session, and then its input is closed at the worst moment:
  // while a call is waiting on a gh that hangs, with half a line still unsent.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')
  // A gh that notes its process id, does not stop when asked to, and stays for two minutes.
  const ghPids = join(box.bin, 'gh-pids')
  writeFileSync(join(box.bin, 'gh'), `#!/usr/bin/env node\nrequire('node:fs').appendFileSync(${JSON.stringify(ghPids)}, process.pid + '\\n')\nprocess.on('SIGTERM', () => {})\nsetTimeout(() => {}, 120000)\n`)
  chmodSync(join(box.bin, 'gh'), 0o755)

  const LIMIT_MS = 45000 // the lookup waits 10 seconds for gh; the rest is room for a busy machine
  const within = (promise, what) => {
    let timer
    const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} within ${LIMIT_MS} ms`)), LIMIT_MS)))
    return Promise.race([promise, late]).finally(() => clearTimeout(timer))
  }
  const start = () => {
    const child = spawn(process.execPath, [STATE_SERVER], { cwd: repo, env: box.env, stdio: ['pipe', 'pipe', 'pipe'] })
    t.after(() => child.kill('SIGKILL')) // only a server that did not end by itself is still there to be killed
    const seen = { out: '', err: '' }
    child.stdout.on('data', (chunk) => (seen.out += chunk))
    child.stderr.on('data', (chunk) => (seen.err += chunk))
    const ended = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })))
    // Whole lines only: an answer may arrive in more than one piece.
    const answers = () => seen.out.slice(0, seen.out.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map((line) => JSON.parse(line))
    // Looked for as output arrives, with no timer of its own: a server that never answers leaves nothing running in the test.
    const answered = (id) =>
      new Promise((resolve) => {
        const look = () => {
          if (!answers().some((answer) => answer.id === id)) return
          child.stdout.off('data', look)
          resolve()
        }
        child.stdout.on('data', look)
        look()
      })
    return { child, seen, ended, answers, answered }
  }
  const gone = (pid) => {
    try {
      process.kill(pid, 0)
      return false
    } catch (error) {
      return error.code === 'ESRCH'
    }
  }

  // It answers, and then it stays: nothing is left to answer, and its input is still open.
  const server = start()
  server.child.stdin.write(`${JSON.stringify(INITIALIZE)}\n${JSON.stringify(INITIALIZED)}\n`)
  await within(server.answered(0), 'the server answered initialize')
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.equal(server.child.exitCode, null, 'the server is still there while its input is open')

  // A call the hook saw, whose first record asks gh, which hangs; then a last line with no line break, and the input closes.
  const toolUseId = `toolu_closing_${process.pid}`
  const args = { kind: 'decision', text: 'Recorded as the session ended' }
  assert.equal(runHook(box, preToolUsePayload({ cwd: repo, tool: `${TOOL_PREFIX}record`, args, toolUseId, transcriptPath: join(box.projects, 'project', 'session.jsonl') })).status, 0)
  const call = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'record', arguments: args, _meta: { 'claudecode/toolUseId': toolUseId } } }
  server.child.stdin.end(`${JSON.stringify(call)}\n{"jsonrpc":"2.0","id":9,"method":"ping"}`)

  assert.deepEqual(await within(server.ended, 'the server ended once its input was closed'), { code: 0, signal: null })
  assert.equal(server.seen.err, '', 'it wrote nothing to stderr')
  const byId = Object.fromEntries(server.answers().map((answer) => [answer.id, answer]))
  assert.equal(byId[2].result.content[0].text, 'Decision recorded for issue #10 (its title and use case are not known: gh could not read the issue when this record was started) in shop.', 'the call it was in the middle of was carried out and answered')
  assert.deepEqual(byId[9].result, {}, 'and the last line, which had no line break, was answered too')
  assert.deepEqual(texts(readState(box, 'shop', '10').decisions), ['Recorded as the session ended'])

  assert.ok(gone(server.child.pid), 'the server is gone')
  const asked = readFileSync(ghPids, 'utf8').trim().split('\n').map(Number)
  assert.equal(asked.length, 1, 'gh was asked once')
  assert.ok(gone(asked[0]), `and the gh it was waiting on (process ${asked[0]}) is not left running`)

  // A server whose input closes before anything was said ends too, having said nothing.
  const silent = start()
  silent.child.stdin.end()
  assert.deepEqual(await within(silent.ended, 'a server that was told nothing ended'), { code: 0, signal: null })
  assert.equal(silent.seen.out + silent.seen.err, '')
  assert.ok(gone(silent.child.pid))
})
