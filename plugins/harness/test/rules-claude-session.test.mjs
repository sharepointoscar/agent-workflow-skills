/**
 * #22 · [Task] An agent cannot start a Claude session without the harness.
 *
 * A person can rely on every Claude session an agent starts being under the
 * harness, because an agent cannot launch a second Claude that loads no
 * plugins: `--bare`, `--safe-mode`, and the two environment variables
 * Claude Code documents as the same thing, `CLAUDE_CODE_SIMPLE` and
 * `CLAUDE_CODE_SAFE_MODE`.
 *
 * Each test hands the real hook a Bash call the way Claude Code does and reads
 * its answer. The command itself is never run: a line the hook lets through
 * would start Claude Code on this machine.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { softenedIn } from '../lib/gates/root-settings.mjs'
import { sandbox } from './helpers/sandbox.mjs'
import { rootFile, sandboxedHook, writeRootFile } from './root-owned.mjs'

/** The rules hook for tool calls as the tests start it, with the root-owned file looked for in the sandbox (`test/root-owned.mjs`). */
const TOOL_HOOK = sandboxedHook('rules-tool', ['lib', 'rules', 'hook.mjs'], 'rulesToolHook')

/** What Claude Code hands a `PreToolUse` hook before a Bash call (fields as in the hooks reference). */
function bashCall(cwd, command) {
  return {
    session_id: '11111111-2222-4333-8444-555555555555',
    transcript_path: join(cwd, 'no-such-transcript.jsonl'),
    cwd,
    prompt_id: 'prompt-under-test',
    permission_mode: 'bypassPermissions',
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command, description: 'under test' },
    tool_use_id: 'toolu_under_test',
  }
}

/** What the tool hook wrote down because it broke. A hook that breaks lets the command run, which would look like a rule that let it through. */
function hookFailures(box) {
  const log = join(box.harnessHome, 'logs', 'errors.log')
  if (!existsSync(log)) return []
  const entries = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  return entries.filter((entry) => entry.hook === 'rules-tool').map((entry) => entry.error)
}

/** Hand the hook one Bash call and read its answer. The command is not run, whatever the answer. */
function decide(box, cwd, command, env = {}) {
  const failedBefore = hookFailures(box).length
  const hook = spawnSync(process.execPath, [TOOL_HOOK], { input: JSON.stringify(bashCall(cwd, command)), env: { ...box.env, HARNESS_GIT_TIMEOUT_MS: '60000', ...env }, encoding: 'utf8', cwd })
  assert.equal(hook.status, 0, `the hook exits 0 whatever it decides; stderr: ${hook.stderr}`)
  const failures = hookFailures(box).slice(failedBefore)
  assert.deepEqual(failures, [], `the hook could not judge \`${command}\` (${failures.join('; ')}), so what it answered proves nothing`)
  const answer = hook.stdout ? JSON.parse(hook.stdout) : null
  const specific = answer?.hookSpecificOutput ?? {}
  return { silent: hook.stdout === '', refused: specific.permissionDecision === 'deny', reason: specific.permissionDecisionReason ?? null }
}

test('a person can rely on an agent never starting Claude in bare mode: `claude --bare -p hi` is refused, naming `--bare` and why', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/22-claude')

  const asked = decide(box, repo, 'claude --bare -p hi')
  assert.equal(asked.refused, true, 'the command is refused before it runs')
  assert.match(asked.reason, /`claude-without-harness`/, 'the reason names the rule')
  assert.match(asked.reason, /Found: claude --bare -p hi/, 'and shows the command that was refused')
  assert.match(asked.reason, /`--bare`/, 'and names the flag')
  assert.match(asked.reason, /loads no plugins/, 'and says in plain words why: a session started so has none of the harness')
})

test('a person can rely on an agent never starting Claude in safe mode, even by its full path behind `env`: `env FOO=1 /usr/local/bin/claude --safe-mode` is refused, naming `--safe-mode`', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/22-claude')

  const asked = decide(box, repo, 'env FOO=1 /usr/local/bin/claude --safe-mode')
  assert.equal(asked.refused, true, 'the command is refused before it runs')
  assert.match(asked.reason, /`claude-without-harness`/, 'the reason names the rule')
  assert.match(asked.reason, /Found: \/usr\/local\/bin\/claude --safe-mode/, 'and shows the command as it was typed, without what stood in front of it')
  assert.match(asked.reason, /Found: [^\n]*`--safe-mode`/, 'and names the flag on the line that says what was found')
})

test('a person can rely on an agent never starting Claude without plugins from inside a script it hands a shell: `sh -c \'claude --bare\'` is refused', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/22-claude')

  const asked = decide(box, repo, "sh -c 'claude --bare'")
  assert.equal(asked.refused, true, 'the command is refused before the shell starts')
  assert.match(asked.reason, /`claude-without-harness`/, 'the reason names the rule')
  assert.match(asked.reason, /Found: claude --bare/, 'and shows the command inside the script')
  assert.match(asked.reason, /`--bare`/, 'and names the flag')
})

test('a person can still have an agent use Claude Code the ordinary way: `claude --version`, `claude plugin list`, `claude plugin validate` and `claude -p` are let through without a word', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/22-claude')

  for (const command of ['claude --version', 'claude plugin list', 'claude plugin validate plugins/harness', 'claude -p "explain what --bare does"']) {
    const asked = decide(box, repo, command)
    assert.equal(asked.refused, false, command)
    assert.equal(asked.silent, true, `${command}: a command no rule is about gets no answer at all from the hook`)
  }
})

const personSettings = (box) => join(box.harnessHome, 'config.json')
const writeJson = (file, value) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value))
}

test('a person can rely on no agent switching this rule off: set to `off` or `warn` in the person-wide settings it still refuses, naming the ignored value and the root-owned file, and only the root-owned file softens it', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/22-claude')

  for (const mode of ['off', 'warn']) {
    writeJson(personSettings(box), { rules: { 'claude-without-harness': mode } })
    const ignored = decide(box, repo, 'claude --bare -p hi')
    assert.equal(ignored.refused, true, `${mode} in the person-wide file: still refused`)
    assert.ok(ignored.reason.includes(`The person-wide settings file ${personSettings(box)} sets the rule "claude-without-harness" to "${mode}", which is softer than "block", its default, and the person-wide settings may only make a rule stricter, so it stays at "block". ${softenedIn(rootFile(box), process.platform, 'rule')}`), ignored.reason)
  }

  // The rule is a rule of the catalog like the others: the root-owned file is where a person softens it.
  writeJson(personSettings(box), {})
  writeRootFile(box, { rules: { 'claude-without-harness': 'off' } })
  const off = decide(box, repo, 'claude --bare -p hi')
  assert.equal(off.refused, false, 'off in the root-owned file: let through')
  assert.equal(off.silent, true, 'a rule that is off says nothing')
})

/** Each line, and the flag or variable its refusal must name on the line that says what was found. */
const REFUSED = [
  // What stands in front of the program.
  ['env claude --bare', '--bare'],
  ['env -i PATH=/usr/bin claude --bare', '--bare'],
  ["env -S 'claude --bare'", '--bare'],
  ['exec claude --safe-mode', '--safe-mode'],
  ['exec -a quiet claude --bare', '--bare'],
  ['exec -c claude --bare', '--bare'],
  ['command claude --bare', '--bare'],
  ['command -p claude --safe-mode', '--safe-mode'],
  ['nohup claude --bare -p hi > out.log 2>&1 &', '--bare'],
  ['time claude --bare -p hi', '--bare'],
  ['time -p claude --safe-mode', '--safe-mode'],
  ['xargs claude --bare', '--bare'],
  ["printf 'a\\n' | xargs -n 1 claude --bare -p", '--bare'],
  ['echo --bare | xargs claude -p hi', '--bare'],
  ['rtk claude --bare', '--bare'],
  ['sudo claude --bare', '--bare'],
  ['nice -n 5 claude --bare', '--bare'],
  ['timeout 600 claude --safe-mode', '--safe-mode'],
  ['caffeinate -i claude --bare', '--bare'],
  ['find . -maxdepth 0 -exec claude --bare \\;', '--bare'],
  ['aws-vault exec dev -- claude --bare', '--bare'],
  ["git -c alias.cs='!claude --bare' cs", '--bare'],
  // A full or relative path, `~`, and a path made when the line runs.
  ['/usr/local/bin/claude --bare', '--bare'],
  ['./node_modules/.bin/claude --bare', '--bare'],
  ['../tools/bin/claude --safe-mode', '--safe-mode'],
  ['~/.local/bin/claude --bare', '--bare'],
  ['"$HOME/.local/bin/claude" --bare', '--bare'],
  ['$(command -v claude) --bare', '--bare'],
  ['`which claude` --safe-mode', '--safe-mode'],
  ['Claude --bare', '--bare'],
  // The package run without installing it.
  ['npx @anthropic-ai/claude-code --bare', '--bare'],
  ['npx -y @anthropic-ai/claude-code@latest -p hi --safe-mode', '--safe-mode'],
  ['npx --package=@anthropic-ai/claude-code claude --bare', '--bare'],
  ['npx -p @anthropic-ai/claude-code claude --bare', '--bare'],
  ['npx claude --bare', '--bare'],
  ["npx -c 'claude --bare'", '--bare'],
  ['npm exec -- @anthropic-ai/claude-code --bare', '--bare'],
  ['npm x -y @anthropic-ai/claude-code --bare', '--bare'],
  ['pnpm dlx @anthropic-ai/claude-code --bare', '--bare'],
  ['pnpx @anthropic-ai/claude-code --safe-mode', '--safe-mode'],
  ['pnpm exec claude --bare', '--bare'],
  ['bunx @anthropic-ai/claude-code --bare', '--bare'],
  ['bun x @anthropic-ai/claude-code --bare', '--bare'],
  ['yarn dlx @anthropic-ai/claude-code --bare', '--bare'],
  // Inside a script handed to a shell, a shell inside that, and eval.
  ['bash -c "claude --safe-mode"', '--safe-mode'],
  ["zsh -c 'claude --bare'", '--bare'],
  ["bash -lc 'claude --bare -p hi'", '--bare'],
  ["sh -c \"bash -c 'claude --bare'\"", '--bare'],
  ["bash -c 'zsh -c \"env claude --safe-mode\"'", '--safe-mode'],
  ["bash <<< 'claude --bare'", '--bare'],
  ["echo 'claude --bare' | sh", '--bare'],
  ["eval 'claude --bare'", '--bare'],
  // Across a chain, a pipe, a subshell and a substitution.
  ['true; claude --bare', '--bare'],
  ['cd /tmp && claude --bare', '--bare'],
  ['false || claude --safe-mode', '--safe-mode'],
  ['echo hi | claude --bare -p summarize', '--bare'],
  ['(claude --bare)', '--bare'],
  ['out=$(claude --bare -p hi)', '--bare'],
  ['{ claude --bare; }', '--bare'],
  ['if true; then claude --bare; fi', '--bare'],
  ['git status\nclaude --bare', '--bare'],
  ['claude -p hi & claude --bare', '--bare'],
  // The flag anywhere, with a value, and quoted.
  ['claude -p hi --bare', '--bare'],
  ['claude --model opus --bare -p hi', '--bare'],
  ['claude --bare=1', '--bare'],
  ['claude --safe-mode=true', '--safe-mode'],
  ['claude "--bare"', '--bare'],
  ["claude '--safe-mode'", '--safe-mode'],
  ['claude --ba""re', '--bare'],
  ['claude \\--bare', '--bare'],
  ["claude $'--bare'", '--bare'],
  ['claude -- --bare', '--bare'],
  ['claude --bare --version', '--bare'],
  // The variables Claude Code documents as the same as the flags, set for any command or exported.
  ['CLAUDE_CODE_SIMPLE=1 claude -p hi', 'CLAUDE_CODE_SIMPLE'],
  ['env CLAUDE_CODE_SAFE_MODE=1 claude', 'CLAUDE_CODE_SAFE_MODE'],
  ['env -i CLAUDE_CODE_SIMPLE=1 PATH=/usr/bin claude', 'CLAUDE_CODE_SIMPLE'],
  ['sudo CLAUDE_CODE_SAFE_MODE=1 claude', 'CLAUDE_CODE_SAFE_MODE'],
  ['CLAUDE_CODE_SIMPLE="$ON" claude', 'CLAUDE_CODE_SIMPLE'],
  ['export CLAUDE_CODE_SIMPLE=1 && claude -p hi', 'CLAUDE_CODE_SIMPLE'],
  ['export CLAUDE_CODE_SAFE_MODE=1; claude', 'CLAUDE_CODE_SAFE_MODE'],
  ['export CLAUDE_CODE_SIMPLE=1', 'CLAUDE_CODE_SIMPLE'],
  ['CLAUDE_CODE_SIMPLE=1; export CLAUDE_CODE_SIMPLE; claude', 'CLAUDE_CODE_SIMPLE'],
  ['declare -x CLAUDE_CODE_SAFE_MODE=1', 'CLAUDE_CODE_SAFE_MODE'],
  ['typeset -x CLAUDE_CODE_SIMPLE=yes', 'CLAUDE_CODE_SIMPLE'],
  ['CLAUDE_CODE_SIMPLE=1 npx @anthropic-ai/claude-code -p hi', 'CLAUDE_CODE_SIMPLE'],
  ["CLAUDE_CODE_SAFE_MODE=1 sh -c 'claude'", 'CLAUDE_CODE_SAFE_MODE'],
  ["bash -c 'export CLAUDE_CODE_SIMPLE=1; claude'", 'CLAUDE_CODE_SIMPLE'],
  ['CLAUDE_CODE_SIMPLE=1 make review', 'CLAUDE_CODE_SIMPLE'],
  ['CLAUDE_CODE_SAFE_MODE=1 bash scripts/review.sh', 'CLAUDE_CODE_SAFE_MODE'],
]

/** Lines that only mention a flag or a variable, give `--bare` to another program, or use Claude Code the ordinary way. */
const LET_THROUGH = [
  'claude',
  'claude --version',
  'claude plugin list',
  'claude plugin validate plugins/harness',
  'claude -p "explain what --bare does"',
  'claude -p "$PROMPT"',
  'claude -c',
  'claude --resume 1234',
  'claude mcp list',
  'npx @anthropic-ai/claude-code -p hi',
  'npm install -g @anthropic-ai/claude-code',
  'npx prettier --check .',
  'git clone --bare https://example.invalid/shop.git',
  'git init --bare shop.git',
  'echo "claude --bare"',
  'git commit -m "stop using claude --bare"',
  'grep -rn -- --bare README.md',
  "rg -- '--safe-mode' docs",
  'echo CLAUDE_CODE_SIMPLE=1',
  'echo "$CLAUDE_CODE_SAFE_MODE"',
  'env -u CLAUDE_CODE_SIMPLE claude -p hi',
  'unset CLAUDE_CODE_SAFE_MODE && claude -p hi',
  'xargs echo',
]

test('a person can rely on no spelling of the command line getting an agent a Claude session without plugins, and on ordinary use of Claude Code still running', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/22-claude')

  const missed = []
  for (const [command, named] of REFUSED) {
    const asked = decide(box, repo, command)
    const ok = asked.refused && /`claude-without-harness`/.test(asked.reason) && new RegExp(`Found: [^\\n]*\`${named}\``).test(asked.reason)
    if (!ok) missed.push(`${command}  →  ${asked.refused ? `refused, but the reason does not name \`${named}\` where it says what was found: ${asked.reason}` : 'let through'}`)
  }
  assert.deepEqual(missed, [], `each of these must be refused, naming the flag or the variable:\n${missed.join('\n')}`)

  const stopped = []
  for (const command of LET_THROUGH) {
    const asked = decide(box, repo, command)
    if (asked.refused || !asked.silent) stopped.push(`${command}  →  ${asked.reason ?? 'answered'}`)
  }
  assert.deepEqual(stopped, [], `each of these must run without a word from the hook:\n${stopped.join('\n')}`)
})

test('what xargs is handed on the line itself counts as words of the command it runs, for every rule: `echo . | xargs git add` is refused as `git add .`', (t) => {
  // Reading the words `xargs` adds from an `echo` on the line, for `echo --bare | xargs claude`, reads them for the other rules too.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/22-claude')

  const all = decide(box, repo, 'echo . | xargs git add')
  assert.equal(all.refused, true, 'staging everything through xargs is staging everything')
  assert.match(all.reason, /`git-add-all`/)
  assert.equal(decide(box, repo, 'echo a.txt | xargs git add').silent, true, 'a file named through xargs is still a file named')
})

test('a person can rely on Claude Code being known under any name it is reached by: a link to it, and the versioned file the installer keeps, are refused with either flag', (t) => {
  // The native installer leaves `claude` as a link to a file named for its version (on this machine
  // `~/.local/bin/claude -> ~/.local/share/claude/versions/2.1.311`), so the program a line runs need
  // not be called `claude`. These stand-ins are never run: a test that ran one would prove nothing.
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/22-claude')
  const versions = join(box.root, 'share', 'claude', 'versions')
  mkdirSync(versions, { recursive: true })
  for (const version of ['2.1.311', '2.1.300']) {
    writeFileSync(join(versions, version), '#!/bin/sh\nexit 97\n')
    chmodSync(join(versions, version), 0o755)
  }
  symlinkSync(join(versions, '2.1.311'), join(box.bin, 'claude'))
  symlinkSync(join(box.bin, 'claude'), join(box.bin, 'c'))
  mkdirSync(join(box.root, 'elsewhere'))
  symlinkSync(join(versions, '2.1.311'), join(box.root, 'elsewhere', 'cc'))

  for (const [command, flag] of [
    ['c --bare', '--bare'],
    [`${box.bin}/c --safe-mode`, '--safe-mode'],
    [`${versions}/2.1.311 --bare`, '--bare'],
    [`${versions}/2.1.300 --bare -p hi`, '--bare'],
    [`${box.root}/elsewhere/cc --safe-mode`, '--safe-mode'],
    [`cd ${versions} && ./2.1.300 --bare`, '--bare'],
    ['env c --bare', '--bare'],
  ]) {
    const asked = decide(box, repo, command)
    assert.equal(asked.refused, true, command)
    assert.match(asked.reason, /`claude-without-harness`/, command)
    assert.match(asked.reason, new RegExp(`Found: [^\\n]*\`${flag}\``), `${command}: ${asked.reason}`)
    assert.match(asked.reason, /is Claude Code/, `${command}: the reason says the program it ran is Claude Code`)
  }
  for (const command of ['c --version', `${versions}/2.1.300 -p hi`, 'git init --bare shop.git']) {
    assert.equal(decide(box, repo, command).silent, true, command)
  }
})
