/**
 * The lessons tool server, as a function of the root-owned settings file it
 * reads: `servers/lessons.mjs` hands it the fixed path, and the tests hand it
 * one in their sandbox (`test/root-owned.mjs`). Whether a mechanical rule
 * stops a lesson's reproduction depends on the mode that file gives the rule,
 * so it is the only file a rule is softened in, here as in the rules hooks.
 */

import { readFileSync } from 'node:fs'
import { logError } from './home.mjs'
import { LESSON_TOOLS, callLessonTool, rootReader } from './lesson-tools.mjs'
import { serveTools } from './tool-server.mjs'

/** The plugin's version, from its manifest; a copy of the plugin without its manifest says so. */
function pluginVersion() {
  try {
    return String(JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8')).version ?? 'unknown')
  } catch {
    return 'unknown'
  }
}

/** Serve the lessons tools on stdin and stdout. `ownerOf` is for the tests; left out, the system says who owns the root file. */
export function lessonsServer(rootFile = null, ownerOf = undefined) {
  serveTools({
    name: 'harness-lessons',
    version: pluginVersion(),
    tools: LESSON_TOOLS,
    call: (tool, args, meta) => callLessonTool(tool, args, meta, rootReader(rootFile, ownerOf)),
    onError: (error) => logError('lessons-server', error),
  })
}
