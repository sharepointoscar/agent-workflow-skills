/**
 * The sessions the tests replay, and the one assertion every hook run shares.
 */

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { stopPayload, subagentStopPayload } from './sandbox.mjs'
import { Transcript, transcriptPaths } from './transcript.mjs'

export const SESSION = '11111111-2222-4333-8444-555555555555'
export const AGENT = 'a1b2c3d4e5f60718'

/**
 * A short session on `branch`: one Bash call, then one subagent that makes one
 * Bash call. The hooks are fired in the order and state seen live: the
 * subagent stops before its last message reaches its transcript, and the
 * session stops before its own last message reaches the main transcript.
 */
export function shortSession(box, repo, branch, { sessionId = SESSION, agentId = AGENT, agentType = 'general-purpose' } = {}) {
  const paths = transcriptPaths(join(box.projects, 'project'), sessionId)
  const main = new Transcript({ sessionId, cwd: repo, branch })
  const sub = new Transcript({ sessionId, cwd: repo, branch, agentId, agentType })

  main.prompt('run the probe').bash('echo probe', { result: 'probe' })
  main.write(paths.main)
  sub.prompt('do the work').bash('echo sub-probe', { result: 'sub-probe' })
  sub.write(paths.subagent(agentId))

  const subagentStop = (lastMessage = 'done') =>
    box.hook(subagentStopPayload({ sessionId, transcriptPath: paths.main, agentTranscriptPath: paths.subagent(agentId), cwd: repo, agentId, agentType, lastMessage }))
  const stop = (lastMessage = 'finished', env = {}) => box.hook(stopPayload({ sessionId, transcriptPath: paths.main, cwd: repo, lastMessage }), env)

  /** The subagent's last message reaches its transcript, and its report reaches the parent. */
  const finish = (report = 'done') => {
    sub.say(report).flush(paths.subagent(agentId))
    main.agent({ agentId, agentType, report }).flush(paths.main)
  }

  return { paths, main, sub, subagentStop, stop, finish }
}

/** The hook let the turn end: it exited 0 and printed nothing. */
export function ended(run) {
  assert.equal(run.status, 0, `the hook must exit 0 so the turn can end; stderr: ${run.stderr}`)
  assert.equal(run.stdout, '', "the hook must print nothing: Claude Code reads a Stop hook's stdout as a decision")
}
