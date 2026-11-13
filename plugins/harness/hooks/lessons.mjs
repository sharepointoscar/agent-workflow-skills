#!/usr/bin/env node
/**
 * The lessons hook (`lib/lesson-hook.mjs`).
 *
 * Before a call of a lessons tool it leaves the server a ticket for the call,
 * and holds for a person a lesson that would be guidance only and the result
 * of a baseline comparison. Before a shell command or a file tool it refuses
 * one that would write where the lessons are kept.
 *
 * If the hook breaks, the call proceeds with no ticket and the server does
 * nothing for it; the reason is one line in `<harness home>/logs/errors.log`.
 */

import { lessonsHook } from '../lib/lesson-hook.mjs'

lessonsHook()
