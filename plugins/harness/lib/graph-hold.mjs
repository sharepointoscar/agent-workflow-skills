/**
 * What the graph hook holds for a person, and the words they are shown.
 *
 * Only a person reopens a task that passed, closes a graph, or changes what
 * is kept in the folder of the graphs. Each of these calls is held at
 * Claude Code's approval prompt, in any permission mode; in a run with
 * nobody there to answer, Claude Code does not make the call, and the agent
 * reads the same words in place of a result. A reopen or a close the server
 * records counts only once the transcript shows a person approved that one
 * call (`approvedByPerson()` in `graph-state.mjs`).
 */

import { DECLARED_IS_DATA, quoted } from './check.mjs'
import { HELD, TO_AN_AGENT, commandInto, fileToolInto, shown } from './check-hold.mjs'
import { afterPass, declaredRevision, graphDir, graphName, nodeLabel, passNumber, short, standingPass } from './graph.mjs'
import { harnessHome, tildify } from './home.mjs'

/**
 * What a person reads at the prompt of a call that reopens `node` of the
 * graph `record`, named `label`, in `repo`, which stands at `at`
 * (`liveStatus()`), with the reason `reason`. The call names the graph, by
 * the body of work it is filed under (`graphName()`) and the revision it was
 * declared at (`declaredRevision()`), the commit of its standing pass, which
 * is shown in full, and the number of that pass (`passNumber()`): the hook
 * holds no reopen that names another.
 */
export function heldReopen(record, node, at, reason, label, repo) {
  const pass = standingPass(node)
  const number = passNumber(node)
  const name = quoted(graphName(record))
  const revision = declaredRevision(record)
  const since = at.state === 'needs_review' ? ` Since then, ${afterPass(pass, at)}.` : ''
  return [
    HELD,
    `An agent asks you to reopen ${nodeLabel(node)} of the task graph of ${label} in ${repo}, filed under ${name} as declared at revision ${revision}. It passed its check on commit ${pass.commit} (${pass.at}), its pass ${number}, so its files are frozen and it does not run again.${since}`,
    [DECLARED_IS_DATA, `The reason it is to run again with: ${quoted(reason)}`].join('\n'),
    `Approve and it is reopened: its files are no longer frozen, and it can start again, with that reason. Its pass on ${short(pass.commit)} is kept in the file. Your approval counts for its pass on commit ${short(pass.commit)} alone, as pass ${number}: once it passes again, on that commit or any other, only another approval reopens it. It counts in the graph filed under ${name} as declared at revision ${revision} alone: in another graph, in a graph declared later for this body of work, or in this one once it is declared again, it reopens nothing. Decline, or leave it unanswered in a run with nobody there, and it stays passed.`,
    TO_AN_AGENT,
  ].join('\n\n')
}

/**
 * What a person reads at the prompt of a call that closes the graph
 * `record`, named `label`, whose tasks stand as `view` says (`liveView()`).
 * The call names the body of work the graph is filed under (`graphName()`)
 * and the revision it was declared at (`declaredRevision()`), which are
 * shown: the hook holds no close that names another.
 */
export function heldClose(record, view, label) {
  const name = quoted(graphName(record))
  const revision = declaredRevision(record)
  const tasks = view.nodes.map(({ node, state }) => {
    const pass = standingPass(node)
    return `${nodeLabel(node)}: ${state}${pass && state !== 'running' && state !== 'failed' && state !== 'reopened' ? `, on commit ${short(pass.commit)}` : ''}`
  })
  return [
    HELD,
    `An agent asks you to close the task graph of ${label} in ${record.repo}, filed under ${name}: the body of work is done. It is the graph as declared at revision ${revision}, ${record.declared.at}. Once it is closed, its tasks refuse no edit, the tasks that passed included, and a new graph can be declared for the task.`,
    [DECLARED_IS_DATA, 'Its tasks as they stand:', ...tasks].join('\n'),
    `Approve and the graph is closed, recorded with this session and the time; what it recorded is kept in the file. Your approval counts for the graph filed under ${name} alone. It counts for the graph as declared at revision ${revision} alone: a graph declared later for this body of work, or this one declared again, takes another approval to close. Decline, or leave it unanswered in a run with nobody there, and it stays open.`,
    TO_AN_AGENT,
  ].join('\n\n')
}

/** What a person reads at the prompt of a call, `what`, that would write into the folder `dir` of the graphs. */
function heldWrite(what, dir) {
  return [
    HELD,
    `${what} would write into ${tildify(dir)}, where the harness keeps the task graph of each body of work: its tasks, the files each one owns, and which passed on which commit. Only a person can change what is kept there. An agent changes a graph with the graph tools alone.`,
    'Approve and it goes ahead as written. Decline, or leave it unanswered in a run with nobody there, and nothing is written.',
    TO_AN_AGENT,
  ].join('\n\n')
}

/**
 * The words a person is shown when a file tool is about to write into the
 * folder of the graphs, or `null`, by the rule the folder of the checks is
 * held to (`checkFileWrite()` in `check-hold.mjs`).
 */
export function graphFileWrite(tool, input, cwd) {
  const dir = graphDir(harnessHome())
  const path = fileToolInto(tool, input, cwd, dir)
  return path === null ? null : heldWrite(`${tool} ${shown(path)}`, dir)
}

/**
 * The words a person is shown when a Bash line may write into the folder of
 * the graphs, or `null`, by the rule the folder of the checks is held to
 * (`checkFileCommand()` in `check-hold.mjs`).
 */
export function graphFileCommand(line, cwd) {
  return commandInto(line, cwd, 'graph') ? heldWrite(shown(line), graphDir(harnessHome())) : null
}
