/**
 * #11 · [Task] Merge, close, destroy and pull requests wait for approval; pushes to main are refused.
 *
 * How the gates read a Bash command line: every program it would start, the
 * directory each would run in and the variables typed in front of it. A gate
 * can only hold what this finds, and must leave alone a line that merely
 * mentions a command, so both are pinned here before any gate is written.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { commands } from '../lib/gates/commands.mjs'

const CWD = '/work/shop'
/** What a line would start, as `program arg arg`, one string per command. */
const started = (line, cwd = CWD) => commands(line, cwd).map((command) => [command.program, ...command.args.map((arg) => arg.text)].join(' '))
const only = (line, cwd = CWD) => {
  const found = commands(line, cwd)
  assert.equal(found.length, 1, `${line} starts one program, found ${JSON.stringify(started(line, cwd))}`)
  return found[0]
}

test('a program is found wherever it sits on the line: after cd, in a chain, behind rtk or env, inside bash -c, a substitution or a subshell', () => {
  const wrapped = [
    'terraform destroy',
    'cd infra && terraform destroy',
    'terraform plan; terraform destroy',
    'terraform plan\nterraform destroy',
    'terraform plan | tee plan.txt && terraform destroy',
    'rtk terraform destroy',
    'rtk proxy terraform destroy',
    'env TF_LOG=debug terraform destroy',
    'TF_LOG=debug terraform destroy',
    'command terraform destroy',
    'time terraform destroy',
    'nohup terraform destroy &',
    '/opt/homebrew/bin/terraform destroy',
    'bash -c "terraform destroy"',
    "sh -lc 'cd infra && terraform destroy'",
    'echo "$(terraform destroy)"',
    'echo `terraform destroy`',
    '(cd infra && terraform destroy)',
    'if true; then terraform destroy; fi',
    'eval "terraform destroy"',
    'terraform destroy 2>&1 | tail -5',
    'terraform destroy > out.log 2>&1',
  ]
  for (const line of wrapped) assert.ok(started(line).includes('terraform destroy'), `${line} → ${JSON.stringify(started(line))}`)
})

test('text that only mentions a command is not a command: an echo, a commit message, a here-document, a comment, a search', () => {
  const mentions = [
    'echo "terraform destroy"',
    'echo terraform destroy',
    'git commit -m "docs: when terraform destroy is held"',
    ["cat <<'EOF' > notes.md", 'terraform destroy is held for approval.', 'kubectl delete namespace too.', 'EOF'].join('\n'),
    'ls # then terraform destroy',
    'grep -rn "terraform destroy" .',
    'which terraform',
    'command -v terraform',
  ]
  for (const line of mentions) {
    const programs = commands(line, CWD).map((command) => command.program)
    assert.ok(!programs.includes('terraform'), `${line} → ${JSON.stringify(started(line))}`)
    assert.ok(!programs.includes('kubectl'), line)
  }
})

test('each command is placed in the directory it would run in, and a directory the line does not spell out is said to be unread', () => {
  assert.equal(only('terraform destroy').dir, CWD)
  assert.equal(commands('cd infra && terraform destroy', CWD)[0].dir, join(CWD, 'infra'))
  assert.equal(commands('cd /srv/live && terraform destroy', CWD)[0].dir, '/srv/live')
  assert.equal(commands('cd ~/live && terraform destroy', CWD)[0].dir, join(homedir(), 'live'))

  const [inside, after] = commands('(cd infra && terraform plan) && terraform destroy', CWD)
  assert.equal(inside.dir, join(CWD, 'infra'))
  assert.equal(after.dir, CWD, 'a cd inside a subshell does not move the commands after it')

  const moved = commands('cd "$WORKTREE" && terraform destroy', CWD)[0]
  assert.equal(moved.dirRead, false, 'the directory is made when the line runs')
  assert.equal(moved.dir, CWD, 'so the last place that could be read is kept')
  assert.equal(only('terraform destroy').dirRead, true)
})

test('the variables typed in front of a command are kept with it, with whether each value could be read', () => {
  const direct = only('GH_HOST=github.example.com gh project item-edit --id I')
  assert.equal(direct.program, 'gh')
  assert.equal(direct.env.get('GH_HOST').text, 'github.example.com')
  assert.equal(direct.env.get('GH_HOST').exact, true)

  const viaEnv = only('env -u PAGER GH_HOST=github.example.com A=b rtk gh issue close 1')
  assert.equal(viaEnv.env.get('GH_HOST').text, 'github.example.com')
  assert.equal(viaEnv.env.get('A').text, 'b')
  assert.deepEqual(viaEnv.args.map((arg) => arg.text), ['issue', 'close', '1'])

  assert.equal(only('GH_HOST="$HOST" gh issue close 1').env.get('GH_HOST').exact, false, 'a value made when the line runs is marked as not read')
  assert.equal(only('gh issue close 1').env.size, 0)
})

test('a script handed to a shell is the program that runs: `bash scripts/deploy.sh prod` starts `scripts/deploy.sh`', () => {
  for (const line of ['bash scripts/deploy.sh prod', 'sh scripts/deploy.sh prod', 'bash -x scripts/deploy.sh prod', 'bash -o pipefail scripts/deploy.sh prod', 'source scripts/deploy.sh prod', '. scripts/deploy.sh prod', 'scripts/deploy.sh prod']) {
    const command = only(line)
    assert.equal(command.words[0].text, 'scripts/deploy.sh', line)
    assert.equal(command.program, 'deploy.sh', line)
    assert.deepEqual(command.args.map((arg) => arg.text), ['prod'], line)
  }
})

test('the command is quoted back as it was typed, and a program named only when the line runs is not reported', () => {
  assert.equal(only('rtk  gh pr merge 12   --merge').shown, 'gh pr merge 12 --merge', 'what stood in front of the program is left out, and spacing is tidied')
  assert.equal(only("gh pr create --title 'feat: gates'").shown, "gh pr create --title 'feat: gates'", 'quoting is shown as typed')
  assert.deepEqual(started('"$TOOL" destroy'), [], 'nothing can be said about a program a variable names')
  assert.deepEqual(started('bash "$SCRIPT"'), [])
  assert.deepEqual(started(''), [])
  assert.deepEqual(started('echo "unclosed'), ['echo unclosed'], 'a line that cannot be made sense of is read as far as it goes, never thrown on')
})
