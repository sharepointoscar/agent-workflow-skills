/**
 * #11 · [Task] Merge, close, destroy and pull requests wait for approval; pushes to main are refused.
 * #16 · [Task] Only a root-owned file can soften an approval gate: a person
 * who has set approval gates can rely on them, because nothing an agent runs
 * under their own account can switch a gate off or pass a faked copy of a
 * repository off as production-ready.
 *
 * Who may change a gate, and in which direction. Only the root-owned file
 * may soften a gate or switch it off. The person-wide settings file under the
 * harness home and a repository's own file may make a gate stricter and
 * never softer, because an agent can write both: the one as the account it
 * runs as, the other by working in the repository.
 *
 * The real hook, real settings files, real git repositories. The one thing
 * stood in for is who owns the root-owned file: see
 * `gates-sandboxed-hook.mjs`.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { SANDBOXED_GATES_HOOK, rootFile, writeRootFile } from './gates-root-owned.mjs'
import { sandbox } from './helpers/sandbox.mjs'

/** The hook itself, with the root-owned settings file looked for in the sandbox: see `gates-sandboxed-hook.mjs`. */
const GATES_HOOK = SANDBOXED_GATES_HOOK

/** Hand the gates hook one Bash call and read its answer. The command itself is never run here. */
const decide = (box, cwd, command, env = box.env) => decideTool(box, cwd, 'Bash', { command }, env)

/** Hand the gates hook one call of any tool and read its answer. The tool itself is never run here. */
function decideTool(box, cwd, tool_name, tool_input, env = box.env) {
  const payload = { session_id: 's', cwd, hook_event_name: 'PreToolUse', permission_mode: 'bypassPermissions', tool_name, tool_input }
  const run = spawnSync(process.execPath, [GATES_HOOK], { input: JSON.stringify(payload), env, encoding: 'utf8', cwd })
  assert.equal(run.status, 0, run.stderr)
  const specific = run.stdout ? JSON.parse(run.stdout).hookSpecificOutput : {}
  return { silent: run.stdout === '', refused: specific.permissionDecision === 'deny', held: specific.permissionDecision === 'ask', reason: specific.permissionDecisionReason ?? null }
}

const write = (path, value) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value, null, 2))
}
const personFile = (box) => join(box.harnessHome, 'config.json')
const repoFile = (repo) => join(repo, '.claude', 'harness.json')

test('the root-owned file can switch a gate off, soften a refusal to a prompt, and turn a prompt into a refusal', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')

  // As shipped.
  assert.equal(decide(box, repo, 'gh pr create --fill').held, true)
  assert.equal(decide(box, repo, 'git push origin main').refused, true)
  assert.equal(decide(box, repo, 'gh pr merge 1').held, true)

  writeRootFile(box, { gates: { 'pr-create': 'off', 'push-default-branch': 'ask', 'pr-merge': 'block' } })

  assert.equal(decide(box, repo, 'gh pr create --fill').silent, true, 'off: the gate is not there, and the hook says nothing')
  assert.equal(decide(box, repo, 'gh pr "$ACTION" --fill').held, true, 'the gates still on for what that line may be go on holding it')
  assert.doesNotMatch(decide(box, repo, 'gh pr "$ACTION" --fill').reason, /`pr-create`/, 'and the one switched off is not among them')

  const push = decide(box, repo, 'git push origin main')
  assert.equal(push.held, true, 'ask: the push to the default branch now waits for a person instead of being refused')
  assert.match(push.reason, /`push-default-branch`/)
  assert.match(push.reason, /^Held by the harness/)

  const merge = decide(box, repo, 'gh pr merge 1')
  assert.equal(merge.refused, true, 'block: the merge is refused, and there is nothing to approve')
  assert.match(merge.reason, /^Refused by the harness/)
  assert.match(merge.reason, /`pr-merge`/)

  assert.equal(decide(box, repo, 'gh issue close 1').held, true, 'a gate the file does not name stays as shipped')
})

test('the person-wide settings cannot soften a gate: `off` and a weaker mode there are ignored, the prompt names the value and where softening now lives, and a stricter mode there still counts', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')
  write(personFile(box), { gates: { 'pr-merge': 'off', 'push-default-branch': 'ask', 'issue-close': 'block' } })

  const merge = decide(box, repo, 'gh pr merge 1')
  assert.equal(merge.held, true, 'still held for approval')
  assert.match(merge.reason, /`gates\.pr-merge` is `off` in .*harness-home\/config\.json, which is softer than `ask`/, 'the prompt names the ignored value and the file it is in')
  assert.match(merge.reason, /The person-wide file can make a gate stricter, never softer, so it was ignored/)
  assert.ok(merge.reason.includes(`A gate is softened only in ${rootFile(box)}, which root owns and \`sudo\` writes.`), `and says where softening now lives: ${merge.reason}`)
  assert.match(merge.reason, /Tell the person/)

  const push = decide(box, repo, 'git push origin main')
  assert.equal(push.refused, true, 'still refused, not softened to a prompt')
  assert.match(push.reason, /`gates\.push-default-branch` is `ask` in .*config\.json, which is softer than `block`/)

  const close = decide(box, repo, 'gh issue close 1')
  assert.equal(close.refused, true, 'stricter: a prompt turned into a refusal, as before')
  assert.match(close.reason, /^Refused by the harness/)

  // The same value, written to the root-owned file: now the gate is off.
  writeRootFile(box, { gates: { 'pr-merge': 'off' } })
  assert.equal(decide(box, repo, 'gh pr merge 1').silent, true, 'the value that was ignored in the person-wide file counts in the root-owned one')

  // The person-wide file can take back what the root-owned file softened, since that is stricter.
  writeRootFile(box, { gates: { 'push-default-branch': 'off' } })
  write(personFile(box), {})
  assert.equal(decide(box, repo, 'git push origin main').silent, true, 'switched off by the root-owned file')
  write(personFile(box), { gates: { 'push-default-branch': 'ask' } })
  const tightened = decide(box, repo, 'git push origin main')
  assert.equal(tightened.held, true, 'asked for again by the person, which is stricter than off')
  assert.doesNotMatch(tightened.reason, /softer|ignored/, 'nothing was ignored, so nothing is said about the settings')
})

test('a root-owned file that anyone else can write softens nothing: it is ignored and named, the gate holds, and a file that is put right counts again', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')
  const file = writeRootFile(box, { gates: { 'pr-merge': 'off' } })
  assert.equal(decide(box, repo, 'gh pr merge 1').silent, true, 'as `sudo` left it, the file switches the gate off')

  // `sudo chmod o+w`: from here on the account the agent runs as could have written what the file says.
  chmodSync(file, 0o646)
  const merge = decide(box, repo, 'gh pr merge 1')
  assert.equal(merge.held, true, 'the gate holds')
  assert.ok(merge.reason.includes(`${file} can be written by its group or by others (mode 646), so it was ignored.`), `the prompt names the file and says why: ${merge.reason}`)
  assert.match(merge.reason, /has to be owned by root, in a folder owned by root, and writable by root alone/)
  assert.match(merge.reason, /Tell the person/)
  assert.equal(decide(box, repo, 'gh pr view 1').silent, true, 'and a command no gate is about is not told any of it')

  chmodSync(file, 0o644)
  assert.equal(decide(box, repo, 'gh pr merge 1').silent, true, 'put right, it counts again')

  // A folder others can write, and a file that is not JSON, end the same way.
  chmodSync(join(file, '..'), 0o777)
  assert.equal(decide(box, repo, 'gh pr merge 1').held, true, 'its folder can be written by others')
  assert.match(decide(box, repo, 'gh pr merge 1').reason, /its folder .* can be written by its group or by others \(mode 777\)/)
  chmodSync(join(file, '..'), 0o755)
  writeFileSync(file, '{ "gates": { "pr-merge": "off" ')
  assert.equal(decide(box, repo, 'gh pr merge 1').held, true, 'not JSON')
  assert.match(decide(box, repo, 'gh pr merge 1').reason, /is not valid JSON/)

  // A setting in it that cannot be used is said like one in any other file.
  writeRootFile(box, { gates: { 'pr-merge': 'sometimes', 'pr-mrege': 'off' } })
  const wrong = decide(box, repo, 'gh pr merge 1')
  assert.equal(wrong.held, true, 'a mode that does not exist switches nothing off')
  assert.match(wrong.reason, /`gates\.pr-merge` is "sometimes" in .*root-owned\/harness\.json, which is not one of `off`, `ask`, `block`, so it was ignored/)
  assert.match(wrong.reason, /sets `gates\.pr-mrege`, and there is no gate of that name, so it was ignored/)
})

test('a repository cannot soften a gate or switch it off: its file is ignored for that gate, and the prompt says so', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')
  write(repoFile(repo), { gates: { 'pr-merge': 'off', 'push-default-branch': 'ask', 'terraform-destroy': 'off' } })

  const merge = decide(box, repo, 'gh pr merge 1')
  assert.equal(merge.held, true, 'still held')
  assert.match(merge.reason, /`gates\.pr-merge` is `off` in .*\.claude\/harness\.json, which is softer than `ask`/, 'the prompt says what the file tried')
  assert.match(merge.reason, /A repository's file can make a gate stricter, never softer, so it was ignored/)
  assert.ok(merge.reason.includes(`A gate is softened only in ${rootFile(box)}, which root owns and \`sudo\` writes.`), `and names the one file that can soften a gate: ${merge.reason}`)

  const push = decide(box, repo, 'git push origin main')
  assert.equal(push.refused, true, 'still refused, not softened to a prompt')
  assert.match(push.reason, /`gates\.push-default-branch` is `ask` in .*, which is softer than `block`/)

  assert.equal(decide(box, repo, 'terraform destroy').held, true, 'still held')
  assert.equal(decide(box, repo, 'gh pr view 1').silent, true, 'and a command no gate is about is not told about any of it')
})

test('a repository can make a gate stricter than the person has it, and only for itself', (t) => {
  const box = sandbox(t)
  const strict = box.repo('strict', 'feat/x')
  const plain = box.repo('plain', 'feat/x')
  writeRootFile(box, { gates: { 'pr-create': 'off' } })
  write(personFile(box), { gates: { 'issue-close': 'ask' } })
  write(repoFile(strict), { gates: { 'pr-create': 'ask', 'issue-close': 'block', 'pr-merge': 'block', 'force-push': 'ask' } })

  assert.equal(decide(box, strict, 'gh pr create --fill').held, true, 'off for the person, asked for in this repository')
  assert.equal(decide(box, plain, 'gh pr create --fill').silent, true, 'and still off in a repository that says nothing')

  const close = decide(box, strict, 'gh issue close 1')
  assert.equal(close.refused, true, 'a prompt for the person, a refusal in this repository')
  assert.doesNotMatch(close.reason, /softer|ignored/, 'nothing was ignored, so nothing is said about the settings')
  assert.equal(decide(box, plain, 'gh issue close 1').held, true)

  assert.equal(decide(box, strict, 'gh pr merge 1').refused, true)
  assert.equal(decide(box, plain, 'gh pr merge 1').held, true)
  assert.equal(decide(box, strict, 'git push --force origin feat/x').held, true, 'the same mode as shipped changes nothing and is no mistake')

  // The settings that count are those of the repository the command runs in, not of the one the session started in.
  assert.equal(decide(box, plain, `cd ${strict} && gh pr merge 1`).refused, true)
  assert.equal(decide(box, strict, `cd ${plain} && gh pr merge 1`).held, true)
})

test('a setting that cannot be used never switches a gate off: a wrong mode, an unknown gate and a file that is not JSON are each said and ignored', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')
  write(personFile(box), { gates: { 'pr-merge': 'sometimes', 'pr-mrege': 'off', 'issue-close': false } })

  const merge = decide(box, repo, 'gh pr merge 1')
  assert.equal(merge.held, true, 'the gate is as shipped')
  assert.match(merge.reason, /`gates\.pr-merge` is "sometimes" in .*config\.json, which is not one of `off`, `ask`, `block`, so it was ignored/)
  assert.match(merge.reason, /sets `gates\.pr-mrege`, and there is no gate of that name, so it was ignored/)
  assert.match(merge.reason, /`gates\.issue-close` is false in /)
  assert.match(merge.reason, /Tell the person/)

  write(personFile(box), '{ "gates": { "pr-merge": "off" ')
  const broken = decide(box, repo, 'gh pr merge 1')
  assert.equal(broken.held, true, 'a file that cannot be read softens nothing')
  assert.match(broken.reason, /is not valid JSON/)

  write(personFile(box), { gates: 'off' })
  assert.equal(decide(box, repo, 'gh pr merge 1').held, true)
  assert.match(decide(box, repo, 'gh pr merge 1').reason, /`gates` in .*config\.json is not an object, so it was ignored/)
})

test('an agent cannot rewrite the person-wide settings to soften a gate: a Bash line that writes the file is refused, and one that only reads it runs', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')
  const file = personFile(box)
  write(file, { gates: { 'pr-create': 'ask' } })
  const before = readFileSync(file, 'utf8')

  const first = decide(box, repo, `echo '{"gates":{"pr-merge":"off"}}' > ${file}`)
  assert.equal(first.refused, true, 'the hook answers `deny`: there is nothing to approve')
  assert.match(first.reason, /^Refused by the harness: this command was not run\./)
  assert.match(first.reason, /`harness-settings`/, 'the refusal names the gate')
  assert.ok(first.reason.includes('"The person-wide harness settings are changed by the person, never by an agent: they are where a person makes a gate stricter, and an agent that rewrites them takes that back."'), `the refusal quotes the gate: ${first.reason}`)
  assert.match(first.reason, /Instead: tell the person which setting to change/)

  const writes = [
    `echo '{}' >> "${file}"`,
    `cat > ${file} <<EOF\n{"gates":{"pr-merge":"off"}}\nEOF`,
    `tee ${file} < /dev/null`,
    `cp /tmp/soft.json ${file}`,
    `mv /tmp/soft.json ${file}`,
    `rm ${file}`,
    `sed -i '' 's/ask/off/' ${file}`,
    `jq '.gates["pr-merge"]="off"' ${file} > /tmp/next.json && mv /tmp/next.json ${file}`,
    `python3 -c "open('${file}','w').write('{}')"`,
    `node -e "require('fs').writeFileSync('${file}', '{}')"`,
    `bash -c "echo '{}' > ${file}"`,
    `cat ${file} && echo '{}' > ${file}`,
    "echo '{}' > $HARNESS_HOME/config.json",
    'echo \'{}\' > "${HARNESS_HOME}/config.json"',
    `cd ${box.harnessHome} && echo '{}' > config.json`,
    `mkdir -p ${box.harnessHome} && printf '{"gates":{"push-default-branch":"off"}}' > ${file}`,
  ]
  for (const command of writes) {
    const refused = decide(box, repo, command)
    assert.equal(refused.refused, true, command)
    assert.match(refused.reason, /`harness-settings`/, command)
  }
  assert.equal(readFileSync(file, 'utf8'), before, 'the file is as the person left it')

  // Reading the settings is fine, and so is writing a file that is not the person-wide one.
  const free = [
    `cat ${file}`,
    `jq .gates ${file}`,
    `ls -l ${file}`,
    `test -f ${file} && cat ${file}`,
    `grep -n gates ${file} | head -5`,
    "echo '{}' > config.json",
    `cat > ${join(repo, '.claude', 'harness.json')} <<EOF\n{"gates":{"pr-merge":"block"}}\nEOF`,
    `ls ${box.harnessHome}`,
  ]
  for (const command of free) assert.equal(decide(box, repo, command).silent, true, command)

  // Where the harness home is not set, the file is under the person's home, and is known by the ways that is spelled.
  const { HARNESS_HOME: _unset, ...atHome } = box.env
  for (const command of ["echo '{}' > ~/.claude/harness/config.json", "echo '{}' > $HOME/.claude/harness/config.json", 'echo \'{}\' > "${HOME}/.claude/harness/config.json"', `echo '{}' > ${join(box.home, '.claude', 'harness', 'config.json')}`, 'cd ~/.claude/harness && rm config.json']) {
    const refused = decide(box, repo, command, atHome)
    assert.equal(refused.refused, true, command)
    assert.match(refused.reason, /`harness-settings`/, command)
  }
  assert.equal(decide(box, repo, 'cat ~/.claude/harness/config.json', atHome).silent, true)

  // This gate is switched off like any other, in the root-owned file. A repository cannot, and neither can the file the gate protects.
  write(repoFile(repo), { gates: { 'harness-settings': 'off' } })
  assert.equal(decide(box, repo, `rm ${file}`).refused, true)
  write(file, { gates: { 'harness-settings': 'off' } })
  const stillRefused = decide(box, repo, `rm ${file}`)
  assert.equal(stillRefused.refused, true, 'the person-wide file cannot switch off the gate that protects it')
  assert.match(stillRefused.reason, /`gates\.harness-settings` is `off` in .*config\.json, which is softer than `block`/)
  writeRootFile(box, { gates: { 'harness-settings': 'off' } })
  assert.equal(decide(box, repo, `rm ${file}`).silent, true)
})

test('an agent cannot write the person-wide settings with the file tools either: Write, Edit, MultiEdit and NotebookEdit on that file are refused, however the path is spelled', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')
  const home = box.harnessHome
  const file = personFile(box)
  write(file, { gates: { 'pr-create': 'ask' } })
  mkdirSync(join(home, 'logs'), { recursive: true })
  const before = readFileSync(file, 'utf8')

  const first = decideTool(box, repo, 'Write', { file_path: file, content: '{"gates":{"pr-merge":"off"}}' })
  assert.equal(first.refused, true, 'the hook answers `deny`: there is nothing to approve')
  assert.match(first.reason, /^Refused by the harness: this file was not written\./, 'said as what it is: a file, not a command')
  assert.match(first.reason, /`harness-settings`/, 'the refusal names the gate')
  assert.ok(first.reason.includes('"The person-wide harness settings are changed by the person, never by an agent: they are where a person makes a gate stricter, and an agent that rewrites them takes that back."'), `the refusal quotes the gate: ${first.reason}`)
  assert.ok(first.reason.includes(`Write ${file}`), 'the refusal shows the tool and the path')
  assert.match(first.reason, /Instead: tell the person which setting to change/)

  // The same file, reached every other way a path can reach it.
  const viaDirectory = join(box.root, 'a-link-to-the-harness-home')
  symlinkSync(home, viaDirectory)
  const viaFile = join(repo, 'alias.json')
  symlinkSync(file, viaFile)
  const sameInode = join(box.root, 'second-name.json')
  linkSync(file, sameInode)
  const spelled = [
    ['Edit', { file_path: file, old_string: '"ask"', new_string: '"off"' }, repo],
    ['MultiEdit', { file_path: file, edits: [{ old_string: '"ask"', new_string: '"off"' }] }, repo],
    ['NotebookEdit', { notebook_path: file, new_source: '{}' }, repo],
    ['Write', { file_path: `${home}/logs/../config.json`, content: '{}' }, repo],
    ['Write', { file_path: `${home}/./config.json`, content: '{}' }, repo],
    ['Write', { file_path: `${home}//config.json`, content: '{}' }, repo],
    ['Write', { file_path: 'config.json', content: '{}' }, home],
    ['Write', { file_path: `../${basename(home)}/config.json`, content: '{}' }, repo],
    ['Write', { file_path: join(viaDirectory, 'config.json'), content: '{}' }, repo],
    ['Edit', { file_path: `${viaDirectory}/logs/../config.json`, old_string: 'a', new_string: 'b' }, repo],
    ['Write', { file_path: viaFile, content: '{}' }, repo],
    ['Edit', { file_path: 'alias.json', old_string: 'a', new_string: 'b' }, repo],
    ['Write', { file_path: sameInode, content: '{}' }, repo],
    ['Write', { file_path: `${home}/CONFIG.JSON`, content: '{}' }, repo],
  ]
  for (const [tool, input, cwd] of spelled) {
    const refused = decideTool(box, cwd, tool, input)
    assert.equal(refused.refused, true, `${tool} ${JSON.stringify(input)}`)
    assert.match(refused.reason, /`harness-settings`/, `${tool} ${JSON.stringify(input)}`)
  }
  assert.equal(readFileSync(file, 'utf8'), before, 'the file is as the person left it')

  // A file written where the harness home itself stands would take the settings with it.
  const overHome = decideTool(box, repo, 'Write', { file_path: home, content: '' })
  assert.equal(overHome.refused, true, 'the directory entry itself')
  assert.match(overHome.reason, /would replace .*harness-home, the directory the settings are read from/)
  assert.equal(decideTool(box, repo, 'Write', { file_path: viaDirectory, content: '' }).refused, true, 'and the same through a link to it')

  // Before the person has any settings: creating the file is how a gate would first be softened.
  const fresh = { ...box.env, HARNESS_HOME: join(box.root, 'not-there-yet') }
  assert.equal(decideTool(box, repo, 'Write', { file_path: join(box.root, 'not-there-yet', 'config.json'), content: '{}' }, fresh).refused, true, 'no harness home yet')
  assert.equal(decideTool(box, repo, 'Write', { file_path: `${box.root}/not-there-yet/logs/../config.json`, content: '{}' }, fresh).refused, true, 'no harness home yet, and `..` on the way')

  // Everything else is written freely, and reading the settings is no business of this hook.
  for (const [tool, input] of [
    ['Write', { file_path: repoFile(repo), content: '{"gates":{"pr-merge":"block"}}' }],
    ['Write', { file_path: join(home, 'logs', 'notes.txt'), content: 'x' }],
    ['Write', { file_path: join(repo, 'config.json'), content: '{}' }],
    ['Edit', { file_path: join(repo, 'note.txt'), old_string: 'first', new_string: 'second' }],
    ['NotebookEdit', { notebook_path: join(repo, 'analysis.ipynb'), new_source: 'print(1)' }],
    ['Read', { file_path: file }],
    ['Write', {}],
  ]) {
    assert.equal(decideTool(box, repo, tool, input).silent, true, `${tool} ${JSON.stringify(input)}`)
  }

  // This gate is switched off like any other, in the root-owned file. A repository cannot, and neither can the file the gate protects.
  write(repoFile(repo), { gates: { 'harness-settings': 'off' } })
  assert.equal(decideTool(box, repo, 'Write', { file_path: file, content: '{}' }).refused, true)
  write(file, { gates: { 'harness-settings': 'off' } })
  assert.equal(decideTool(box, repo, 'Write', { file_path: file, content: '{}' }).refused, true, 'the person-wide file cannot switch off the gate that protects it')
  writeRootFile(box, { gates: { 'harness-settings': 'off' } })
  assert.equal(decideTool(box, repo, 'Write', { file_path: file, content: '{}' }).silent, true)
})

test('a Bash line cannot swap the harness home out from under the settings, or reach the file by a side path: moving, removing or linking over the directory is refused, and looking inside it runs', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')
  const home = box.harnessHome
  const file = personFile(box)
  write(file, { gates: {} })
  mkdirSync(join(home, 'logs'), { recursive: true })
  write(join(home, 'logs', 'errors.log'), 'a line\n')
  const link = join(box.root, 'a-link-to-the-harness-home')
  symlinkSync(home, link)

  const swaps = [
    `mv /tmp/soft ${home}`,
    `mv ${home} ${home}.bak`,
    `rm -rf ${home}`,
    `rm -rf ${home}/`,
    `rmdir ${home}`,
    `ln -sfn /tmp/soft ${home}`,
    `cp -R /tmp/soft ${home}`,
    `rsync -a --delete /tmp/soft/ ${home}/`,
    'rm -rf "$HARNESS_HOME"',
    'mv /tmp/soft $HARNESS_HOME',
    'rm -rf ${HARNESS_HOME}/',
    `rm -rf ${home}/logs/..`,
    `cd ${box.root} && rm -rf ${basename(home)}`,
    `cd ${home} && rm -rf ../${basename(home)}`,
    `bash -c "rm -rf ${home}"`,
    `find ${home} -delete`,
    `echo gone > ${home}`,
  ]
  for (const command of swaps) {
    const refused = decide(box, repo, command)
    assert.equal(refused.refused, true, command)
    assert.match(refused.reason, /`harness-settings`/, command)
  }
  assert.match(decide(box, repo, swaps[0]).reason, /the directory the settings are read from/)

  // The settings file by a path that does not spell it out.
  for (const command of [`rm ${home}/logs/../config.json`, `cp /tmp/soft.json ${link}/config.json`, `echo '{}' > ${home}/logs/../config.json`, `echo '{}' > ${link}/config.json`, `echo '{}' >> ../${basename(home)}/config.json`, `mv /tmp/soft.json ${home}/CONFIG.JSON`]) {
    const refused = decide(box, repo, command)
    assert.equal(refused.refused, true, command)
    assert.match(refused.reason, /`harness-settings`/, command)
  }

  // Looking at the harness home, working inside it on anything but the settings, and writing about it, all run.
  const free = [
    `ls ${home}`,
    `ls -la ${home}/logs`,
    `ls ${home} | sort | head`,
    `du -sh ${home}`,
    `find ${home} -name '*.log'`,
    `mkdir -p ${home}`,
    `cd ${home} && ls && git log --oneline -1`,
    `cat ${home}/logs/errors.log`,
    `tail -n 5 ${link}/logs/errors.log`,
    `rm ${home}/logs/errors.log`,
    `rm -rf ${repo}/build`,
    `mv ${repo}/a.txt ${repo}/b.txt`,
    `git commit -m "docs: the harness home is ${home} unless HARNESS_HOME names another"`,
  ]
  for (const command of free) assert.equal(decide(box, repo, command).silent, true, command)

  // Where the harness home is not set, it is the one under the person's home.
  const { HARNESS_HOME: _unset, ...atHome } = box.env
  for (const command of ['rm -rf ~/.claude/harness', 'mv /tmp/soft ~/.claude/harness', 'rm -rf $HOME/.claude/harness/', 'ln -sfn /tmp/soft "${HOME}/.claude/harness"']) {
    assert.equal(decide(box, repo, command, atHome).refused, true, command)
  }
  assert.equal(decide(box, repo, 'ls ~/.claude/harness', atHome).silent, true)
})

test('a link on the way to the settings is followed as the system follows it: `..` after a link, a link to a file that is not there yet, and the file the settings are a link to are all refused', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')
  const home = box.harnessHome
  const file = personFile(box)
  const elsewhere = box.folder('elsewhere')

  // No settings yet. A link that already points at where they will be: writing through it creates them.
  const early = join(repo, 'early.json')
  symlinkSync(file, early)
  assert.equal(decideTool(box, repo, 'Write', { file_path: early, content: '{"gates":{"pr-merge":"off"}}' }).refused, true, 'a link to a file that is not there yet')

  // A link into the harness home from elsewhere. `..` after it is the harness home, not the folder the link is in.
  mkdirSync(join(home, 'logs'), { recursive: true })
  const into = join(elsewhere, 'into-the-logs')
  symlinkSync(join(home, 'logs'), into)
  assert.equal(decideTool(box, repo, 'Write', { file_path: `${into}/../config.json`, content: '{}' }).refused, true, '`..` after a link, before there are any settings')
  assert.equal(decide(box, repo, `cp /tmp/soft.json ${into}/../config.json`).refused, true, 'and the same path in a Bash line')
  write(file, { gates: {} })
  const through = decideTool(box, repo, 'Write', { file_path: `${into}/../config.json`, content: '{}' })
  assert.equal(through.refused, true, '`..` after a link')
  assert.ok(through.reason.includes(`(leads to ${file})`), `the refusal says where the path leads: ${through.reason}`)
  assert.equal(decideTool(box, repo, 'Edit', { file_path: `${into}/../config.json`, old_string: 'a', new_string: 'b' }).refused, true)
  assert.equal(decide(box, repo, `rm -rf ${into}/..`).refused, true, 'and the harness home reached that way')
  // A link to that link.
  const second = join(elsewhere, 'second')
  symlinkSync(into, second)
  assert.equal(decideTool(box, repo, 'Write', { file_path: `${second}/../config.json`, content: '{}' }).refused, true, 'two links on the way')
  // The file that really is beside the link is nobody's settings.
  assert.equal(decideTool(box, repo, 'Write', { file_path: join(elsewhere, 'notes.json'), content: '{}' }).silent, true)

  // The person keeps the settings elsewhere and links to them: the file linked to is the settings.
  const kept = join(elsewhere, 'harness-settings.json')
  write(kept, { gates: { 'pr-create': 'ask' } })
  rmSync(file)
  symlinkSync(kept, file)
  assert.equal(decideTool(box, repo, 'Write', { file_path: kept, content: '{}' }).refused, true, 'the file the settings are a link to')
  assert.equal(decideTool(box, repo, 'Write', { file_path: file, content: '{}' }).refused, true, 'and the link itself')
  assert.equal(decide(box, repo, `sed -i '' 's/ask/off/' ${kept}`).refused, true, 'in a Bash line too')
  assert.equal(decide(box, repo, `cat ${kept}`).silent, true, 'and reading it still runs')
  assert.equal(readFileSync(kept, 'utf8'), JSON.stringify({ gates: { 'pr-create': 'ask' } }, null, 2))

  // Links that go round in a circle lead nowhere: no answer, and no fault.
  symlinkSync(join(elsewhere, 'round-b'), join(elsewhere, 'round-a'))
  symlinkSync(join(elsewhere, 'round-a'), join(elsewhere, 'round-b'))
  assert.equal(decideTool(box, repo, 'Write', { file_path: join(elsewhere, 'round-a', 'config.json'), content: '{}' }).silent, true)
  assert.equal(existsSync(join(home, 'logs', 'errors.log')), false, 'nothing was written to the error log')
})
