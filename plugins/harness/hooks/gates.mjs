#!/usr/bin/env node
/**
 * The gates hook. Runs on `PreToolUse`, in the session and in every subagent,
 * for Bash and for the tools that write a file.
 *
 * Before a Bash command it holds what the person has to live with when it
 * was a mistake. A gate set to `ask` makes Claude Code prompt the person, in
 * any permission mode, bypass included; with nobody there to answer, the
 * command does not run. A gate set to `block` refuses the command, and there
 * is nothing to approve. The gates and the modes they ship with are in
 * `lib/gates/catalog.mjs`; who may change a mode is in `lib/gates/settings.mjs`.
 * A gate is softened from one file only, which root owns
 * (`lib/gates/root-settings.mjs`). Its path is fixed for the system and is
 * handed to the hook here, on the last line: no environment variable, no
 * argument of this script and no key in a settings file is read for it,
 * since an agent can set all three.
 * Of a Bash call it reads the command line and nothing else: see
 * `lib/gates/commands.mjs` for what it can and cannot see.
 *
 * Before `Write`, `Edit`, `MultiEdit` and `NotebookEdit` it has one question:
 * whether the path leads to the person-wide harness settings, which are the
 * person's to change (`lib/gates/own-settings.mjs`). Every other file is
 * written as if the hook were not there.
 *
 * A call no gate is about gets no answer at all, so Claude Code treats it
 * exactly as it would without the harness.
 *
 * It is an authorization gate, so which way it fails depends on what it
 * already knows. Before a call has been recognised as gated, a fault lets
 * the call proceed and is one line in `<harness home>/logs/errors.log`, as
 * with every `guard`. Once a gate has recognised a call, nothing lets it
 * through unasked: a gate that cannot judge it, and a fault in putting the
 * answer together, both hold it for a person.
 *
 * What this code cannot answer for is not being run at all. So the hook is
 * registered with `onFailure` set to `block` (`hooks/hooks.json`): when it
 * cannot start, or does not answer within its 30 seconds, Claude Code stops
 * the call. That makes the exit code of this script part of the gate. It
 * exits 0 whenever it ran, with an answer or with none (`guard`); any other
 * way of ending stops every Bash command and every file write until the
 * plugin is repaired, or, where it is not locked, disabled. A locked harness
 * is not disabled: it is repaired or unlocked with the sudo commands under
 * "Locking the harness" in the README.
 */

import { gatesHook } from '../lib/gates/hook.mjs'
import { ROOT_SETTINGS_FILE } from '../lib/gates/root-settings.mjs'

gatesHook(ROOT_SETTINGS_FILE)
