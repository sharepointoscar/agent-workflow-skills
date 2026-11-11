/**
 * A throwaway world for one test: a home directory, a harness home, real git
 * repositories and a place for transcripts. Nothing is mocked. The hook and the
 * command are run as the child processes Claude Code would start, with HOME and
 * HARNESS_HOME pointed inside the sandbox so the real home is never read or
 * written.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const RECEIPT_HOOK = join(PLUGIN_ROOT, 'hooks', 'receipt.mjs')
export const RECEIPT_COMMAND = join(PLUGIN_ROOT, 'scripts', 'show-receipt.mjs')

export function sandbox(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'harness-test-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const home = join(root, 'home')
  const harnessHome = join(root, 'harness-home')
  const projects = join(root, 'projects')
  const bin = join(root, 'bin')
  for (const d of [home, projects, bin]) mkdirSync(d, { recursive: true })

  // PATH keeps git and node reachable; `bin` comes first so a test can stand in
  // for `gh`. HOME is the sandbox, so no personal git config or hook applies.
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: home,
    HARNESS_HOME: harnessHome,
    GIT_CONFIG_NOSYSTEM: '1',
  }

  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

  return {
    root,
    home,
    harnessHome,
    projects,
    bin,
    env,
    git,

    /** A real repository with one commit on `main`, checked out on `branch`. */
    repo(name, branch) {
      const dir = join(root, name)
      mkdirSync(dir, { recursive: true })
      git(dir, 'init', '-q', '-b', 'main', '.')
      writeFileSync(join(dir, 'note.txt'), 'first\n')
      git(dir, 'add', 'note.txt')
      git(dir, '-c', 'user.name=Test Author', '-c', 'user.email=author@example.invalid', 'commit', '-q', '-m', 'chore: first commit')
      if (branch && branch !== 'main') git(dir, 'checkout', '-q', '-b', branch)
      return dir
    },

    /** One more commit on the current branch, so the accepted commit moves away from the rollback commit. */
    commit(dir, file = 'work.txt') {
      writeFileSync(join(dir, file), `${Date.now()}\n`)
      git(dir, 'add', file)
      git(dir, '-c', 'user.name=Test Author', '-c', 'user.email=author@example.invalid', 'commit', '-q', '-m', `feat: add ${file}`)
      return git(dir, 'rev-parse', 'HEAD')
    },

    /** A plain folder that is not a git repository. */
    folder(name) {
      const dir = join(root, name)
      mkdirSync(dir, { recursive: true })
      return dir
    },

    /** The global rules file the receipt records the version of. */
    writeRules(text) {
      mkdirSync(join(home, '.claude'), { recursive: true })
      writeFileSync(join(home, '.claude', 'CLAUDE.md'), text)
    },

    /** Run the receipt hook the way Claude Code does: payload on stdin, nothing else. */
    hook(payload, overrides = {}) {
      const input = typeof payload === 'string' ? payload : JSON.stringify(payload)
      return spawnSync(process.execPath, [RECEIPT_HOOK], { input, env: { ...env, ...overrides }, encoding: 'utf8', cwd: payload?.cwd && existsSync(payload.cwd) ? payload.cwd : root })
    },

    /** Run the receipt command in `cwd`. */
    command(cwd, args = [], overrides = {}) {
      return spawnSync(process.execPath, [RECEIPT_COMMAND, ...args], { env: { ...env, ...overrides }, encoding: 'utf8', cwd })
    },

    /** Every file under the harness home, as paths relative to it. */
    files() {
      const out = []
      const walk = (dir, rel) => {
        if (!existsSync(dir)) return
        for (const name of readdirSync(dir).sort()) {
          const full = join(dir, name)
          if (statSync(full).isDirectory()) walk(full, join(rel, name))
          else out.push(join(rel, name))
        }
      }
      walk(harnessHome, '')
      return out
    },

    receiptFiles() {
      return this.files().filter((f) => f.startsWith(`receipts/`))
    },

    readReceipt(relative) {
      return JSON.parse(readFileSync(join(harnessHome, relative), 'utf8'))
    },
  }
}

/** The payload Claude Code sends to a Stop hook (fields as seen live on 2.1.311). */
export function stopPayload({ sessionId, transcriptPath, cwd, lastMessage = 'finished', effort = 'medium' }) {
  return {
    session_id: sessionId,
    transcript_path: transcriptPath,
    cwd,
    prompt_id: 'prompt-under-test',
    permission_mode: 'bypassPermissions',
    effort: { level: effort },
    hook_event_name: 'Stop',
    stop_hook_active: false,
    last_assistant_message: lastMessage,
    background_tasks: [],
    session_crons: [],
  }
}

/** The payload Claude Code sends to a SubagentStop hook (fields as seen live on 2.1.311). */
export function subagentStopPayload({ sessionId, transcriptPath, agentTranscriptPath, cwd, agentId, agentType, lastMessage = 'done', effort = 'medium' }) {
  return {
    session_id: sessionId,
    transcript_path: transcriptPath,
    cwd,
    prompt_id: 'prompt-under-test',
    permission_mode: 'bypassPermissions',
    agent_id: agentId,
    agent_type: agentType,
    effort: { level: effort },
    hook_event_name: 'SubagentStop',
    stop_hook_active: false,
    agent_transcript_path: agentTranscriptPath,
    last_assistant_message: lastMessage,
    background_tasks: [],
    session_crons: [],
  }
}
