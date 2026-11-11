/**
 * #8 · [Task] Mechanical rules are refused at the tool call and at the end of a turn.
 *
 * The rules that hold a turn open, run against the real hook script and real
 * git repositories. Each test ends a turn the way Claude Code does, by handing
 * the hook a `Stop` or `SubagentStop` payload, and reads whether the agent is
 * sent back to work or the turn ends.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PLUGIN_ROOT, sandbox, stopPayload, subagentStopPayload } from './helpers/sandbox.mjs'

const STOP_HOOK = join(PLUGIN_ROOT, 'hooks', 'rules-stop.mjs')
const SESSION = '11111111-2222-4333-8444-555555555555'
const AUTHOR = ['-c', 'user.name=Test Author', '-c', 'user.email=author@example.invalid']

/**
 * End a turn in `cwd`. `message` is the agent's last message. `again` marks
 * the stop that follows a send-back, as Claude Code marks it. `subagent` ends
 * a subagent's turn instead of the session's, with that agent type.
 */
function endTurn(box, cwd, { message = 'All done.', again = false, subagent = null, env = {} } = {}) {
  const transcriptPath = join(box.projects, 'project', `${SESSION}.jsonl`)
  const payload =
    subagent === null
      ? stopPayload({ sessionId: SESSION, transcriptPath, cwd, lastMessage: message })
      : subagentStopPayload({ sessionId: SESSION, transcriptPath, agentTranscriptPath: join(box.projects, 'project', SESSION, 'subagents', 'agent-a1b2c3d4e5f60718.jsonl'), cwd, agentId: 'a1b2c3d4e5f60718', agentType: subagent, lastMessage: message })
  payload.stop_hook_active = again

  const hook = spawnSync(process.execPath, [STOP_HOOK], { input: JSON.stringify(payload), env: { ...box.env, ...env }, encoding: 'utf8', cwd })
  assert.equal(hook.status, 0, `the hook exits 0 whatever it decides; stderr: ${hook.stderr}`)
  const answer = hook.stdout ? JSON.parse(hook.stdout) : null
  return { silent: hook.stdout === '', sentBack: answer?.decision === 'block', reason: answer?.reason ?? null, toldPerson: answer?.systemMessage ?? null }
}

const write = (path, text = 'content\n') => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const commitAll = (box, repo, ...files) => {
  box.git(repo, 'add', ...files)
  box.git(repo, ...AUTHOR, 'commit', '-q', '-m', 'feat: the work')
}

test('a turn that ends with a modified file is sent back once with the file listed; after the commit the turn ends', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/8-rules')
  write(join(repo, 'note.txt'), 'changed\n')
  write(join(repo, 'new.txt'))

  const first = endTurn(box, repo)
  assert.equal(first.sentBack, true, 'the turn does not end')
  assert.match(first.reason, /`uncommitted-files`/, 'the reason names the rule')
  assert.ok(first.reason.includes('"A turn does not end with uncommitted files in the repository."'), `the reason quotes the rule: ${first.reason}`)
  assert.match(first.reason, /^ M note\.txt$/m, 'the modified file is listed as git lists it')
  assert.match(first.reason, /^\?\? new\.txt$/m, 'so is the new file')
  assert.ok(first.reason.includes(repo), 'the reason says which repository')
  assert.match(first.reason, /2 uncommitted files/)

  const second = endTurn(box, repo, { again: true })
  assert.equal(second.silent, true, 'the agent is sent back once: the next stop of the same turn ends it, with the files as they are')

  commitAll(box, repo, 'note.txt', 'new.txt')
  const after = endTurn(box, repo)
  assert.equal(after.silent, true, 'with everything committed the turn ends and nothing is said')
})
