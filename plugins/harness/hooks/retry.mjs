#!/usr/bin/env node
/**
 * The retry hook. Runs around every Bash call, in the session and in every
 * subagent, and stops an agent that keeps failing the same way.
 *
 * - `PreToolUse`: a command that has already failed with the same error as
 *   often as the limit allows (three times, unless the settings say
 *   otherwise), or that has failed as many times in a row as the backstop
 *   allows whatever the errors were (ten), is refused before it runs. The
 *   agent is handed the count, the command and its last error in place of a
 *   result, and told to change approach or escalate to a person.
 *   Any other command is remembered as it was typed, so that its outcome can
 *   be matched to it.
 * - `PostToolUseFailure`: the command failed, and that is counted. A command
 *   that was interrupted did not fail, and is not.
 * - `PostToolUse`: the command ran and did not fail, so its count starts
 *   again. A command that ran out of time has failed, with "timed out" as
 *   its error, and is counted. A command the agent started in the background
 *   has not ended, so it has neither failed nor succeeded, and its count stays
 *   where it was.
 * - `UserPromptSubmit`: a prompt arrived in the session's own conversation.
 *   It may be the person replying, which is what lets a stopped command be
 *   tried again, so it is noted. Whether a person sent it is asked of the
 *   transcript when a stopped command is next asked for, since nothing the
 *   hook is handed here says. Nothing is ever printed for a prompt: it would
 *   be added to what the agent reads.
 *
 * A command that has not reached the limit gets no answer at all, so Claude
 * Code treats it exactly as it would without the harness.
 *
 * It is a guard: if it breaks, the command proceeds and the reason is one line
 * in `<harness home>/logs/errors.log`. When that home cannot be written in,
 * the log is lost too, so the person is told once per session, in a message
 * for them that the agent does not read.
 *
 * The limit and the backstop are raised or switched off only in the
 * root-owned settings file, `ROOT_SETTINGS_FILE`: one fixed place, which no
 * environment variable, argument or settings key moves.
 */

import { retryHook } from '../lib/retry-hook.mjs'
import { ROOT_SETTINGS_FILE } from '../lib/gates/root-settings.mjs'

retryHook(ROOT_SETTINGS_FILE)
