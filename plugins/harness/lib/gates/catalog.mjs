/**
 * The gates the harness holds an agent at, by name.
 *
 * A gate is about an action the person has to live with when it was a
 * mistake: merging, closing, deleting, destroying, opening a pull request,
 * pushing to the default branch, deploying to production, and changing the
 * settings that could switch any of those off. Each has a name, which is what
 * a person sets its mode under and what a prompt or a refusal cites, and a
 * `text`, which is the gate in one sentence and is quoted word for word
 * whenever it holds a command.
 *
 * A gate's mode is one of three, from softest to strictest:
 *
 *   off    the gate is not there
 *   ask    the command waits for a person's approval, in any permission mode;
 *          with nobody there to approve, it does not run
 *   block  the command is refused, and there is nothing to approve
 *
 * `mode` below is where each gate starts. See `settings.mjs` for who may
 * change it, and in which direction.
 */

export const GATES = {
  'pr-merge': {
    mode: 'ask',
    text: 'A pull request is merged only when a person approves the merge.',
  },
  'issue-close': {
    mode: 'ask',
    text: 'An issue is closed only when a person approves closing it.',
  },
  'pr-create': {
    mode: 'ask',
    text: 'A pull request is opened only when a person approves opening it.',
  },
  'pr-close': {
    mode: 'ask',
    text: 'A pull request is closed without being merged only when a person approves closing it.',
  },
  'pr-ready': {
    mode: 'ask',
    text: 'A draft pull request is marked ready for review only when a person approves it.',
  },
  'pr-approve': {
    mode: 'ask',
    text: 'An approving review is left on a pull request only when a person approves it.',
  },
  'issue-delete': {
    mode: 'ask',
    text: 'An issue is deleted only when a person approves it: a deleted issue cannot be brought back.',
  },
  'repo-delete': {
    mode: 'ask',
    text: 'A repository is deleted on GitHub only when a person approves it.',
  },
  'card-done': {
    mode: 'ask',
    text: 'A project card is moved to Done only when a person approves it.',
  },
  'force-push': {
    mode: 'ask',
    text: 'A branch on a remote is overwritten only when a person approves it: a push with `--force`, `-f`, `--force-with-lease` or a `+refspec`.',
  },
  'reset-hard-default-branch': {
    mode: 'ask',
    text: '`git reset --hard` on the default branch runs only when a person approves it.',
  },
  'terraform-destroy': {
    mode: 'ask',
    text: 'Infrastructure is destroyed only when a person approves it: `terraform destroy` and `terraform apply -destroy`.',
  },
  'terraform-state-rm': {
    mode: 'ask',
    text: '`terraform state rm` runs only when a person approves it: Terraform forgets a resource that still exists.',
  },
  'terraform-workspace-delete': {
    mode: 'ask',
    text: 'A Terraform workspace is deleted only when a person approves it: its state goes with it.',
  },
  'kubectl-delete-namespace': {
    mode: 'ask',
    text: 'A Kubernetes namespace is deleted only when a person approves it: everything in it is deleted with it.',
  },
  'kubectl-delete-all': {
    mode: 'ask',
    text: '`kubectl delete all --all` runs only when a person approves it: every workload and service in the namespace, or in every namespace, is deleted.',
  },
  'kubectl-delete-file': {
    mode: 'ask',
    text: '`kubectl delete` by file or kustomization runs only when a person approves it: what it deletes is in the file, and may be a namespace or anything else.',
  },
  'remote-repoint': {
    mode: 'ask',
    text: 'Where a remote points, and what is fetched from it, is changed only when a person approves it, in a repository that lists production commands: what the clone holds of its remote is what says the default branch is level.',
  },
  'push-default-branch': {
    mode: 'block',
    text: 'Nothing is pushed straight to the default branch. Work reaches it through a pull request.',
    instead: 'push the branch the work is on, as in `git push -u origin <branch>`. The default branch is reached through a pull request, which a person approves.',
  },
  'production-deploy': {
    mode: 'block',
    text: 'Production is built and deployed only from the default branch, level with its upstream, with everything committed.',
    instead: 'merge the work into the default branch through a pull request, switch to the default branch, pull, and run the command there with nothing left uncommitted.',
  },
  'harness-settings': {
    mode: 'block',
    text: 'The person-wide harness settings are changed by the person, never by an agent: they are where a person makes a gate stricter, and an agent that rewrites them takes that back.',
    instead: 'tell the person which setting to change, and in which file. Reading the file is not refused.',
  },
}

export const MODES = ['off', 'ask', 'block']

/** How strict a mode is: a higher number holds more. */
export const strictness = (mode) => MODES.indexOf(mode)
