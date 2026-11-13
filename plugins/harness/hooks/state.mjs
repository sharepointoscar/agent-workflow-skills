#!/usr/bin/env node
/**
 * The state hook. Runs on `SessionStart`, on `SubagentStart`, and on
 * `PreToolUse` for `Agent` and for the tools of the state server.
 *
 * When a session starts it hands the session the recorded state of its
 * task; when a subagent starts, the state of the task its work is recorded
 * under, which is the one its brief's `HARNESS-TASK` line names unless the
 * checkout is filed under another; before a call of a state tool it leaves the
 * server a ticket saying who calls. When a session starts it also tells the
 * person when the harness is not locked, reading the managed setting at the
 * one place fixed for the system (`DROP_IN_FILE`), which nothing an agent
 * can set moves. What it does and how it fails is in `lib/state-hook.mjs`.
 * It can never keep a session from starting or a call from being made.
 */

import { stateHook } from '../lib/state-hook.mjs'
import { DROP_IN_FILE } from '../lib/lock.mjs'

stateHook(DROP_IN_FILE)
