/**
 * A throwaway world for one test: a home directory, a harness home, real git
 * repositories and a place for transcripts. Nothing is mocked. The hook and the
 * command are run as the child processes Claude Code would start, with HOME and
 * HARNESS_HOME pointed inside the sandbox so the real home is never read or
 * written, and TMPDIR so that nothing is left in the system temp folder.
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
  // Not `tmp` or `temp`: tests that need a temp folder of their own make those in the sandbox.
  const temp = join(root, 'tmp-of-child-processes')
  for (const d of [home, projects, bin, temp]) mkdirSync(d, { recursive: true })

  // PATH keeps git and node reachable; `bin` comes first so a test can stand in
  // for `gh`. HOME is the sandbox, so no personal git config or hook applies.
  // TMPDIR is in the sandbox too: what a child process writes to its temp
  // folder goes when the sandbox does, and nothing is left in the system one.
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: home,
    HARNESS_HOME: harnessHome,
    TMPDIR: temp,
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
      git(dir, 'config', 'user.name', 'Test Author')
      git(dir, 'config', 'user.email', 'author@example.invalid')
      writeFileSync(join(dir, 'note.txt'), 'first\n')
      git(dir, 'add', 'note.txt')
      git(dir, 'commit', '-q', '-m', 'chore: first commit')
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

    /**
     * Put a stand-in for the GitHub CLI first on PATH. It answers
     * `gh issue view` with `issue` (or fails when `issue` is null), accepts
     * `gh issue comment` unless `failComment`, and records every call so a
     * test can say exactly what GitHub was asked. The tests may not talk to
     * GitHub, and must be able to prove that nothing was posted.
     *
     * It keeps the issue's comments the way GitHub does: `comments` are the
     * ones already there, `gh issue comment` adds one written by the viewer,
     * `gh issue view --json comments` lists them (unless `failComments`), and
     * `gh api --method PATCH repos/{owner}/{repo}/issues/comments/<id>`
     * replaces the body of one (unless `failEdit`). `ghComments()` reads them.
     */
    fakeGh({ issue = null, failComment = false, comments = [], failComments = false, failEdit = false } = {}) {
      writeFileSync(join(bin, 'gh-config.json'), JSON.stringify({ issue, failComment, failComments, failEdit }))
      writeFileSync(join(bin, 'gh-comments.json'), JSON.stringify(comments))
      writeFileSync(
        join(bin, 'gh'),
        `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
let stdin = ''
try { stdin = fs.readFileSync(0, 'utf8') } catch {}
fs.appendFileSync(path.join(__dirname, 'gh-calls.jsonl'), JSON.stringify({ args, stdin, cwd: process.cwd() }) + '\\n')
const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'gh-config.json'), 'utf8'))
const store = path.join(__dirname, 'gh-comments.json')
const comments = JSON.parse(fs.readFileSync(store, 'utf8'))
const refuse = (message) => { console.error(message); process.exit(1) }
if (args[0] === 'issue' && args[1] === 'view') {
  if (!config.issue) refuse('GraphQL: Could not resolve to an Issue')
  const fields = (args[args.indexOf('--json') + 1] || '').split(',')
  if (!fields.includes('comments')) console.log(JSON.stringify(config.issue))
  else if (config.failComments) refuse('GraphQL: Could not resolve the comments')
  else console.log(JSON.stringify({ ...config.issue, comments }))
} else if (args[0] === 'issue' && args[1] === 'comment') {
  if (config.failComment) refuse('HTTP 403: Resource not accessible')
  const number = comments.length + 1
  const url = 'https://github.com/example/shop/issues/' + args[2] + '#issuecomment-' + number
  comments.push({ id: 'IC_stand_in_' + number, url, body: stdin, viewerDidAuthor: true, author: { login: 'the-viewer' } })
  fs.writeFileSync(store, JSON.stringify(comments))
  console.log(url)
} else if (args[0] === 'api' && args.includes('PATCH')) {
  if (config.failEdit) refuse('gh: Not Found (HTTP 404)')
  const edited = /^repos\\/\\{owner\\}\\/\\{repo\\}\\/issues\\/comments\\/(\\d+)$/.exec(args.find((arg) => arg.startsWith('repos/')) || '')
  const comment = edited && comments.find((c) => c.url.endsWith('#issuecomment-' + edited[1]))
  if (!comment) refuse('gh: Not Found (HTTP 404)')
  comment.body = JSON.parse(stdin).body
  fs.writeFileSync(store, JSON.stringify(comments))
  console.log(JSON.stringify({ html_url: comment.url }))
} else {
  console.error('unexpected gh call: ' + args.join(' '))
  process.exit(2)
}
`,
        { mode: 0o755 },
      )
    },

    /** The comments on the issue as the stand-in `gh` holds them now. */
    ghComments() {
      return JSON.parse(readFileSync(join(bin, 'gh-comments.json'), 'utf8'))
    },

    /**
     * Make git slow from here on: put a wrapper first on PATH that waits
     * `delayMs` and then runs the real git with the same arguments. Git still
     * gives its real answer, only late, which is what a stalled machine looks
     * like to the hook. Call it after the repository is set up.
     */
    slowGit(delayMs) {
      const realGit = process.env.PATH.split(':').map((dir) => join(dir, 'git')).find((candidate) => existsSync(candidate))
      writeFileSync(
        join(bin, 'git'),
        `#!/usr/bin/env node
const { spawnSync } = require('node:child_process')
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${Number(delayMs)})
const run = spawnSync(${JSON.stringify(realGit)}, process.argv.slice(2), { stdio: 'inherit' })
process.exit(run.status ?? 1)
`,
        { mode: 0o755 },
      )
    },

    /** Every call made to the stand-in `gh`, in order. */
    ghCalls() {
      const log = join(bin, 'gh-calls.jsonl')
      return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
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
