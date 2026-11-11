/**
 * The mechanical rules the harness holds an agent to, by name.
 *
 * A mechanical rule is one a script can decide with no judgement: a command
 * is on the line or it is not. Each has a name, which is what a person sets
 * its mode under and what a refusal cites, and a `text`, which is the rule in
 * one sentence and is quoted back word for word whenever it is broken.
 */

export const RULES = {
  'git-add-all': {
    text: 'Files are added by explicit path. `git add .`, `git add -A` and `git add --all` are refused.',
  },
  'commit-on-main': {
    text: 'No commit is made on `main`. Work is committed on a branch of its own.',
  },
  'pr-squash-or-rebase': {
    text: 'A pull request is merged with a merge commit. `gh pr merge` with `--squash` or `--rebase` is refused.',
  },
}
