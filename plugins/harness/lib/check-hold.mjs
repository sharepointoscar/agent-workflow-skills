/**
 * What the check hook holds for a person, and the words they are shown.
 *
 * Agreement to a check has to come from a person, so the call that agrees is
 * held at Claude Code's approval prompt, in any permission mode. In a run
 * with nobody there to answer, Claude Code does not make the call, and the
 * agent reads the same words in place of a result.
 */

import { DECLARED_IS_DATA, contractLines } from './check.mjs'

const HELD = "Held by the harness for a person's approval."
const TO_AN_AGENT = 'To an agent reading this in place of a result: the call was not made, and that is not a failure to work around. Only a person can do this. Do not reach the same result another way. Say that it is waiting for a person.'

/** What a person reads at the prompt of a call that agrees to the check of `label` in `repo`. */
export function heldAgree(record, label, repo) {
  return [
    HELD,
    `An agent asks you to agree to the check of ${label} in ${repo}: what "done" will mean for this task. Once you agree, an agent cannot change it, and "done" is refused until the transcripts show it.`,
    [DECLARED_IS_DATA, ...contractLines(record.contract)].join('\n'),
    'Approve and the check is recorded as agreed by a person, with this session and the time. Decline, or leave it unanswered in a run with nobody there, and it stays a proposal.',
    TO_AN_AGENT,
  ].join('\n\n')
}
