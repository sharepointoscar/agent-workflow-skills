/**
 * #16 · [Task] Only a root-owned file can soften an approval gate: a person
 * who has set approval gates can rely on them, because nothing an agent runs
 * under their own account can switch a gate off or pass a faked copy of a
 * repository off as production-ready.
 *
 * What the README tells a person about the root-owned file, held to what the
 * code does: where the file is, the commands that make it, the settings it
 * shows, and the sentences it says a person will see. The part of the README
 * read here is "Approval gates".
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { GATES, MODES } from '../lib/gates/catalog.mjs'
import { pinsOf, remoteKey } from '../lib/gates/pins.mjs'
import { readRootSettings, rootSettingsFile, softenedIn } from '../lib/gates/root-settings.mjs'
import { writeRootFile } from './gates-root-owned.mjs'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

const README = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8')
const PART = README.slice(README.indexOf('\n### Approval gates\n'), README.indexOf('\n### Settings\n'))
const MAC = rootSettingsFile('darwin')
const LINUX = rootSettingsFile('linux')
const ROOT_OWNS = () => ({ uid: 0, writable: false })

/** Every block of the part fenced as `language`, as its text. */
const blocks = (language) => [...PART.matchAll(new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\\n\`\`\``, 'g'))].map((match) => match[1])

test('the README says where the root-owned file is on each system and that Windows has none, and its `sudo` commands make a file the hook counts: one that softens a gate, one that pins a repository', (t) => {
  assert.ok(PART.length > 1000, 'the part "Approval gates" is there')
  assert.ok(PART.includes(`| macOS | \`${MAC}\` |`), 'the place on macOS')
  assert.ok(PART.includes(`| Linux and WSL | \`${LINUX}\` |`), 'the place on Linux and WSL')
  // #17 · [Task] Only the root-owned file can soften a mechanical rule or the retry limit made the file the one place a rule
  // is softened and a retry or round limit raised, so a person on Windows reads that none of those can be, as the code says.
  const windows = PART.split('\n').filter((line) => line.startsWith('| Windows |'))
  assert.deepEqual(windows, ['| Windows | none: no gate or rule can be softened, no retry limit, backstop or round limit raised, and no repository pinned |'], 'and that Windows has none, for every thing the file softens, raises or pins')
  for (const what of ['gate', 'rule', 'retry', 'rounds']) assert.match(softenedIn(null, 'win32', what), /^No \w+ can be softened|cannot be raised/, `the code agrees for ${what}: ${softenedIn(null, 'win32', what)}`)
  assert.match(PART, /On Windows the hook has no owner and no mode to\s+check a file by, so it reads no such file there: every gate and every rule stays at least as strict as\s+it ships, and the retry limit, its backstop and the round limit never rise above theirs\./, 'and the sentence under the table says the same')
  assert.match(PART, /No environment variable, argument or settings key moves it, `HARNESS_HOME`\s+included/)

  // The commands, as a person pastes them: the folder and the file made root's, with a mode only root can write through.
  // Each program after `sudo` is written by its full path, so no `PATH` decides what runs as root (Bear's ruling 5 on #16).
  const shell = blocks('bash').join('\n')
  assert.ok(shell.includes(`ROOT_FILE="${MAC}"   # Linux and WSL: ${LINUX}`), 'the one path the commands use is the one the hook reads')
  assert.ok(shell.includes('sudo /usr/bin/install -d -o 0 -g 0 -m 755 "$(dirname "$ROOT_FILE")"'), 'the folder: root\'s, and not writable by group or others')
  assert.ok(shell.includes(`echo '{}' | sudo /usr/bin/tee "$ROOT_FILE" >/dev/null`), 'the file, empty')
  assert.ok(shell.includes('sudo /usr/sbin/chown 0:0 "$ROOT_FILE" && sudo /bin/chmod 644 "$ROOT_FILE"   # Linux and WSL: /bin/chown'), 'the file: root\'s, and not writable by group or others, and where `chown` is on Linux')
  for (const line of shell.split('\n').filter((text) => /\bsudo\b/.test(text))) {
    for (const [, program] of line.matchAll(/\bsudo\s+(\S+)/g)) assert.ok(['/usr/bin/install', '/usr/bin/tee', '/usr/sbin/chown', '/bin/chmod'].includes(program), `only a program the system came with, by its full path, is run as root, not \`${program}\``)
  }
  assert.doesNotMatch(PART, /\bsudo\s+(install|tee|chown|chmod)\b/, 'and no sentence of the part names one by its bare name after `sudo`')

  // What the commands write is a file the hook counts, with the mode the commands give it.
  const written = [...shell.matchAll(/sudo \/usr\/bin\/tee "\$ROOT_FILE" >\/dev\/null <<'EOF'\n([\s\S]*?)\nEOF/g)].map((match) => match[1])
  assert.equal(written.length, 2, 'one command softens a gate, one pins a repository')
  const box = sandbox(t)
  const [soften, pin] = written.map((text) => readRootSettings(writeRootFile(box, text), ROOT_OWNS))
  assert.equal(soften.counts, true, JSON.stringify(soften.problems))
  assert.deepEqual(soften.gates, { 'pr-merge': 'off' }, 'the command that softens one gate switches `pr-merge` off')
  assert.equal(pin.counts, true, JSON.stringify(pin.problems))
  const deploy = { text: './scripts/deploy.sh prod', words: ['./scripts/deploy.sh', 'prod'] }
  assert.deepEqual(pinsOf(pin), { state: 'pins', pins: [{ key: 'github.com/acme/shop', branch: 'main', commands: [deploy] }], problems: [], why: null }, 'the command that pins one repository pins it, with the production command it lists')
  assert.match(PART, /`commands` has to be there, and may be empty \(`\[\]`\)/, 'the README says a pin has to say which commands it lists')
  assert.match(pinsOf(readRootSettings(writeRootFile(box, { gates: { production_pins: [{ remote: 'https://github.com/acme/shop.git', branch: 'main' }] } }), ROOT_OWNS)).problems[0], /has no `commands`/, 'as the code has it')
  assert.ok(PART.includes('`git@github.com:acme/shop.git` meets the pin above'))
  assert.equal(remoteKey('git@github.com:acme/shop.git'), 'github.com/acme/shop', 'as the README says of that address')

  // Every settings sample in the part is one the gates can use.
  for (const text of blocks('json')) {
    const { gates } = JSON.parse(text)
    for (const [name, value] of Object.entries(gates ?? {})) {
      if (name === 'production_commands') assert.ok(Array.isArray(value) && value.every((entry) => typeof entry === 'string'), text)
      else if (name === 'production_pins') assert.equal(pinsOf({ file: MAC, present: true, counts: true, gates, problems: [] }).problems.length, 0, text)
      else assert.ok(Object.hasOwn(GATES, name) && MODES.includes(value), `${name}: ${value} in ${text}`)
    }
  }
})

test('the sentences the README says a person will see are the ones the hook says: a softer value in the person-wide file, a root-owned file others can write, one with the wrong owner, a link, and a copy of a pinned repository', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/x')
  const file = writeRootFile(box, {})
  const asInTheReadme = (sentence) => sentence.replaceAll(file, MAC).replaceAll(dirname(file), dirname(MAC))

  // A softer value in the person-wide file, with the harness home where it is by default, as the README writes it.
  const person = join(box.home, '.claude', 'harness', 'config.json')
  mkdirSync(dirname(person), { recursive: true })
  writeFileSync(person, JSON.stringify({ gates: { 'pr-merge': 'off' } }))
  const script = `
    import { gateSettings } from ${JSON.stringify(join(PLUGIN_ROOT, 'lib', 'gates', 'settings.mjs'))}
    import { readRootSettings } from ${JSON.stringify(join(PLUGIN_ROOT, 'lib', 'gates', 'root-settings.mjs'))}
    const root = readRootSettings(${JSON.stringify(file)}, () => ({ uid: 0, writable: false }))
    console.log(JSON.stringify(gateSettings(${JSON.stringify(repo)}, undefined, root).problems))
  `
  const { HARNESS_HOME: _moved, ...env } = box.env
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8', cwd: repo })
  assert.equal(run.status, 0, run.stderr)
  const [softer] = JSON.parse(run.stdout)
  assert.match(softer, /^`gates\.pr-merge` is `off` in ~\/\.claude\/harness\/config\.json, which is softer than `ask`\./)
  assert.ok(PART.includes(`- ${asInTheReadme(softer)}\n`), `the README shows this line of the prompt: ${asInTheReadme(softer)}`)

  // A root-owned file that others can write, after the `chmod` the README names.
  assert.ok(PART.includes('After `sudo /bin/chmod o+w "$ROOT_FILE"`'))
  chmodSync(file, 0o646)
  const [writable] = readRootSettings(file, ROOT_OWNS).problems
  assert.ok(PART.includes(`- ${asInTheReadme(writable)}\n`), `the README shows this line of the prompt: ${asInTheReadme(writable)}`)
  chmodSync(file, 0o644)

  // The wrong owner, of the file and of its folder, and a link.
  const fragment = (problem, words) => {
    assert.ok(problem.includes(words), `${problem} holds "${words}"`)
    assert.ok(PART.includes(`\`${words}\``), `the README quotes "${words}"`)
  }
  const notRoot = (path) => (stats, asked) => (asked === path ? { uid: 501, writable: true } : ROOT_OWNS())
  fragment(readRootSettings(file, notRoot(file)).problems[0], 'is owned by uid 501, not by root')
  assert.match(readRootSettings(file, notRoot(dirname(file))).problems[0], /its folder .* is owned by uid 501, not by root/)
  assert.match(PART, /`its folder\s+… is owned by uid 501, not by root`/)
  const link = join(box.root, 'linked', 'harness.json')
  mkdirSync(dirname(link), { mode: 0o755 })
  symlinkSync(file, link)
  fragment(readRootSettings(link, ROOT_OWNS).problems[0], 'is a link, not a file of its own')

  // A copy of a pinned repository: the words of the refusal the README shows are the ones the production gate uses.
  const production = readFileSync(join(PLUGIN_ROOT, 'lib', 'gates', 'production.mjs'), 'utf8')
  const refusals = PART.split('\n').filter((line) => line.startsWith('Found: ./scripts/deploy.sh prod ('))
  const pinned = `listed as a production command of github.com/acme/shop in ${MAC}: \`./scripts/deploy.sh prod\``
  // The command is one the pin lists, so the copy is refused for not being a checkout of that pin's remote, whatever its own list says.
  const shown = refusals.find((line) => line.includes("this checkout's `origin` is"))
  assert.ok(shown, 'the README shows the refusal of the copy')
  assert.ok(shown.endsWith(`(${pinned}; this checkout's \`origin\` is local:/Users/you/shop: the command runs only in a checkout of the remote whose pin lists it, on the branch pinned for it, at the commit that remote holds)`), shown)
  // A command only the copy's own list names is refused for being in a checkout of no pinned remote.
  const own = PART.split('\n').find((line) => line.startsWith('Found: make deploy ('))
  assert.ok(own, 'the README shows the refusal of a command only the repository lists, in a copy')
  assert.ok(own.endsWith(`(listed as a production command: \`make deploy\`; this checkout's \`origin\` is local:/Users/you/shop, and ${MAC} pins production to \`main\` of github.com/acme/shop: a production command runs only in a checkout of a pinned remote, on its pinned branch)`), own)
  assert.match(PART, /`it would run outside any checkout`/, 'and says what a folder that is no checkout gets')
  for (const words of [
    'a production command runs only in a checkout of a pinned remote, on its pinned branch',
    'pins production to ',
    'the command runs only in a checkout of ${',
    "'the remote whose pin lists it'",
    ', on the branch pinned for it, at the commit that remote holds',
    'it would run outside any checkout: ',
  ]) assert.ok(production.includes(words), `the production gate says "${words}"`)

  // A pinned checkout that is not at the commit the pinned remote holds, and a pinned remote that gives no answer: the same.
  const notThere = refusals.find((line) => line.includes('and the pinned remote github.com/acme/shop has `main` at'))
  assert.ok(notThere, 'the README shows the refusal of a checkout that is not at the commit the pinned remote holds')
  assert.match(notThere, /; `main` is at [0-9a-f]{12} here, and the pinned remote github\.com\/acme\/shop has `main` at [0-9a-f]{12}: a production command runs only from the very commit the pinned remote holds, whatever this checkout remembers of it\)$/)
  assert.ok(notThere.includes(pinned), 'and names the pin as where the command is listed')
  const silent = refusals.find((line) => line.includes('gave no answer'))
  assert.ok(silent, 'the README shows the refusal when the pinned remote gives no answer')
  // Why is in git's own words, which differ by what went wrong: one line, 200 characters at most, with no backtick in it.
  const said = /; the pinned remote github\.com\/acme\/shop gave no answer \(git said: `(fatal: [^`]{1,193})`\), so where its `main` is cannot be known: a production command runs only from the commit the pinned remote itself holds\)$/.exec(silent)
  assert.ok(said, silent)
  assert.equal(said[1], "fatal: could not read Username for 'https://github.com': terminal prompts disabled", 'the README shows what git says of a remote that wants a password')
  assert.ok(silent.includes(pinned))
  assert.match(PART, /no prompt on the terminal/, 'and that git is never let ask for one')
  for (const name of ['GIT_ASKPASS', 'core.askPass', 'SSH_ASKPASS']) assert.ok(PART.includes(`\`${name}\``), `the README names ${name}`)
  const asker = readFileSync(join(PLUGIN_ROOT, 'lib', 'git.mjs'), 'utf8')
  assert.ok(asker.includes("GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: ''"), 'as the shared git asker runs git')
  for (const words of [
    'a production command runs only from the very commit the pinned remote holds, whatever this checkout remembers of it',
    'gave no answer (${why}), so where its ',
    'git said: \\`${words}\\`',
    'SAID_SHOWN_MAX = 200',
    'is cannot be known: a production command runs only from the commit the pinned remote itself holds',
    'listed as a production command${by}',
    'is set to ask another place than',
  ]) assert.ok(production.includes(words), `the production gate says "${words}"`)

  // What the README says the gate does to learn that commit, and what a pin's list of commands does and does not reach.
  assert.match(PART, /`git ls-remote`/, 'the pinned remote is asked with `git ls-remote`')
  assert.ok(production.includes("'ls-remote', '--', pin.address,"), 'as the code asks it: by the address of the pin')
  assert.match(PART, /by the address written in the root-owned file, never by the one the checkout gives for its\s+`origin`/)
  assert.match(PART, /What the checkout remembers of its remote \(`origin\/main`\) is not asked/)
  assert.match(PART, /`url\.<base>\.insteadOf`/, 'git settings that answer for the pinned address from elsewhere are named')
  assert.match(PART, /is a production command in every folder on the machine, in any checkout and outside all of\s+them/)
  assert.match(PART, /It runs only in a checkout of the remote whose pin lists it/)
  assert.match(PART, /it runs where either pin is met/, 'the README says what two pins that list the same command do')
  assert.match(PART, /A repository's own list adds commands and takes none away/)
  assert.match(PART, /\*\*A copy with a changed `origin`\.\*\*/, 'the README says what a copy that names another `origin` gets')
  assert.match(PART, /is refused in every other repository on the machine/, 'and what a command in a pin costs every other repository')
  // What the README said before Bear's ruling on #16 · [Task] Only a root-owned file can soften an approval gate: a copy with
  // another `origin` and an emptied list ran the command, and a pin's commands counted only where `origin` was the pinned remote.
  assert.doesNotMatch(PART, /has the command on no list, and it runs/)
  assert.doesNotMatch(PART, /in every checkout whose `origin` is the pinned remote/)
  assert.doesNotMatch(PART, /A pin's commands are counted where `origin` is the\s+pinned remote/)
  assert.doesNotMatch(PART, /The gate does not ask the remote\./, 'and no longer says the remote is not asked')
  assert.doesNotMatch(PART, /level with `origin\/<that branch>` as last fetched/)
})

test('the README shows what a checkout gets when git is made to speak for other files, in the words the hook uses, and says what a pin still does not see: a ref only named like the branch, replacements, a folder git answers for from elsewhere', () => {
  const production = readFileSync(join(PLUGIN_ROOT, 'lib', 'gates', 'production.mjs'), 'utf8')
  const refusals = PART.split('\n').filter((line) => line.startsWith('Found: ./scripts/deploy.sh prod ('))
  const pinned = `listed as a production command of github.com/acme/shop in ${MAC}: \`./scripts/deploy.sh prod\``

  // A ref that is only named like the pinned branch is no branch, and a tag of that name hides none.
  assert.match(PART, /A ref outside `refs\/heads\/` is not a\s+branch, whatever it is called/)
  assert.match(PART, /a tag called `main` takes no checkout off its branch/)

  // Replacements: the refusal as the hook gives it.
  const replaced = refusals.find((line) => line.includes('holds replacements'))
  assert.ok(replaced, 'the README shows the refusal of a checkout that holds replacements')
  assert.ok(replaced.endsWith(`(${pinned}; this checkout holds replacements (\`refs/replace/\`), which make git read one commit, tree or file in place of another, so being at the commit the pinned remote github.com/acme/shop holds says nothing of the files here. Take them out (\`git replace -d\`), then run the production command again)`), replaced)

  // A folder git answers for from somewhere else: the same.
  const elsewhere = refusals.find((line) => line.includes('git answers there for the files in'))
  assert.ok(elsewhere, 'the README shows the refusal of a folder where git answers for files kept somewhere else')
  assert.ok(elsewhere.endsWith(`(${pinned}; it would run in /Users/you/copy, and git answers there for the files in /Users/you/shop, which that folder is not in (a \`core.worktree\` setting, or \`GIT_WORK_TREE\`), so nothing git says there is about the files this command would use)`), elsewhere)
  for (const words of [
    'this checkout holds replacements (\\`refs/replace/\\`), which make git read one commit, tree or file in place of another, so being at the commit the pinned remote ${pin.key} holds says nothing of the files here. Take them out (\\`git replace -d\\`), then run the production command again',
    'it would run in ${folder}, and git answers there for the files in ${top}, which that folder is not in (a \\`core.worktree\\` setting, or \\`GIT_WORK_TREE\\`), so nothing git says there is about the files this command would use',
  ]) assert.ok(production.includes(words), `the production gate says "${words}"`)

  // What a pin does not see, said where the README lists what the gates do not see.
  const unseen = PART.slice(PART.indexOf('\nWhat the gates do not see:\n'), PART.indexOf('\nThings that look wrong and aren\'t:\n'))
  assert.match(unseen, /\*\*A file changed after the gate has looked\.\*\*/, 'a line that changes a file and then runs the production command')
  assert.match(unseen, /\*\*What the checkout's own git is told to do with a file's contents\.\*\*/, 'a filter git is told to run on a file, and, without a pin, files git is told to take as unchanged or to leave out')
  for (const words of ['`git update-index --skip-worktree`', '`--assume-unchanged`', '`.git/info/exclude`', '`core.excludesFile`']) assert.ok(unseen.includes(words), `the README names ${words}`)
  assert.match(unseen, /\*\*The programs the hook itself starts with\.\*\*/, 'what the hook rests on in its own environment')
  for (const words of ['`PATH`', '`NODE_OPTIONS`']) assert.ok(unseen.includes(words), `the README names ${words}`)
  assert.match(unseen, /a pattern the shell fills in/, 'and a production command spelled with a pattern')
})

test("the README says what Bear's rulings on #16 · [Task] Only a root-owned file can soften an approval gate changed, in the words the hook uses: a pinned command runs unasked only on a line of its own, a program named when the line runs is held, nothing uncommitted is judged on an index the gate builds, and what still gets through, with the task that owns it", () => {
  const production = readFileSync(join(PLUGIN_ROOT, 'lib', 'gates', 'production.mjs'), 'utf8')
  const asker = readFileSync(join(PLUGIN_ROOT, 'lib', 'git.mjs'), 'utf8')
  const unseen = PART.slice(PART.indexOf('\nWhat the gates do not see:\n'), PART.indexOf('\nThings that look wrong and aren\'t:\n'))
  const pinning = PART.slice(PART.indexOf('\n**Pinning production.**'), PART.indexOf('\n**Changing a gate.**'))
  const said = (text, words, what) => assert.ok(text.includes(words), `${what}: "${words}"`)

  // Ruling 1: alone on its line, after at most one `cd <dir> &&`; on a line with others, held, a build before it included.
  assert.match(pinning, /A pinned command runs unasked only on a line of its own, after at most one `cd <dir> &&`/)
  said(pinning, '`npm run build && ./scripts/deploy.sh prod` is held too', 'the README says a build before the deploy is held')
  said(pinning, 'run it on a line of its own, after at most one `cd <dir> &&`', 'and quotes the prompt')
  said(production, 'run it on a line of its own, after at most one `cd <dir> &&`.', 'as the production gate says it')
  for (const line of ['`cd scripts; ./deploy.sh prod`', '`pushd scripts && ./deploy.sh prod`']) said(pinning, line, 'only `cd` and only `&&` count')
  assert.match(PART, /\*\*`npm run build && \.\/scripts\/deploy\.sh prod` was held, and each command on its own line runs\.\*\*/, 'and says so among the things that look wrong and are not')

  // Ruling 2: a program named only when the line runs is held once anything is pinned; a pattern among the arguments is not.
  said(pinning, 'its program is named only when the line runs', 'the README says why')
  said(production, 'its program is named only when the line runs', 'as the production gate says it')
  for (const line of ['`./scripts/deploy.s[h] prod`', '`"$S" prod`', '`$(echo ./scripts/deploy.sh) prod`', '`bash "$SCRIPT" prod`', '`ls *.md` runs']) said(pinning, line, 'the README shows what is held and what runs')

  // Ruling 3: an index of the gate's own, built from the pinned commit, removed after, and only a committed `.gitignore` counted.
  assert.match(pinning, /judged on an index the gate builds from the pinned commit/)
  for (const words of ['`git update-index --skip-worktree`', '`--assume-unchanged`', 'an edit of the same size with its time put back', '`.git/info/exclude`', '`core.excludesFile`', 'a `.gitignore` nobody committed counts as a new file itself']) said(pinning, words, 'what no longer hides a change under a pin')
  for (const words of ['GIT_INDEX_FILE', "'--exclude-per-directory=.gitignore'", "'read-tree', commit", 'rmSync(made']) said(production, words, 'as the production gate builds it')
  assert.ok(!production.includes('--exclude-standard'), 'and no exclude file of the checkout is read')
  said(asker, '{ ...process.env, ...added, LC_ALL: ', 'the shared git asker adds what it is handed, before what it sets itself')

  // Ruling 4: how git reaches the remote and how the hook starts are stated, and named as the work of #18 · [Task] The harness itself
  // cannot be switched off without sudo, under which a person can rely on the harness being there.
  for (const words of ['`GIT_SSH_COMMAND`', '`core.sshCommand`', '`PATH`', '`NODE_OPTIONS`', '#18 · [Task] The harness itself cannot be switched off without sudo']) said(unseen, words, 'what the hook rests on, and the task that owns it')

  // What still gets through, each form named: a filter git runs, and the wrappers rulings 1 and 2 do not hold.
  for (const words of ['`filter.<name>.clean`', '`.git/info/attributes`']) said(unseen, words, 'a filter that hands git the committed bytes')
  for (const words of [
    '`printf … > /tmp/w.sh && sh /tmp/w.sh`',
    '`ln -s scripts/deploy.sh d && ./d prod`',
    '`cp scripts/deploy.sh /tmp/x.sh && /tmp/x.sh prod`',
    "`alias d='./scripts/deploy.sh prod'; d`",
    '`PATH=./scripts:$PATH deploy.sh prod`',
    '`bash -c "$CMD"`, `eval "$CMD"`, with `CMD` set before the line',
    '`./scripts/deploy.sh pro?`',
    '`(sleep 30; echo … >> scripts/deploy.sh) &`',
  ]) said(unseen, words, 'a form that still gets through')

  // What the README said before the rulings, and is no longer true under a pin.
  assert.doesNotMatch(unseen, /typed in a\s+checkout that meets its pin, is judged on the files as they were and runs/)
  assert.doesNotMatch(unseen, /\*\*What the checkout's own git is told not to look at\.\*\*/)
  assert.doesNotMatch(unseen, /production command\s+spelled with a pattern the shell fills in \(`\.\/scripts\/deploy\.s\[h\] prod`/)
})

test("the README says, beside the other limits of a pin, what Bear's ruling of 2026-11-12 on #16 · [Task] Only a root-owned file can soften an approval gate changed: under a pin a checkout that uses filters cannot be compared to the pinned commit and is held, a Git LFS checkout among them, in the words the hook uses", () => {
  const production = readFileSync(join(PLUGIN_ROOT, 'lib', 'gates', 'production.mjs'), 'utf8')
  const unseen = PART.slice(PART.indexOf('\nWhat the gates do not see:\n'), PART.indexOf('\nThings that look wrong and aren\'t:\n'))
  const pinning = PART.slice(PART.indexOf('\n**Pinning production.**'), PART.indexOf('\n**Changing a gate.**'))
  const limits = pinning.slice(pinning.indexOf('\nWhat listing a command in a pin costs:\n'))
  const said = (text, words, what) => assert.ok(text.includes(words), `${what}: "${words}"`)

  assert.match(limits, /\n- \*\*A checkout that uses filters\.\*\*/, 'a limit of its own, beside the others')
  for (const words of ['the checkout uses filters', 'so it cannot be compared to the pinned commit']) {
    said(limits, words, 'the README quotes the hook')
    said(production, words, 'as the production gate says it')
  }
  for (const words of ['`filter.<name>.clean`', '`filter.<name>.process`', '`.git/info/attributes`', '`.gitattributes`', 'Git LFS', 'held for a person', 'never starts the filter', 'still refused']) said(limits, words, 'what makes a filter, and what the gate does')

  // Under a pin a filter no longer gets an edit through; with nothing pinned it still does, and the README says so.
  assert.doesNotMatch(unseen, /A filter that hands git the committed bytes makes an edited file read as\s+unchanged, and the pinned command runs with the edit/)
  said(unseen, 'With nothing pinned, a filter', 'what a filter still hides')
})

test("the README says, beside the other limits of a pin, exactly which conversions hold a checkout under a pin (the orchestrator, under Bear's ruling of 2026-11-12 on #16 · [Task] Only a root-owned file can soften an approval gate): `ident`, `text`, `eol`, `crlf`, `working-tree-encoding` and `core.autocrlf`, only where a file on disk is not byte for byte the committed one, in the words the hook uses", () => {
  const production = readFileSync(join(PLUGIN_ROOT, 'lib', 'gates', 'production.mjs'), 'utf8')
  const unseen = PART.slice(PART.indexOf('\nWhat the gates do not see:\n'), PART.indexOf('\nThings that look wrong and aren\'t:\n'))
  const pinning = PART.slice(PART.indexOf('\n**Pinning production.**'), PART.indexOf('\n**Changing a gate.**'))
  const limits = pinning.slice(pinning.indexOf('\nWhat listing a command in a pin costs:\n'))
  const said = (text, words, what) => assert.ok(text.includes(words), `${what}: "${words}"`)

  const start = limits.indexOf('\n- **A checkout git converts files in.**')
  assert.ok(start !== -1, 'a limit of its own, beside the others')
  const after = limits.slice(start + 1).search(/\n(?:- |\n)/)
  const bullet = limits.slice(start, after === -1 ? undefined : start + 1 + after)
  for (const words of ['the checkout converts files', 'so it cannot be compared to the pinned commit']) {
    said(bullet, words, 'the README quotes the hook')
    said(production, words, 'as the production gate says it')
  }
  for (const words of ['`ident`', '`text`', '`eol`', '`crlf`', '`working-tree-encoding`', '`core.autocrlf`']) said(bullet, words, 'each conversion that holds a checkout')
  for (const words of ['byte for byte', '`* text=auto`', 'held for a person', 'a second time', 'still refused']) said(bullet, words, 'when it holds, when it does not, and what it costs')
  said(unseen, 'With nothing pinned, a conversion', 'what a conversion still hides')
})

test("the README says what the orchestrator's settlements of 2026-11-12 on #16 · [Task] Only a root-owned file can soften an approval gate changed, in the words the hook uses: a pinned checkout git cannot list in the 64 MiB read of one answer is held as too large to compare, and under a pin `core.fileMode=false` and `core.symlinks=false` count only where the filesystem lacks exec bits or links", () => {
  const production = readFileSync(join(PLUGIN_ROOT, 'lib', 'gates', 'production.mjs'), 'utf8')
  const asker = readFileSync(join(PLUGIN_ROOT, 'lib', 'git.mjs'), 'utf8')
  const unseen = PART.slice(PART.indexOf('\nWhat the gates do not see:\n'), PART.indexOf('\nThings that look wrong and aren\'t:\n'))
  const pinning = PART.slice(PART.indexOf('\n**Pinning production.**'), PART.indexOf('\n**Changing a gate.**'))
  const limits = pinning.slice(pinning.indexOf('\nWhat listing a command in a pin costs:\n'))
  const said = (text, words, what) => assert.ok(text.includes(words), `${what}: "${words}"`)

  const start = limits.indexOf('\n- **A checkout too large to compare.**')
  assert.ok(start !== -1, 'a limit of its own, beside the others')
  const after = limits.slice(start + 1).search(/\n(?:- |\n)/)
  const bullet = limits.slice(start, after === -1 ? undefined : start + 1 + after)
  said(bullet, 'the checkout is too large to compare to the pinned commit', 'the README quotes the hook')
  said(production, 'the checkout is too large to compare to the pinned commit', 'as the production gate says it')
  said(bullet, '64 MiB', 'how much of one answer is read')
  said(asker, 'ANSWER_MAX_MIB = 64', 'as `git.mjs` reads it')
  for (const words of ['30,000 files', 'held for a person', 'still refused']) said(bullet, words, 'what fits, what it costs')

  const index = pinning.slice(pinning.indexOf('\nWith a pin, "nothing uncommitted" is judged on an index'), pinning.indexOf('\nWhat git can be made to say of a checkout'))
  for (const words of ['`core.fileMode=false`', '`core.symlinks=false`', 'the way `git init` does', 'a changed exec bit', 'a link replaced by a file that holds its target', 'counts as a change', "the checkout's setting stands"]) said(index, words, 'what the gate tries, and what then counts')
  said(index, 'the checkout is set not to see exec bits or links', 'the README quotes the hook where the filesystem cannot be tried')
  said(production, 'the checkout is set not to see exec bits or links', 'as the production gate says it')
  said(unseen, 'With nothing pinned, `core.fileMode=false` and `core.symlinks=false`', 'what they still hide')
})

test("the README says what the orchestrator's rulings of 2026-11-12 on #16 · [Task] Only a root-owned file can soften an approval gate changed, in the words the hook uses: the refusal of an unseen exec bit or link says how to put it back, and a pinned checkout the gates hook cannot compare within `HARNESS_GIT_BUDGET_MS` is held for a person", () => {
  const production = readFileSync(join(PLUGIN_ROOT, 'lib', 'gates', 'production.mjs'), 'utf8')
  const asker = readFileSync(join(PLUGIN_ROOT, 'lib', 'git.mjs'), 'utf8')
  const pinning = PART.slice(PART.indexOf('\n**Pinning production.**'), PART.indexOf('\n**Changing a gate.**'))
  const limits = pinning.slice(pinning.indexOf('\nWhat listing a command in a pin costs:\n'))
  const said = (text, words, what) => assert.ok(text.includes(words), `${what}: "${words}"`)

  const index = pinning.slice(pinning.indexOf('\nWith a pin, "nothing uncommitted" is judged on an index'), pinning.indexOf('\nWhat git can be made to say of a checkout'))
  for (const words of ['`git config core.fileMode true`', '`git config core.symlinks true`', '`git checkout --`', 'a file that also holds an edit']) said(index, words, 'how the refusal says to put them back')

  const start = limits.indexOf('\n- **A checkout that cannot be compared in time.**')
  assert.ok(start !== -1, 'a limit of its own, beside the others')
  const after = limits.slice(start + 1).search(/\n(?:- |\n)/)
  const bullet = limits.slice(start, after === -1 ? undefined : start + 1 + after)
  said(bullet, 'the checkout could not be compared to the pinned commit in time', 'the README quotes the hook')
  said(production, 'the checkout could not be compared to the pinned commit in time', 'as the production gate says it')
  for (const words of ['`HARNESS_GIT_BUDGET_MS`', '15 seconds', 'held for a person', 'the remote is not asked']) said(bullet, words, 'what the budget is, and what it costs')
  said(asker, 'BUDGET_MS = 15000', 'as `git.mjs` sets it')

  const row = README.split('\n').find((line) => line.startsWith('| `HARNESS_GIT_BUDGET_MS` |'))
  assert.ok(row?.includes('the rules hooks and the gates hook'), `the settings row covers both hooks: ${row}`)
})
