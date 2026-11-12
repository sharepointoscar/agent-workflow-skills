/**
 * The one settings file an agent cannot write.
 *
 * Every other file the gates read belongs to the account the agent runs as,
 * so a hook that reads command lines can never close every way of rewriting
 * it. What can soften a gate, and what pins a repository's production remote
 * and branch, is therefore read from a file that account has no way to
 * change: `harness.json` in the folder Claude Code keeps its managed settings
 * in, owned by root.
 *
 * The folder is the one Claude Code's documentation gives for
 * `managed-settings.json` (https://code.claude.com/docs/en/managed-settings,
 * "Place the file on each machine"):
 *
 *   macOS            /Library/Application Support/ClaudeCode/
 *   Linux and WSL    /etc/claude-code/
 *
 * Windows has a folder too, `C:\Program Files\ClaudeCode\`, and no owner or
 * mode the hook can check, so no file is read there. A system the
 * documentation does not name has no folder, and none is guessed.
 *
 * The place is fixed. No environment variable, argument or settings key
 * moves it, because an agent can set all three: the hook hands
 * `ROOT_SETTINGS_FILE` to what reads it, and the functions here take the path
 * as a parameter only so that a test can point them at a sandbox.
 */

/** Where Claude Code keeps managed settings, by `process.platform`. */
const MANAGED_SETTINGS_FOLDER = new Map([
  ['darwin', '/Library/Application Support/ClaudeCode'],
  ['linux', '/etc/claude-code'],
])
const FILE_NAME = 'harness.json'

/** The root-owned settings file on `platform`, or `null` where there is none. */
export function rootSettingsFile(platform) {
  const folder = MANAGED_SETTINGS_FOLDER.get(platform)
  return folder ? `${folder}/${FILE_NAME}` : null
}

/** The root-owned settings file on this system, or `null`. This is the path the gates hook reads. */
export const ROOT_SETTINGS_FILE = rootSettingsFile(process.platform)
