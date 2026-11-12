/**
 * #16 · [Task] Only a root-owned file can soften an approval gate: a person
 * who has set approval gates can rely on them, because nothing an agent runs
 * under their own account can switch a gate off or pass a faked copy of a
 * repository off as production-ready.
 *
 * The file itself: where it is, and when it counts. These tests call the
 * functions that find and check the file, handing them a path in a sandbox
 * and a reader that says who owns it, because a test cannot make a file that
 * root owns. Everything else is real: the files, their modes, the links.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { sep } from 'node:path'
import { ROOT_SETTINGS_FILE, rootSettingsFile } from '../lib/gates/root-settings.mjs'

test("the one file that can soften a gate is beside Claude Code's managed settings, outside the home folder: on macOS and Linux it has one fixed place, and on any other system there is none", () => {
  // The folders are the ones Claude Code's documentation gives for `managed-settings.json`.
  assert.equal(rootSettingsFile('darwin'), '/Library/Application Support/ClaudeCode/harness.json')
  assert.equal(rootSettingsFile('linux'), '/etc/claude-code/harness.json', 'Linux, and WSL, which is Linux to the hook')

  // Windows has no owner and mode to check, so it has no such file. No other system has a documented folder, and none is guessed.
  for (const platform of ['win32', 'freebsd', 'openbsd', 'sunos', 'aix', 'android', 'cygwin', '', undefined, null, 'constructor', '__proto__', 'toString']) {
    assert.equal(rootSettingsFile(platform), null, `no file on ${String(platform)}`)
  }

  assert.equal(ROOT_SETTINGS_FILE, rootSettingsFile(process.platform), 'the hook reads the place of the system it runs on')
  if (ROOT_SETTINGS_FILE !== null) {
    assert.ok(!ROOT_SETTINGS_FILE.startsWith(homedir() + sep), 'which is not under the home folder of the account the agent runs as')
  }
})
