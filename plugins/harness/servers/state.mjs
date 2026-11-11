#!/usr/bin/env node
/**
 * The state tool server: the tools an agent records the state of its task
 * with, and reads it with.
 *
 * Claude Code starts it from the plugin's manifest (`mcpServers.state`) as
 * one child process for the session and its subagents, and talks to it over
 * stdin and stdout until it closes stdin. The tools reach the model as
 * `mcp__plugin_harness_state__record` and `mcp__plugin_harness_state__show`.
 * The protocol is in `lib/tool-server.mjs`, the tools in
 * `lib/state-tools.mjs`.
 *
 * Nothing but answers is written to stdout. A failure is one line in
 * `<harness home>/logs/errors.log`, and the agent is told in one line that
 * the call did nothing.
 */

import { readFileSync } from 'node:fs'
import { logError } from '../lib/home.mjs'
import { STATE_TOOLS, callStateTool } from '../lib/state-tools.mjs'
import { serveTools } from '../lib/tool-server.mjs'

/** The plugin's version, from its manifest; a copy of the plugin without its manifest says so. */
function pluginVersion() {
  try {
    return String(JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8')).version ?? 'unknown')
  } catch {
    return 'unknown'
  }
}

serveTools({
  name: 'harness-state',
  version: pluginVersion(),
  tools: STATE_TOOLS,
  call: callStateTool,
  onError: (error) => logError('state-server', error),
})
