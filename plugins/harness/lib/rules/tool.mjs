/**
 * The rules about a command an agent asks to run.
 *
 * Each check is handed the git and gh calls of one Bash command line, as
 * `command.mjs` reads them, and returns a finding for every call that breaks
 * its rule. A check knows nothing about modes or wording: whether a finding
 * refuses, warns or is dropped is decided afterwards.
 *
 * @typedef {object} Finding
 * @property {string} rule     the rule's name in the catalog
 * @property {string} found    what broke it, as the agent wrote it
 * @property {string} instead  what to do instead, as the end of the sentence "Instead: …"
 */

/** Whether the words after `git add` stage everything: a bare dot, `-A` or `--all`. */
function stagesEverything(args) {
  let onlyPaths = false // after `--` every word is a path, whatever it looks like
  for (const { text, exact } of args) {
    if (!exact) continue // made at run time: not known to be a dot
    if (!onlyPaths && text === '--') onlyPaths = true
    else if (!onlyPaths && (text === '--all' || /^-[A-Za-z]*A[A-Za-z]*$/.test(text))) return true
    else if (/^\.(?:\/\.?)*$/.test(text)) return true // `.`, and the same place written `./` or `./.`
  }
  return false
}

/** `git add .`, `git add -A`, `git add --all`, and `git stage`, which is the same command. */
function addAll(calls) {
  return calls
    .filter((call) => call.program === 'git' && (call.subcommand === 'add' || call.subcommand === 'stage') && stagesEverything(call.args.slice(1)))
    .map((call) => ({ rule: 'git-add-all', found: call.shown, instead: 'add each file by its path, as in `git add path/to/file`.' }))
}

/** Every check made on a Bash command line, in the order their findings are reported. */
export const TOOL_CHECKS = [addAll]
