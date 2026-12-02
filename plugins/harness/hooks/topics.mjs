#!/usr/bin/env node
/**
 * The topics hook. Hands an agent the person's own rules when the work calls
 * for them, from the detail files in `~/.claude/rules-detail/`, so the rules
 * every session loads at the start can stay short.
 *
 * - `UserPromptSubmit`: a prompt that calls for a topic gets the topic's
 *   rules added to what the agent reads with it.
 * - `PreToolUse`: a call that needs a topic the agent has not been handed in
 *   this conversation is held back once, with the rules in place of a
 *   result, and the agent makes the same call again. Other calls that need
 *   it are held back too, pointing to that answer, until its refusal is
 *   before them in the agent's own transcript.
 * - `SessionStart`: after a compaction or a clear of any agent of the
 *   session, every agent of it is handed every topic again when called for.
 *
 * What calls for each topic is in the frontmatter of its own detail file:
 * see `lib/topics.mjs`. It fails open: when anything cannot be read or
 * written, the work goes on and the reason is one line in
 * `<harness home>/logs/errors.log`.
 */

import { topicsHook } from '../lib/topics-hook.mjs'

topicsHook()
