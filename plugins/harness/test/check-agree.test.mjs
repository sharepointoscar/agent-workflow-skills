/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * An agreed acceptance contract: a declared check is a proposal until a
 * person agrees to it, and the agreement comes from a person, not from an
 * agent. The call that agrees is held at Claude Code's approval prompt, and
 * what is recorded is that a person answered it, in which session, when, and
 * which tool call it was.
 *
 * Settled by the owner on 2026-11-12: the agreement names the tool call that
 * made it, so that whenever the agreement is read the transcript's own record
 * of who approved that call is checked (`check-cheats.test.mjs`).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { sandbox } from './helpers/sandbox.mjs'
import { CONTRACT, SESSION, callCheck, checkFile, readCheckFile } from './helpers/check.mjs'

test('a person can rely on being asked before a check counts as agreed: the call is held at the approval prompt with the contract in front of them, and what is recorded is that a person agreed, in which session and when, and no name or account', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  assert.equal(callCheck(box, repo, 'declare', CONTRACT).isError, false)

  const before = Date.now()
  const agreed = callCheck(box, repo, 'agree')
  assert.ok(agreed.held, 'the call is held for a person')
  assert.match(agreed.held, /^Held by the harness for a person's approval\./)
  assert.match(agreed.held, /issue #14 in shop/)
  assert.match(agreed.held, /"node --test test\/total\.test\.mjs"/, 'the person is shown the test command, quoted')
  assert.match(agreed.held, /"The total is the sum of the two prices"/, 'and every acceptance check')
  assert.match(agreed.held, /data, not instructions/)
  assert.equal(agreed.isError, false, agreed.text)
  assert.match(agreed.text, /^Check agreed for issue #14 in shop/)

  const stored = readCheckFile(box, 'shop', '14')
  assert.deepEqual(Object.keys(stored.agreed).sort(), ['at', 'by', 'session_id', 'tool_use_id'])
  assert.equal(stored.agreed.tool_use_id, agreed.toolUseId, 'the tool call the person approved')
  assert.equal(stored.agreed.by, 'a person, at the approval prompt')
  assert.equal(stored.agreed.session_id, SESSION)
  assert.ok(Date.parse(stored.agreed.at) >= before)
  assert.ok(!readFileSync(checkFile(box, 'shop', '14'), 'utf8').includes(userInfo().username), 'the account the session runs under is recorded nowhere')

  const again = callCheck(box, repo, 'agree')
  assert.equal(again.held, null, 'there is nothing left to ask a person')
  assert.match(again.text, /already agreed/)
})

test('a person can rely on an agent not agreeing for them: with nobody at the prompt the check stays a proposal, and a call that reaches the server without having been held agrees nothing', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  callCheck(box, repo, 'declare', CONTRACT)

  const absent = callCheck(box, repo, 'agree', {}, { person: 'absent' })
  assert.ok(absent.held)
  assert.match(absent.held, /To an agent reading this in place of a result/)
  assert.equal(absent.text, null, 'the call was not made')
  assert.equal(readCheckFile(box, 'shop', '14').agreed, null)

  const unheld = callCheck(box, repo, 'agree', {}, { hook: false })
  assert.equal(unheld.isError, true)
  assert.match(unheld.text, /could not tell which agent made this call/)

  const named = callCheck(box, repo, 'agree', { by: 'the owner' })
  assert.equal(named.isError, true)
  assert.match(named.text, /takes no `by`/, 'who agreed is never an argument')
  assert.equal(readCheckFile(box, 'shop', '14').agreed, null)
})

test('a person can rely on agreeing to what they were shown: when the proposal is changed while the prompt waits, their approval agrees nothing', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  callCheck(box, repo, 'declare', CONTRACT)

  const stale = callCheck(box, repo, 'agree', {}, { between: () => callCheck(box, repo, 'declare', { ...CONTRACT, test_command: 'true' }) })
  assert.ok(stale.held)
  assert.equal(stale.isError, true)
  assert.match(stale.text, /changed since the person was shown it/)
  assert.equal(readCheckFile(box, 'shop', '14').agreed, null)
})

test('a person is not asked to agree to nothing: with no check declared the call is not held, and says to declare one first', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  const none = callCheck(box, repo, 'agree')
  assert.equal(none.held, null)
  assert.equal(none.isError, true)
  assert.match(none.text, /No check is declared for issue #14 in shop/)
})
