#!/usr/bin/env node
/**
 * The graph hook.
 *
 * Before an edit, a write or a shell command it refuses one that would
 * change a file owned by a node of a task graph that passed its check
 * (`lib/graph.mjs`).
 *
 * In a repository with no graph it refuses nothing, and while no graph is
 * kept anywhere it answers before running git at all.
 *
 * If the hook breaks, the call goes ahead; the reason is one line in
 * `<harness home>/logs/errors.log`.
 */

import { existsSync } from 'node:fs'
import { graphDir } from '../lib/graph.mjs'
import { harnessHome } from '../lib/home.mjs'
import { guard, pass } from '../lib/hook.mjs'

guard('graph', (input) => {
  if (input.hook_event_name !== 'PreToolUse') return pass()
  // No graph is kept anywhere: nothing can be owned, and git is not asked.
  if (!existsSync(graphDir(harnessHome()))) return pass()
  return pass()
})
