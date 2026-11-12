/**
 * What the label of a change unlocks: the checks a node of a task graph must
 * show before it passes.
 *
 * The agent labels its change; this table, written here before any run,
 * decides what that label requires. No agent writes it, and no argument
 * changes it. Every label requires the check of the node's issue to be
 * verified (#14 · [Task] "Done" is refused unless a test was seen failing and
 * then passing): that is the floor. A label for a change with a wider reach
 * also requires a second opinion.
 *
 * Approval of actions that cannot be undone (a merge, a close, a destroy, a
 * pull request) is not a check of a node: it is held for a person by
 * #11 · [Task] Merge, close, destroy and pull requests wait for approval;
 * pushes to main are refused.
 */

/** The checks a label can require, and what each one means, as a person reads it. */
export const CHECKS = {
  verified:
    'the check of its issue is verified: the test seen failing and then passing, the suite passing after the last edit, a diff inside the declared files, and a pass for every acceptance check recorded by an agent that built none of the work, on the commit the node is at with a clean tree',
  'second-opinion': 'a second opinion: an agent that neither built nor verified the work ran something against it and recorded a pass with the review tool, on the commit the node is at',
}

/** Every label an agent can give a change, what it is for, and the checks it requires before the node passes. */
export const LABELS = {
  docs: { means: 'documentation only', requires: ['verified'] },
  code: { means: 'a change to code or tests', requires: ['verified'] },
  security: { means: 'a change to authentication, authorization, secrets, permissions or another trust boundary', requires: ['verified', 'second-opinion'] },
  data: { means: 'a change to stored data, a schema or a migration', requires: ['verified', 'second-opinion'] },
}

export const LABEL_NAMES = Object.keys(LABELS)

/** The checks `label` requires, or `null` for a label the harness does not know. */
export const requiredBy = (label) => (Object.hasOwn(LABELS, label) ? LABELS[label].requires : null)

/** Whether a change labelled `from` may be labelled `to`: only to a label that requires every check `from` does. */
export const asStrict = (from, to) => requiredBy(from).every((check) => requiredBy(to).includes(check))
