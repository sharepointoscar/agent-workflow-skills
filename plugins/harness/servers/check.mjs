#!/usr/bin/env node
/**
 * The check tool server: the tools an agent declares the check of its task
 * with, a person agrees to it through, and a verifying agent records its
 * results with.
 *
 * Claude Code starts it from the plugin's manifest (`mcpServers.check`) as
 * one child process for the session and its subagents. The tools reach the
 * model as `mcp__plugin_harness_check__declare` and so on. The protocol is in
 * `lib/tool-server.mjs`, the tools in `lib/check-tools.mjs`.
 *
 * Nothing but answers is written to stdout. A failure is one line in
 * `<harness home>/logs/errors.log`, and the agent is told in one line that
 * the call did nothing.
 */

import { readFileSync } from 'node:fs'
import { CHECK_TOOLS, callCheckTool } from '../lib/check-tools.mjs'
import { logError } from '../lib/home.mjs'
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
  name: 'harness-check',
  version: pluginVersion(),
  tools: CHECK_TOOLS,
  call: callCheckTool,
  onError: (error) => logError('check-server', error),
})
