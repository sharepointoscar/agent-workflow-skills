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
 */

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

/**
 * The mode of every rule, from each settings file's own values, as
 * `readConfig` returns them in `own`: `{ person, repo }`. `files` names the
 * two files, for the sentences.
 *
 * Returns `{ modes, problems }`. `modes` has every rule in the catalog. The
 * person's file sets a rule's mode, softer or stricter than its default. The
 * repository's file may only make a mode stricter: a softer one there is
 * ignored and named in `problems`, since that file is written by whoever
 * works in the repository, an agent included.
 */
export function ruleModes({ person = null, repo = null } = {}, files = {}) {
  const modes = Object.fromEntries(Object.keys(RULES).map((name) => [name, DEFAULT_MODE]))
  const problems = []
  const fromPerson = readModes(person?.rules, modes, problems)
  const fromRepo = readModes(repo?.rules, { ...modes }, problems)
  for (const [rule, { mode, name }] of Object.entries(fromRepo)) {
    if (STRICTNESS[mode] >= STRICTNESS[modes[rule]]) {
      modes[rule] = mode
      continue
    }
    const held = Object.hasOwn(fromPerson, rule) ? `the mode ${files.person ? tildify(files.person) : 'the person-wide settings'} gives it` : 'its default'
    problems.push(`The repository settings file ${files.repo ? tildify(files.repo) : ''} sets the rule "${name}" to "${mode}", which is softer than "${modes[rule]}", ${held}, and a repository may only make a rule stricter, so it stays at "${modes[rule]}". Only the person-wide settings${files.person ? `, ${tildify(files.person)},` : ''} may soften a rule.`)
  }
  return { modes, problems }
}

/**
 * The modes one settings file's `rules` gives, into `modes`, as
 * `{ rule: { mode, name } }` for each rule it sets, `name` being the name it
 * was set under.
 *
 * A setting that cannot be used never changes a mode: a mode that is not one
 * of the three, a name no rule has, or a `rules` that is not an object leaves
 * the rule where it was and adds a sentence to `problems`. A mistyped `off`
 * would otherwise look to the person exactly like a rule that works.
 *
 * A rule's old name (`OLD_NAMES`) sets its mode as its name does. A file that
 * gives one rule two modes, under its old name and its new one, holds it to
 * the stricter, and says so in `problems`.
 */
function readModes(settings, modes, problems) {
  const set = {}
  if (settings === undefined) return set

  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
    problems.push(`"rules" in the harness settings must be an object that gives a rule's name a mode, so it was ignored and every rule is at its default, "${DEFAULT_MODE}".`)
    return set
  }
  for (const [name, mode] of Object.entries(settings)) {
    const rule = Object.hasOwn(OLD_NAMES, name) ? OLD_NAMES[name] : name
    if (!Object.hasOwn(RULES, rule)) problems.push(`The harness settings give a mode to a rule "${name}" that does not exist, so that setting does nothing. The rules are ${quoted(Object.keys(RULES))}.`)
    else if (!MODES.includes(mode)) problems.push(`The harness settings give the rule "${name}" the mode ${JSON.stringify(mode)}, which is not one of ${quoted(MODES.slice(0, -1))} or "${MODES.at(-1)}", so it stays at "${DEFAULT_MODE}".`)
    else if (Object.hasOwn(set, rule) && mode !== set[rule].mode) {
      const stricter = STRICTNESS[mode] > STRICTNESS[set[rule].mode] ? mode : set[rule].mode
      problems.push(`The harness settings give the rule "${rule}" two modes, ${JSON.stringify(set[rule].mode)} under "${set[rule].name}" and ${JSON.stringify(mode)} under "${name}", so the stricter, "${stricter}", holds.`)
      set[rule] = { mode: stricter, name: stricter === mode ? name : set[rule].name }
      modes[rule] = stricter
    } else {
      set[rule] = { mode, name }
      modes[rule] = mode
    }
  }
  return set
}
