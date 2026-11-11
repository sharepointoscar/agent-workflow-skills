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

export const RULES = {
  'git-add-all': {
    text: 'Files are added by explicit path. `git add .`, `git add -A`, `git add --all`, `git add -u`, `git add *` and `git commit -a` are refused.',
  },
  'commit-on-main': {
    text: 'No commit is made on `main`. Work is committed on a branch of its own.',
  },
  'pr-squash-or-rebase': {
    text: 'A pull request is merged with a merge commit. `gh pr merge` with `--squash` or `--rebase` is refused.',
  },
  'uncommitted-files': {
    text: 'A turn does not end with uncommitted files in the repository.',
  },
  'bare-issue-number': {
    text: 'An issue is not named by its number alone. Its title follows the number, as in `#12 · Title`.',
  },
}

export const MODES = ['block', 'warn', 'off']
export const DEFAULT_MODE = 'block'

const quoted = (names) => names.map((name) => `"${name}"`).join(', ')

/**
 * The mode of every rule, from the merged settings `loadConfig` returns.
 *
 * Returns `{ modes, problems }`. `modes` has every rule in the catalog. A
 * setting that cannot be used never changes a mode: a mode that is not one of
 * the three, a name no rule has, or a `rules` that is not an object leaves the
 * rule at its default and adds a sentence to `problems`. A mistyped `off`
 * would otherwise look to the person exactly like a rule that works.
 */
export function ruleModes(config) {
  const modes = Object.fromEntries(Object.keys(RULES).map((name) => [name, DEFAULT_MODE]))
  const problems = []
  const settings = config?.rules
  if (settings === undefined) return { modes, problems }

  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
    problems.push(`"rules" in the harness settings must be an object that gives a rule's name a mode, so it was ignored and every rule is at its default, "${DEFAULT_MODE}".`)
    return { modes, problems }
  }
  for (const [name, mode] of Object.entries(settings)) {
    if (!Object.hasOwn(RULES, name)) problems.push(`The harness settings give a mode to a rule "${name}" that does not exist, so that setting does nothing. The rules are ${quoted(Object.keys(RULES))}.`)
    else if (!MODES.includes(mode)) problems.push(`The harness settings give the rule "${name}" the mode ${JSON.stringify(mode)}, which is not one of ${quoted(MODES.slice(0, -1))} or "${MODES.at(-1)}", so it stays at "${DEFAULT_MODE}".`)
    else modes[name] = mode
  }
  return { modes, problems }
}
