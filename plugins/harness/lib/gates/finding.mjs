/**
 * What a gate reports about a command, and the one rule every gate keeps
 * about its own failure.
 *
 * A gate first recognises a command as its business from the words on the
 * line, which cannot fail. Some gates then have to ask git or GitHub before
 * they know: which branch a push lands on, which option of a project field an
 * id stands for. That second part can fail, and an authorization gate that
 * cannot tell must not let its command through. So whatever the asking throws
 * becomes a finding of its own kind, `unjudged`, which is always held for a
 * person's approval and never refused: the gate does not know enough to
 * refuse, and knows too little to pass.
 *
 * @typedef {object} Finding
 * @property {string} gate        the gate's name in the catalog
 * @property {string} found       the command as the agent wrote it, with what makes it this gate's business
 * @property {string} dir         the directory the command would run in: the gate's mode is read for the repository there
 * @property {string} [unjudged]  why the gate could not tell, as the end of the sentence "Could not be judged: …"
 * @property {string} [instead]   what to do in its place, said for this finding, where the gate's own `instead` would say less
 */

import { logError } from '../home.mjs'

/** Thrown by a gate that recognised a command and cannot tell whether to hold it. The message is the reason, for a person. */
export class Unsure extends Error {}

/** A finding for each of `gates`: `command` is their business because of `why`. `instead`, when given, is what to do in its place: see `Finding`. */
export function found(gates, command, why, instead = undefined) {
  return [gates].flat().map((gate) => ({ gate, found: why ? `${command.shown} (${why})` : command.shown, dir: command.dir, ...(instead ? { instead } : {}) }))
}

/** A finding for each of `gates` that says the gate recognised `command` and could not judge it. */
export function unjudged(gates, command, reason) {
  return [gates].flat().map((gate) => ({ gate, found: command.shown, dir: command.dir, unjudged: reason }))
}

/**
 * Run the part of a gate that asks git or GitHub. Returns what `judge`
 * returns, and turns whatever it throws into `unjudged` findings for `gates`.
 * A failure that is not an `Unsure` is a fault, and is logged as well.
 */
export function judged(gates, command, judge) {
  try {
    return judge() ?? []
  } catch (error) {
    if (error instanceof Unsure) return unjudged(gates, command, error.message)
    logError('gates', error, { gates: [gates].flat(), command: command.shown })
    return unjudged(gates, command, `the check itself failed (${error.message}), so nothing is known about where this command would land.`)
  }
}
