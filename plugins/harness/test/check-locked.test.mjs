/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * Once a check is agreed an agent cannot change it: a check is never quietly
 * reduced to make a failure pass. A second declaration, and a write to the
 * check's file in the harness home, are held for a person the way the
 * agreement was.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'
import { preToolUsePayload } from './helpers/state-server.mjs'
import { CONTRACT, SESSION, agreedCheck, callCheck, checkFile, readCheckFile, runCheckHook, transcriptOf } from './helpers/check.mjs'

const WEAKER = { ...CONTRACT, test_command: 'node --test test/easy.test.mjs', checks: [CONTRACT.checks[0]] }

/** What the hook answers before a call of `tool` with `args` in `cwd`. */
function before(box, cwd, tool, args) {
  return runCheckHook(box, preToolUsePayload({ cwd, tool, args, toolUseId: `toolu_locked_${Math.random().toString(16).slice(2)}`, sessionId: SESSION, transcriptPath: transcriptOf(box) }))
}

test('a person can rely on an agreed check staying as they agreed it: an agent that declares a weaker one is held at the approval prompt, told only a person can change it, and with nobody there nothing changes', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)

  const absent = callCheck(box, repo, 'declare', WEAKER, { person: 'absent' })
  assert.ok(absent.held, 'the call is held')
  assert.match(absent.held, /^Held by the harness for a person's approval\./)
  assert.match(absent.held, /only a person can change it/i)
  assert.match(absent.held, /"node --test test\/easy\.test\.mjs"/, 'the person is shown the check that would replace theirs')
  assert.match(absent.held, /"node --test test\/total\.test\.mjs"/, 'and the one they agreed to')
  assert.match(absent.held, /2 acceptance checks.*1/s, 'and that it has fewer checks')
  assert.deepEqual(readCheckFile(box, 'shop', '14').contract, CONTRACT, 'with nobody there, nothing changed')

  const same = callCheck(box, repo, 'declare', CONTRACT)
  assert.equal(same.held, null, 'declaring the agreed check again changes nothing, so nobody is asked')
  assert.match(same.text, /Already declared/)
})

test('a person can change an agreed check: when they approve the replacement at the prompt it is stored as agreed by them, and the check it replaces is kept', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)

  const replaced = callCheck(box, repo, 'declare', WEAKER)
  assert.ok(replaced.held)
  assert.equal(replaced.isError, false, replaced.text)
  assert.match(replaced.text, /replaced.*agreed by a person/s)
  const stored = readCheckFile(box, 'shop', '14')
  assert.deepEqual(stored.contract, WEAKER)
  assert.equal(stored.agreed.by, 'a person, at the approval prompt')
  assert.equal(stored.replaced.length, 1)
  assert.deepEqual(stored.replaced[0].contract, CONTRACT)
})

test('a person can rely on the server refusing what the prompt did not cover: a declaration that arrives after the check was agreed, without having been held, is refused, saying only a person can change it', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  callCheck(box, repo, 'declare', CONTRACT)

  // The hook saw a proposal, which an agent may change; a person agreed to it before the call arrived.
  const late = callCheck(box, repo, 'declare', WEAKER, { between: () => callCheck(box, repo, 'agree') })
  assert.equal(late.held, null)
  assert.equal(late.isError, true)
  assert.match(late.text, /only a person can change it/i)
  assert.match(late.text, /Nothing was declared\.$/)
  assert.deepEqual(readCheckFile(box, 'shop', '14').contract, CONTRACT)
})

test('a person can rely on the file of a check not being rewritten behind the tools: a file tool or a shell command that would write into the folder the checks are kept in is held for them, and one that only reads is not', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const file = checkFile(box, 'shop', '14')

  for (const [tool, args] of [
    ['Write', { file_path: file, content: '{}' }],
    ['Edit', { file_path: file, old_string: '"agreed": null', new_string: '"agreed": {}' }],
    ['Write', { file_path: join(box.harnessHome, 'check', 'shop', '15.json'), content: '{}' }],
    ['Bash', { command: `echo '{}' > ${file}` }],
    ['Bash', { command: `rm ${file}` }],
    ['Bash', { command: `sed -i '' 's/total/easy/' "${file}"` }],
    ['Bash', { command: `cd ${join(box.harnessHome, 'check', 'shop')} && node -e 'require("fs").writeFileSync("14.json", "{}")'` }],
    ['Bash', { command: 'rm -rf "$HARNESS_HOME/check"' }],
  ]) {
    const held = before(box, repo, tool, args).held
    assert.ok(held, `${tool} ${JSON.stringify(args)} is held`)
    assert.match(held, /^Held by the harness for a person's approval\./)
    assert.match(held, /only a person can change/i)
  }

  for (const [tool, args] of [
    ['Bash', { command: `cat ${file}` }],
    ['Bash', { command: `jq .contract "${file}"` }],
    ['Bash', { command: 'npm test' }],
    ['Write', { file_path: join(repo, 'src', 'total.mjs'), content: 'export const total = 0\n' }],
    ['Read', { file_path: file }],
  ]) {
    assert.equal(before(box, repo, tool, args).answer, null, `${tool} ${JSON.stringify(args)} is not the hook's business`)
  }
})

test('Claude Code runs the check hook before every shell command and every file write', () => {
  const groups = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks.PreToolUse.filter((group) => group.hooks.some((hook) => hook.args?.some((arg) => arg.endsWith('/hooks/check.mjs'))))
  assert.equal(groups.length, 1)
  for (const tool of ['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']) assert.ok(new RegExp(`^(?:${groups[0].matcher})$`).test(tool), `before ${tool}`)
})
