#!/usr/bin/env node
/**
 * The rounds hook: a task goes to a person after a fixed number of build and
 * QA rounds (`lib/rounds.mjs`).
 *
 * Before a file tool writes into the work of a task, it brings the task's
 * rounds up to date. When the change belongs to a round past the limit that
 * no person released, the call is held at Claude Code's approval prompt, in
 * any permission mode, and the person is shown every round with what QA
 * found. Approving that one call releases the round.
 *
 * A change made another way, by a shell command, is not held before it runs:
 * what a command changes is only known after it. It is found when the turn
 * ends (`Stop`, `SubagentStop`): the turn is sent back once with the same
 * list, and the stop after that tells the person.
 *
 * A file tool or a shell command that would write where the rounds are kept
 * is refused: no agent sets the count. The limit is raised only in the
 * root-owned settings file, `ROOT_SETTINGS_FILE`, a fixed path that no
 * environment variable, argument or settings key moves.
 *
 * If the hook breaks, the call proceeds and the turn ends; the reason is one
 * line in `<harness home>/logs/errors.log`.
 */

import { roundsHook } from '../lib/rounds-hook.mjs'
import { ROOT_SETTINGS_FILE } from '../lib/gates/root-settings.mjs'

roundsHook(ROOT_SETTINGS_FILE)
