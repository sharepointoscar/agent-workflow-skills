/**
 * The mechanical rules the harness holds an agent to, by name.
 *
 * A mechanical rule is one a script can decide with no judgement: a command
 * is on the line or it is not. Each has a name, which is what a person sets
 * its mode under and what a refusal cites, and a `text`, which is the rule in
 * one sentence and is quoted back word for word whenever it is broken.
 *
 * A rule's mode is `block`, `warn` or `off`, and `block` unless a person set
 * another under `rules` in the harness settings:
 *
 *   { "rules": { "git-add-all": "warn" } }
 *
 * A softer mode is read only from the root-owned settings file
 * (`lib/gates/root-settings.mjs`); every other settings file may only make a
 * rule stricter.
 */

import { softenedIn } from '../gates/root-settings.mjs'
import { tildify } from '../home.mjs'

export const RULES = {
  'git-add-all': {
    text: 'Files are added by explicit path. `git add .`, `git add -A`, `git add --all`, `git add -u`, `git add *` and `git commit -a` are refused.',
  },
  'commit-on-default-branch': {
    text: 'No work lands on the default branch of a repository. Work is committed on a branch of its own.',
  },
  'pr-squash-or-rebase': {
    text: 'A pull request is merged with a merge commit. `gh pr merge` with `--squash` or `--rebase`, and `gh api` asking GitHub for a squash or rebase merge, are refused.',
  },
  'uncommitted-files': {
    text: 'A turn does not end with uncommitted files in the repository.',
  },
  'bare-issue-number': {
    text: 'An issue or a pull request is not named by its number alone. Its title follows the number, as in `#12 · Title`, and a status such as `Done` is not a title.',
  },
  'claude-without-harness': {
    text: 'Every Claude session an agent starts runs under the harness. `claude` with `--bare` or `--safe-mode`, `claude` with inline `--settings` that names `CLAUDE_CODE_SIMPLE` or `CLAUDE_CODE_SAFE_MODE`, the same two as variables, and a command that sets either variable, are refused: Claude Code started with any of them loads no plugins, so no hook of the harness would hold it.',
  },
}

/**
 * The names a rule had before, which a person's settings may still use. Each
 * sets the mode of the rule it now stands for.
 */
export const OLD_NAMES = {
  'commit-on-main': 'commit-on-default-branch',
}

export const MODES = ['block', 'warn', 'off']
export const DEFAULT_MODE = 'block'
/** How strict each mode is: `block` holds most, `off` least. */
export const STRICTNESS = { off: 0, warn: 1, block: 2 }

const quoted = (names) => names.map((name) => `"${name}"`).join(', ')

/** Each settings file a rule may be made stricter in after the root-owned file, as a softer mode there is named. */
const TIGHTENS = {
  person: { file: 'The person-wide settings file', only: 'the person-wide settings may' },
  repo: { file: 'The repository settings file', only: 'a repository may' },
}

/**
 * The mode of every rule, from each settings file's own values: `root`, the
 * root-owned file's settings when that file counts (`readRootFile()`), and
 * `person` and `repo` as `readConfig` returns them in `own`. `files` names the
 * three files, for the sentences: `files.root` is the root-owned file the hook
 * reads, or `null` when it reads none.
 *
 * Returns `{ modes, problems }`. `modes` has every rule in the catalog. The
 * root-owned file sets a rule's mode, softer or stricter than its default.
 * The person-wide file and then the repository's may only make a mode
 * stricter: an agent runs as the account that can write both. A softer mode
 * in either is ignored and named in `problems`, with where a rule is softened.
 */
export function ruleModes({ root = null, person = null, repo = null } = {}, files = {}) {
  const modes = Object.fromEntries(Object.keys(RULES).map((name) => [name, DEFAULT_MODE]))
  const problems = []
  const setIn = {}
  for (const rule of Object.keys(readModes(root?.rules, modes, problems, files.root))) setIn[rule] = 'root'
  const softenedOnlyIn = softenedIn(files.root ?? null, process.platform, 'rule')
  for (const [which, settings] of [['person', person], ['repo', repo]]) {
    const words = TIGHTENS[which]
    for (const [rule, { mode, name }] of Object.entries(readModes(settings?.rules, { ...modes }, problems, files[which]))) {
      if (STRICTNESS[mode] >= STRICTNESS[modes[rule]]) {
        modes[rule] = mode
        setIn[rule] = which
        continue
      }
      const by = setIn[rule] ? files[setIn[rule]] : null
      const held = setIn[rule] ? `the mode ${by ? tildify(by) : 'the person-wide settings'} gives it` : 'its default'
      problems.push(`${words.file} ${files[which] ? tildify(files[which]) : ''} sets the rule "${name}" to "${mode}", which is softer than "${modes[rule]}", ${held}, and ${words.only} only make a rule stricter, so it stays at "${modes[rule]}". ${softenedOnlyIn}`)
    }
  }
  // A mode that could not be used is told with the mode its rule holds once every file is read, which is not always its default.
  return { modes, problems: problems.map((problem) => (typeof problem === 'function' ? problem(modes) : problem)) }
}

/** The file a sentence about a setting is in, as its subject: the file by its path, or the settings when no path is known. */
const inFile = (file) => (typeof file === 'string' && file !== '' ? { by: `The harness settings file ${tildify(file)} gives`, in: tildify(file) } : { by: 'The harness settings give', in: 'the harness settings' })

/**
 * The modes one settings file's `rules` gives, into `modes`, as
 * `{ rule: { mode, name } }` for each rule it sets, `name` being the name it
 * was set under. `file` is the file's path, for the sentences.
 *
 * A setting that cannot be used never changes a mode: a mode that is not one
 * of the three, a name no rule has, or a `rules` that is not an object leaves
 * the rule where it was and adds a sentence to `problems`, naming the file. A
 * mistyped `off` would otherwise look to the person exactly like a rule that
 * works. The sentence about a mode that is not one of the three says the mode
 * the rule holds once every file is read, so it is added as a function of
 * those modes for `ruleModes` to fill in.
 *
 * A rule's old name (`OLD_NAMES`) sets its mode as its name does. A file that
 * gives one rule two modes, under its old name and its new one, holds it to
 * the stricter, and says so in `problems`.
 */
function readModes(settings, modes, problems, file) {
  const set = {}
  if (settings === undefined) return set
  const { by, in: named } = inFile(file)

  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
    problems.push(`"rules" in ${named} must be an object that gives a rule's name a mode, so it was ignored and changes no rule's mode.`)
    return set
  }
  for (const [name, mode] of Object.entries(settings)) {
    const rule = Object.hasOwn(OLD_NAMES, name) ? OLD_NAMES[name] : name
    if (!Object.hasOwn(RULES, rule)) problems.push(`${by} a mode to a rule "${name}" that does not exist, so that setting does nothing. The rules are ${quoted(Object.keys(RULES))}.`)
    else if (!MODES.includes(mode)) problems.push((held) => `${by} the rule "${name}" the mode ${JSON.stringify(mode)}, which is not one of ${quoted(MODES.slice(0, -1))} or "${MODES.at(-1)}", so it stays at "${held[rule]}".`)
    else if (Object.hasOwn(set, rule) && mode !== set[rule].mode) {
      const stricter = STRICTNESS[mode] > STRICTNESS[set[rule].mode] ? mode : set[rule].mode
      problems.push(`${by} the rule "${rule}" two modes, ${JSON.stringify(set[rule].mode)} under "${set[rule].name}" and ${JSON.stringify(mode)} under "${name}", so the stricter, "${stricter}", holds.`)
      set[rule] = { mode: stricter, name: stricter === mode ? name : set[rule].name }
      modes[rule] = stricter
    } else {
      set[rule] = { mode, name }
      modes[rule] = mode
    }
  }
  return set
}
