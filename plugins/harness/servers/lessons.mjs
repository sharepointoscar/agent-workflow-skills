#!/usr/bin/env node
/**
 * The lessons tool server: the tools an agent records a lesson with, once,
 * as a constraint on the layer of the harness that owns it, and lists the
 * lessons with, and the one a person records a baseline comparison through.
 *
 * Claude Code starts it from the plugin's manifest (`mcpServers.lessons`) as
 * one child process for the session and its subagents. The tools reach the
 * model as `mcp__plugin_harness_lessons__record` and so on. The protocol is
 * in `lib/tool-server.mjs`, the tools in `lib/lesson-tools.mjs`. Whether a
 * rule stops a reproduction is read with the mode the root-owned settings
 * file, `ROOT_SETTINGS_FILE`, gives it.
 *
 * Nothing but answers is written to stdout. A failure is one line in
 * `<harness home>/logs/errors.log`, and the agent is told in one line that
 * the call did nothing.
 */

import { ROOT_SETTINGS_FILE } from '../lib/gates/root-settings.mjs'
import { lessonsServer } from '../lib/lesson-server.mjs'

lessonsServer(ROOT_SETTINGS_FILE)
