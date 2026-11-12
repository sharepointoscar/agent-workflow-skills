#!/usr/bin/env node
/**
 * The graph tool server: the tools an orchestrator declares the task graph
 * of a body of work with, and asks what can start.
 *
 * Claude Code starts it from the plugin's manifest (`mcpServers.graph`) as
 * one child process for the session and its subagents. The tools reach the
 * model as `mcp__plugin_harness_graph__declare` and so on. The protocol is in
 * `lib/tool-server.mjs`, the tools in `lib/graph-tools.mjs`.
 *
 * Nothing but answers is written to stdout. A failure is one line in
 * `<harness home>/logs/errors.log`, and the agent is told in one line that
 * the call did nothing.
 */

import { readFileSync } from 'node:fs'
import { GRAPH_TOOLS, callGraphTool } from '../lib/graph-tools.mjs'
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
  name: 'harness-graph',
  version: pluginVersion(),
  tools: GRAPH_TOOLS,
  call: callGraphTool,
  onError: (error) => logError('graph-server', error),
})
