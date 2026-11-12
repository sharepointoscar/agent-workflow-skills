/**
 * The task graph of a body of work: its shape, kept as a record outside the
 * model.
 *
 * One graph per body of work, filed under the task the declaring agent works
 * on, in `<harness home>/graph/<host>/<owner>/<repo>/<task>.json`. Each node
 * is one bounded task: its issue, the files it owns, the label of its change
 * and the nodes it depends on. What happened to a node is kept as its runs:
 * when it started, when it failed and with what feedback, when it passed and
 * on which commit. Nothing is deleted: a later run, a second pass or a person
 * reopening a node is added beside what came before.
 */

import { join } from 'node:path'
import { fileSafe, repoFolders } from './task.mjs'

export const GRAPH_SCHEMA = 'harness-graph/1'

/** The tools of the graph server, as the model is given them. */
export const TOOL_PREFIX = 'mcp__plugin_harness_graph__'

/** The folder every graph is kept in. */
export const graphDir = (home) => join(home, 'graph')

/** The file the graph of the task `taskKey` in the repository `repoName` is kept in. */
export function graphPath(home, repoName, taskKey) {
  return join(graphDir(home), ...repoFolders(repoName), `${fileSafe(taskKey)}.json`)
}
