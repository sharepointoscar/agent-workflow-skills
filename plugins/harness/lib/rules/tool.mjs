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

import { aliasNotRead } from './command.mjs'
import { landsOnDefaultBranch } from './default-branch.mjs'
import { commitOptions, meansUpdate } from './git-options.mjs'

/**
 * Whether git reads a long option of `git add` as `--all`. Git takes a long
 * option cut short as far as it still names one option only, and
 * `--no-ignore-removal` is its other name for `--all` (git 2.50: `--a` and
 * `--no-ignore-r` are taken, `--no-ignore-` is refused as ambiguous).
 */
function meansAll(option) {
  const name = option.slice(2)
  return option.startsWith('--') && ((name.length >= 1 && 'all'.startsWith(name)) || (name.length >= 'no-ignore-r'.length && 'no-ignore-removal'.startsWith(name)))
}

/**
 * A path that names every file below the directory it is given in: a dot (and
 * the same place written `./` or `./.`), or a bare `*` or `**`, which the
 * shell or git expands to everything there. Quoted or not, the files staged
 * are the same. `*.md` and `src/*` name some files, and are not this.
 */
const NAMES_EVERYTHING = /^\.(?:\/\.?)*$|^(?:\.\/)*\*\*?$/

/**
 * Whether the words after `git add` stage files nobody named: a path that
 * names everything, `-A` or `--all`, or `-u` or `--update` (every tracked
 * change), under any name git gives them. `git add` has no short option that
 * takes a value, so every letter of a cluster is an option of its own.
 */
function stagesEverything(args) {
  let onlyPaths = false // after `--` every word is a path, whatever it looks like
  for (const { text, exact } of args) {
    if (!exact) continue // made at run time: not known to be any of these
    if (!onlyPaths && text === '--') onlyPaths = true
    else if (!onlyPaths && (meansAll(text) || meansUpdate(text) || /^-[A-Za-z]*[Au][A-Za-z]*$/.test(text))) return true
    else if (NAMES_EVERYTHING.test(text)) return true
  }
  return false
}

/**
 * `git add .`, `git add -A`, `git add --all`, `git add -u`, `git add *`, the
 * same through `git stage`, which is the same command, and `git commit -a`,
 * which stages every tracked change before it commits. A `git commit` that
 * only shows what it would do (`--dry-run`, `-h`, `--help`) stages nothing.
 */
function addAll(calls) {
  const findings = []
  for (const call of calls) {
    if (call.program !== 'git') continue
    if (call.unresolved) {
      findings.push(aliasNotRead(call, 'git-add-all'))
    } else if ((call.subcommand === 'add' || call.subcommand === 'stage') && stagesEverything(call.args.slice(1))) {
      findings.push({ rule: 'git-add-all', found: call.shown, instead: 'add each file by its path, as in `git add path/to/file`.' })
    } else if (call.subcommand === 'commit') {
      const asked = commitOptions(call.args.slice(1))
      if (asked.all && !asked.dryRun && !asked.help) {
        findings.push({ rule: 'git-add-all', found: call.shown, instead: 'add each file by its path, then commit without `-a`: `git add path/to/file && git commit -m "…"`.' })
      }
    }
  }
  return findings
}

/**
 * The flags of `gh pr merge` that take a value (gh 2.95 manual). The word
 * after one is its value, so `--subject "--squash"` asks for no squash.
 */
const GH_VALUE_FLAGS = new Set(['--author-email', '--body', '--body-file', '--match-head-commit', '--subject', '--repo'])
const GH_VALUE_LETTERS = 'AbFtR'
/** What gh reads as "off" after a flag's `=`. */
const OFF = new Set(['false', 'False', 'FALSE', 'f', 'F', '0'])

/** Whether the words after `gh` are `pr merge` with `--squash`, `--rebase`, `-s` or `-r` switched on. */
function squashesOrRebases(args) {
  const named = [] // the words that are neither flags nor the value of one
  const flags = new Set()
  for (let i = 0; i < args.length; i += 1) {
    const { text } = args[i]
    if (text.startsWith('--')) {
      const [name, value] = text.split(/=(.*)/s, 2)
      if (value === undefined && GH_VALUE_FLAGS.has(name)) i += 1
      else if (!OFF.has(value)) flags.add(name)
    } else if (/^-[A-Za-z]/.test(text)) {
      // Short flags may be run together; one that takes a value ends the run.
      for (let k = 1; k < text.length; k += 1) {
        if (GH_VALUE_LETTERS.includes(text[k])) {
          if (k === text.length - 1) i += 1
          break
        }
        flags.add(`-${text[k]}`)
      }
    } else {
      named.push(text)
    }
  }
  return named[0] === 'pr' && named[1] === 'merge' && ['--squash', '-s', '--rebase', '-r'].some((flag) => flags.has(flag))
}

/**
 * `gh pr merge` with `--squash` or `--rebase`. A merge with `--merge`, or with
 * no method named, is not this rule's business. A git alias that could not be
 * read may run gh, so it counts too.
 */
function squashOrRebase(calls) {
  const findings = []
  for (const call of calls) {
    if (call.program === 'git' && call.unresolved) findings.push(aliasNotRead(call, 'pr-squash-or-rebase'))
    else if (call.program === 'gh' && squashesOrRebases(call.args)) findings.push({ rule: 'pr-squash-or-rebase', found: call.shown, instead: 'if this pull request is to be merged, the only method allowed is a merge commit: `--merge`.' })
  }
  return findings
}

/** Every check made on a Bash command line, in the order their findings are reported. */
export const TOOL_CHECKS = [addAll, landsOnDefaultBranch, squashOrRebase]
