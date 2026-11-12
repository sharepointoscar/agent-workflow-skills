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
import { readRootSettings, rootSettingsFile } from '../lib/gates/root-settings.mjs'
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
  assert.ok(PART.includes('| Windows | none: no gate can be softened and no repository pinned |'), 'and that Windows has none')
  assert.match(PART, /No environment variable, argument or settings key moves it, `HARNESS_HOME`\s+included/)

  // The commands, as a person pastes them: the folder and the file made root's, with a mode only root can write through.
  const shell = blocks('bash').join('\n')
  assert.ok(shell.includes(`ROOT_FILE="${MAC}"   # Linux and WSL: ${LINUX}`), 'the one path the commands use is the one the hook reads')
  assert.ok(shell.includes('sudo install -d -o 0 -g 0 -m 755 "$(dirname "$ROOT_FILE")"'), 'the folder: root\'s, and not writable by group or others')
  assert.ok(shell.includes(`echo '{}' | sudo tee "$ROOT_FILE" >/dev/null`), 'the file, empty')
  assert.ok(shell.includes('sudo chown 0:0 "$ROOT_FILE" && sudo chmod 644 "$ROOT_FILE"'), 'the file: root\'s, and not writable by group or others')
  for (const line of shell.split('\n').filter((text) => /\bsudo\b/.test(text))) {
    for (const [, program] of line.matchAll(/\bsudo\s+(\S+)/g)) assert.ok(['install', 'tee', 'chown', 'chmod'].includes(program), `only a program the system came with is run as root, not \`${program}\``)
  }

  // What the commands write is a file the hook counts, with the mode the commands give it.
  const written = [...shell.matchAll(/sudo tee "\$ROOT_FILE" >\/dev\/null <<'EOF'\n([\s\S]*?)\nEOF/g)].map((match) => match[1])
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
  assert.ok(PART.includes('After `sudo chmod o+w "$ROOT_FILE"`'))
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
  const shown = refusals.find((line) => line.includes("this checkout's `origin` is"))
  assert.ok(shown, 'the README shows the refusal of the copy')
  assert.ok(shown.includes(`this checkout's \`origin\` is local:/Users/you/shop, and ${MAC} pins production to \`main\` of github.com/acme/shop: a production command runs only in a checkout of a pinned remote, on its pinned branch)`), shown)
  for (const words of ['a production command runs only in a checkout of a pinned remote, on its pinned branch', 'pins production to ']) assert.ok(production.includes(words), `the production gate says "${words}"`)

  // A pinned checkout that is not at the commit the pinned remote holds, and a pinned remote that gives no answer: the same.
  const pinned = `listed as a production command of github.com/acme/shop in ${MAC}: \`./scripts/deploy.sh prod\``
  const notThere = refusals.find((line) => line.includes('and the pinned remote github.com/acme/shop has `main` at'))
  assert.ok(notThere, 'the README shows the refusal of a checkout that is not at the commit the pinned remote holds')
  assert.match(notThere, /; `main` is at [0-9a-f]{12} here, and the pinned remote github\.com\/acme\/shop has `main` at [0-9a-f]{12}: a production command runs only from the very commit the pinned remote holds, whatever this checkout remembers of it\)$/)
  assert.ok(notThere.includes(pinned), 'and names the pin as where the command is listed')
  const silent = refusals.find((line) => line.includes('gave no answer'))
  assert.ok(silent, 'the README shows the refusal when the pinned remote gives no answer')
  assert.ok(silent.includes(`${pinned}; the pinned remote github.com/acme/shop gave no answer (git could not read from it: it cannot be reached from here, or this account may not read it), so where its \`main\` is cannot be known: a production command runs only from the commit the pinned remote itself holds)`), silent)
  for (const words of [
    'a production command runs only from the very commit the pinned remote holds, whatever this checkout remembers of it',
    'gave no answer (${why}), so where its ',
    'git could not read from it: it cannot be reached from here, or this account may not read it',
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
  assert.match(PART, /in every checkout whose `origin` is the pinned remote, whatever that checkout's own\s+`\.claude\/harness\.json` says/)
  assert.match(PART, /A repository's own list adds commands and takes none away/)
  assert.match(PART, /\*\*A copy with a changed `origin`\.\*\*/, 'the README says what a copy that names another `origin` gets')
  assert.match(PART, /has the command on no list, and it runs/, 'including what a pin does not reach')
  assert.doesNotMatch(PART, /The gate does not ask the remote\./, 'and no longer says the remote is not asked')
  assert.doesNotMatch(PART, /level with `origin\/<that branch>` as last fetched/)
})
