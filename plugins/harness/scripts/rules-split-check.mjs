#!/usr/bin/env node
/**
 * Proves that a split of the global rules lost nothing.
 *
 *     node scripts/rules-split-check.mjs --source ~/.claude/CLAUDE.md --staged <folder> [--expect-references N]
 *
 * `<folder>` holds the split as it would be installed under `~/.claude/`:
 * `CLAUDE.md`, `rules-detail/*.md` (topics the topics hook hands over),
 * `rules/*.md` (rules Claude Code loads for the paths in their frontmatter),
 * and any other Markdown file bound elsewhere, such as a repository's
 * `CLAUDE.md`. `ruled-removed.json`, when it is there, lists the blocks a
 * person ruled removed: `[{ "sha256": "<of the block>", "ruling": "<who, when, what>" }]`.
 *
 * The rules are compared block by block: a run of lines with no blank line
 * in it, where a line starting `- `, `## ` or `@`, no deeper than the line
 * the block before it started on, also starts a new block. Each is read
 * without the indentation its lines share and, in a staged file, without its
 * frontmatter. It passes only when:
 *
 * - every block of the source is in exactly one staged file, or is a block
 *   a ruling removed and in none;
 * - every staged block is a block of the source;
 * - within each staged file, the blocks keep the source's order;
 * - a block that changed changed only by references. A change is a run of
 *   removed and added words, two runs with at most two words between them
 *   being one change, and each is a reference: it removes nothing but the
 *   pointers `above`, `below`, `here` and `this file`, and adds at most 15
 *   words that name the rule's file in backticks, as it will be installed
 *   (`~/.claude/...`), a file that is in the split. A pointer that stays,
 *   such as "stage 2", and only gains its file is a reference too. With
 *   `--expect-references`, there are exactly that many;
 * - every detail file reads as a topic the hook takes, something calls for
 *   it, and it fits in one hook answer, measured by the hook's own code;
 * - every path-scoped rule names its paths;
 * - the root `CLAUDE.md` holds the topics map, between its two marker lines,
 *   exactly as `topicsMap` writes it from the staged detail files: a line
 *   for each, and nothing else. No other staged file holds one. The map is
 *   left out of the block comparison; every line outside it is compared.
 *
 * Sizes are in characters as JavaScript counts them (UTF-16 code units), as
 * Claude Code's limit on hook text is. It prints what it found, and exits 1
 * when anything above does not hold.
 */

import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { HOOK_TEXT_LIMIT, TOPICS_MAP_BEGIN, TOPICS_MAP_END, answerSize, fitsInOneAnswer, loadTopics, parseDetail, splitFrontmatter, topicsMap } from '../lib/topics.mjs'

const count = (n) => n.toLocaleString('en-US')
/** The pointers a reference may remove: words that named a place in the one rules file the split cuts up. */
const POINTERS = [['above'], ['below'], ['here'], ['this', 'file']]
const MOST_WORDS_PER_REFERENCE = 15
/** Two runs of changed words with at most this many words between them are one change. */
const NEAR = 2

/** The words of `removed` that are not pointers, read in order: `this file` only together. */
function notPointers(removed) {
  const lost = []
  for (let k = 0; k < removed.length;) {
    const pointer = POINTERS.find((words) => words.every((word, w) => removed[k + w]?.toLowerCase() === word))
    if (pointer) k += pointer.length
    else lost.push(removed[k++])
  }
  return lost
}

function usage(message) {
  process.stderr.write(`${message}\nusage: node scripts/rules-split-check.mjs --source <CLAUDE.md> --staged <folder> [--expect-references N]\n`)
  process.exit(2)
}

function readArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (!['--source', '--staged', '--expect-references'].includes(flag)) usage(`unknown argument: ${flag}`)
    if (i + 1 >= argv.length) usage(`${flag} needs a value`)
    args[flag.slice(2)] = argv[++i]
  }
  if (!args.source || !args.staged) usage('--source and --staged are both required')
  if (args['expect-references'] !== undefined && !/^\d+$/.test(args['expect-references'])) usage('--expect-references takes a whole number')
  return { source: args.source, staged: args.staged, expected: args['expect-references'] === undefined ? null : Number(args['expect-references']) }
}

/* ---- Blocks ---- */

/**
 * The blocks of `text`, each with the line it starts on (counting from 1,
 * plus `offset`). A run of lines with no blank line in it is cut where a
 * line starts `- `, `## ` or `@` no deeper than the line the block before it
 * started on, so a sub-section's list is cut the same under its rule and
 * moved out from under it, and a list nested deeper stays with its item.
 */
function blocksOf(text, offset = 0) {
  const blocks = []
  let block = null
  text.split('\n').forEach((line, index) => {
    if (line.trim() === '') {
      block = null
      return
    }
    const indent = line.length - line.trimStart().length
    if (block === null || (indent <= block.indent && /^(- |## |@)/.test(line.slice(indent)))) {
      block = { lines: [], line: index + 1 + offset, indent }
      blocks.push(block)
    }
    block.lines.push(line)
  })
  return blocks.map(({ lines, line }) => ({ text: dedent(lines), line }))
}

const indentOf = (lines) => Math.min(...lines.filter((line) => line.trim() !== '').map((line) => line.length - line.trimStart().length))

function dedent(lines) {
  const indent = indentOf(lines)
  return lines.map((line) => line.slice(indent)).join('\n')
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const snippet = (text) => {
  const first = text.split('\n')[0]
  return first.length > 140 ? `${first.slice(0, 140)}…` : first
}

/* ---- Words ---- */

const tokensOf = (text) => text.match(/`[^`]*`|[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*|\S/gu) ?? []

/** The words, read as written, with no space before closing marks and none after opening ones. */
function spoken(tokens) {
  let out = ''
  for (const token of tokens) {
    if (out === '' || /^[)\].,:;!?]$/.test(token) || /[([]$/.test(out)) out += token
    else out += ` ${token}`
  }
  return out
}

/**
 * The changes that turn `a` into `b`: runs of removed and added words, two
 * runs with at most `NEAR` words between them being one change. Each is
 * `{ removed, added, before, after }`: the words it removes and adds, and the
 * whole stretch as it reads before and after, the words between included.
 */
function diff(a, b) {
  const n = a.length
  const m = b.length
  const table = Array.from({ length: n + 1 }, () => new Int32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
  const changes = []
  let change = null
  let between = []
  const step = (removed, token) => {
    if (change !== null && between.length > NEAR) {
      changes.push(change)
      change = null
    }
    if (change === null) change = { removed: [], added: [], before: [], after: [] }
    else {
      change.before.push(...between)
      change.after.push(...between)
    }
    between = []
    if (removed) {
      change.removed.push(token)
      change.before.push(token)
    } else {
      change.added.push(token)
      change.after.push(token)
    }
  }
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      if (change !== null) between.push(a[i])
      i++
      j++
    } else if (j < m && (i === n || table[i][j + 1] >= table[i + 1][j])) step(false, b[j++])
    else step(true, a[i++])
  }
  if (change !== null) changes.push(change)
  return changes
}

function similarity(a, b) {
  const x = new Set(a)
  const y = new Set(b)
  let both = 0
  for (const token of x) if (y.has(token)) both++
  return both / Math.max(1, x.size + y.size - both)
}

/* ---- The staged files ---- */

function markdownFiles(dir) {
  const found = []
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((p, q) => p.name.localeCompare(q.name))) {
      const path = join(folder, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.toLowerCase().endsWith('.md')) found.push(path)
    }
  }
  walk(dir)
  return found
}

/** Where a reference's file is in the staging folder, or `null` when it does not name one there. */
function stagedPathOf(reference, staged) {
  const inner = reference.slice(1, -1)
  if (!inner.startsWith('~/.claude/') || !inner.toLowerCase().endsWith('.md')) return null
  const path = join(staged, inner.slice('~/.claude/'.length))
  try {
    return statSync(path).isFile() ? path : null
  } catch {
    return null
  }
}

/* ---- The check ---- */

function main() {
  const { source, staged, expected } = readArgs(process.argv.slice(2))
  const problems = []
  const lines = []
  const say = (line = '') => lines.push(line)

  const sourceText = readFileSync(source, 'utf8')
  const sourceBlocks = blocksOf(sourceText).map((block, index) => ({ ...block, index, removed: null, places: [] }))

  // Each staged file, without its frontmatter, and what it says it is.
  const files = []
  const details = []
  let map = null
  for (const path of markdownFiles(staged)) {
    const name = relative(staged, path).split(sep).join('/')
    let text = readFileSync(path, 'utf8')
    const file = { name, path, text, blocks: [], summary: '' }
    files.push(file)
    // Only where something installs it is a rule kept: anywhere else, it is lost when the split is installed.
    // A detail file in a folder inside rules-detail/ is named below, where the detail files are read the hook's way.
    if (!/^(CLAUDE\.md|rules\/[^/]+\.md|rules-detail\/.+\.md|repos\/[^/]+\/[^/]+\/CLAUDE\.md)$/i.test(name)) {
      problems.push(`${name} is not a place rules are installed from: a staged rules file is CLAUDE.md, rules/*.md, rules-detail/*.md or repos/<owner>/<repo>/CLAUDE.md`)
    }
    let body = text
    let offset = 0
    const markers = text.split('\n').filter((line) => line === TOPICS_MAP_BEGIN || line === TOPICS_MAP_END).length
    if (name === 'CLAUDE.md') {
      // The topics map: read here, checked once every detail file is read, and left out of the blocks.
      const all = text.split('\n')
      const begins = all.flatMap((line, k) => (line === TOPICS_MAP_BEGIN ? [k] : []))
      const ends = all.flatMap((line, k) => (line === TOPICS_MAP_END ? [k] : []))
      if (begins.length === 1 && ends.length === 1 && ends[0] > begins[0]) {
        map = { first: begins[0] + 1, lines: all.slice(begins[0] + 1, ends[0]) }
        text = all.map((line, k) => (k >= begins[0] && k <= ends[0] ? '' : line)).join('\n')
        body = text
      } else if (begins.length + ends.length > 0) {
        problems.push(`CLAUDE.md must hold one topics map, between one line ${TOPICS_MAP_BEGIN} and one line ${TOPICS_MAP_END} after it`)
      }
    } else if (markers > 0) {
      problems.push(`${name} holds a topics map, and only CLAUDE.md may`)
    }
    try {
      const split = splitFrontmatter(text, name.startsWith('rules/') ? ['paths', 'description'] : ['topic', 'title', 'commands', 'tools', 'paths', 'prompts'])
      if (split.values !== null) {
        body = split.body
        offset = text.slice(0, text.indexOf(body)).split('\n').length - 1
      }
      if (name.startsWith('rules-detail/')) {
        const topic = { ...parseDetail(text), file: `~/.claude/${name}` }
        details.push({ topic, file: name })
        for (const warning of topic.warnings) problems.push(`${name}: ${warning}`)
        const triggers = topic.commands.length + topic.tools.length + topic.paths.length + topic.prompts.length
        if (triggers === 0) problems.push(`${name}: nothing calls for it: its frontmatter names no commands, tools, paths or prompts`)
        if (!fitsInOneAnswer(topic)) problems.push(`${name} is too long for one hook answer: its rules are ${count(topic.body.length)} characters, and the answer that hands them over would be ${count(answerSize(topic))} of ${count(HOOK_TEXT_LIMIT)}`)
        file.summary = `topic ${topic.topic}   rules ${count(topic.body.length)}   answer ${count(answerSize(topic))} of ${count(HOOK_TEXT_LIMIT)}   commands ${topic.commands.length}, tools ${topic.tools.length}, paths ${topic.paths.length}, prompts ${topic.prompts.length}`
      } else if (name.startsWith('rules/')) {
        const paths = split.values?.paths
        const list = Array.isArray(paths) ? paths : paths ? [paths] : []
        for (const warning of split.warnings) problems.push(`${name}: ${warning}`)
        if (list.length === 0) problems.push(`${name} has no paths in its frontmatter, so Claude Code would load it at launch for every file`)
        file.summary = `paths ${list.join(', ')}   rules ${count(body.length)}`
      } else if (name === 'CLAUDE.md' && map !== null) {
        file.summary = `rules ${count(body.trim().length)}   topics map ${count([TOPICS_MAP_BEGIN, ...map.lines, TOPICS_MAP_END].join('\n').length)}`
      } else {
        file.summary = `rules ${count(body.length)}`
      }
    } catch (error) {
      problems.push(`${name}: ${error.message}`)
    }
    file.blocks = blocksOf(body, offset).map((block) => ({ ...block, file: name, source: null }))
  }
  const stagedBlocks = files.flatMap((file) => file.blocks)

  // The detail files as the hook reads them: only those directly in rules-detail/, and one file for each topic.
  // A file it would not load is never handed over, so it fails, and the map is the one written from what it loads.
  const hook = loadTopics(join(staged, 'rules-detail'))
  const stagedName = (file) => relative(staged, file.startsWith('~/') ? join(homedir(), file.slice(2)) : file).split(sep).join('/')
  for (const problem of hook.problems) {
    const message = `${stagedName(problem.file)}: ${problem.error}`
    if (!problems.includes(message)) problems.push(message)
  }
  const loaded = hook.topics.map((topic) => ({ topic, file: stagedName(topic.file) }))
  for (const { file } of details) {
    if (loaded.some((detail) => detail.file === file)) continue
    if (file.split('/').length > 2) problems.push(`${file} is in a folder inside rules-detail/, and the hook reads only the files directly in it, so these rules are never handed over`)
    else if (!hook.problems.some((problem) => stagedName(problem.file) === file)) problems.push(`${file} is not loaded by the hook, so these rules are never handed over`)
  }

  // A trigger goes into the topics map every session reads: one that reads as a sentence carries rule text there.
  for (const { topic, file } of loaded) {
    for (const key of ['commands', 'tools', 'paths', 'prompts']) {
      for (const value of topic[key]) if (/[.!?](\s|$)/.test(value)) problems.push(`${file}: its ${key} trigger "${value}" reads as a sentence, and it would go into the topics map every session reads, as words the source does not have`)
    }
  }

  // The topics map, against the one the builder writes from the detail files the hook loads.
  const wanted = topicsMap(loaded).split('\n').slice(1, -1)
  if (map === null && details.length > 0 && files.some((file) => file.name === 'CLAUDE.md') && !problems.some((p) => p.startsWith('CLAUDE.md must hold one topics map'))) {
    problems.push(`CLAUDE.md has no topics map: it must hold one, between a line ${TOPICS_MAP_BEGIN} and a line ${TOPICS_MAP_END}, with a line for each detail file`)
  }
  if (map !== null) {
    map.lines.forEach((line, k) => {
      if (!wanted.includes(line)) problems.push(`A line of the topics map matches no staged detail file (CLAUDE.md:${map.first + k + 1}):\n      ${line.trim() === '' ? '(a blank line)' : line}`)
    })
    for (const { file } of loaded) {
      const line = wanted.find((w) => w.includes(`\`~/.claude/${file}\``))
      const times = map.lines.filter((l) => l === line).length
      if (times === 0) problems.push(`The topics map does not list \`~/.claude/${file}\`, as the builder writes it, so a session starts without knowing of it`)
      else if (times > 1) problems.push(`The topics map lists \`~/.claude/${file}\` ${times} times`)
    }
    const listed = map.lines.filter((line) => wanted.includes(line))
    if (listed.length === wanted.length && new Set(listed).size === wanted.length && listed.some((line, k) => line !== wanted[k])) problems.push('The topics map is not in the order the builder writes it, by the names of the files')
  }

  // The blocks a person ruled removed.
  const rulingsPath = join(staged, 'ruled-removed.json')
  let rulings = []
  try {
    rulings = JSON.parse(readFileSync(rulingsPath, 'utf8'))
    if (!Array.isArray(rulings)) throw new Error('it is not a list')
  } catch (error) {
    if (error.code !== 'ENOENT') problems.push(`ruled-removed.json cannot be read: ${error.message}`)
    rulings = []
  }
  for (const ruling of rulings) {
    const matches = sourceBlocks.filter((block) => sha256(block.text) === ruling?.sha256)
    if (matches.length === 0) problems.push(`A ruled removal matches no block of the source: ${ruling?.sha256} (${ruling?.ruling ?? 'no ruling given'})`)
    else if (matches.length > 1) problems.push(`A ruled removal matches ${matches.length} blocks of the source: ${ruling.sha256}`)
    else matches[0].removed = String(ruling.ruling ?? '')
  }

  // Blocks staged word for word.
  const byText = new Map()
  for (const block of sourceBlocks) byText.set(block.text, [...(byText.get(block.text) ?? []), block])
  for (const block of stagedBlocks) {
    const candidates = byText.get(block.text)
    if (!candidates) continue
    const free = candidates.find((candidate) => candidate.places.length === 0) ?? candidates[0]
    free.places.push(block)
    block.source = free
  }

  // The references a person ruled: each the source's words and the staged words that replace them.
  const referencesPath = join(staged, 'ruled-references.json')
  let ruledReferences = []
  let noReferencesFile = false
  try {
    ruledReferences = JSON.parse(readFileSync(referencesPath, 'utf8'))
    if (!Array.isArray(ruledReferences)) throw new Error('it is not a list')
  } catch (error) {
    if (error.code === 'ENOENT') noReferencesFile = true
    else problems.push(`ruled-references.json cannot be read: ${error.message}`)
    ruledReferences = []
  }
  const occurrences = (text, words) => {
    let n = 0
    for (let at = text.indexOf(words); at !== -1; at = text.indexOf(words, at + words.length)) n++
    return n
  }
  const ruled = ruledReferences.flatMap((ruling) => {
    const { before, after } = ruling ?? {}
    const shown = `${JSON.stringify(before)} → ${JSON.stringify(after)} (${ruling?.ruling ?? 'no ruling given'})`
    if (typeof before !== 'string' || before === '' || typeof after !== 'string' || after === '' || before === after) {
      problems.push(`A ruled reference must give the source's words as "before" and the different staged words as "after": ${shown}`)
      return []
    }
    const places = sourceBlocks.flatMap((block) => Array(occurrences(block.text, before)).fill(block))
    if (places.length === 0) {
      problems.push(`A ruled reference matches no place in the source: ${shown}`)
      return []
    }
    if (places.length > 1) {
      problems.push(`A ruled reference matches ${places.length} places in the source, so which it rules cannot be told: ${shown}`)
      return []
    }
    return [{ before, after, ruling: String(ruling.ruling ?? ''), shown, block: places[0], settled: false }]
  })

  // Blocks that changed: each paired with the source block most like it.
  const unplacedSource = sourceBlocks.filter((block) => block.places.length === 0 && block.removed === null)
  const unplacedStaged = stagedBlocks.filter((block) => block.source === null)
  const pairs = []
  for (const s of unplacedSource) for (const t of unplacedStaged) {
    const score = similarity(tokensOf(s.text), tokensOf(t.text))
    if (score >= 0.5) pairs.push({ s, t, score })
  }
  pairs.sort((p, q) => q.score - p.score)
  const references = []
  for (const { s, t } of pairs) {
    if (s.places.length > 0 || t.source !== null) continue
    s.places.push(t)
    t.source = s
    t.changed = true
    const where = `source line ${s.line}, ${t.file}:${t.line}`
    const changes = diff(tokensOf(s.text), tokensOf(t.text))
    // The rulings for this block: settled here, whatever is found, so a block already reported is not reported twice.
    const rulings = ruled.filter((ruling) => ruling.block === s)
    for (const ruling of rulings) ruling.settled = true
    if (changes.length === 0) {
      problems.push(`A block differs only in its spacing (${where}):\n      ${snippet(t.text)}`)
      continue
    }
    const shown = changes.map((change) => `${change.before.length ? `      - ${spoken(change.before)}\n` : ''}${change.after.length ? `      + ${spoken(change.after)}` : ''}`.trimEnd()).join('\n')
    const refs = changes.length
    const why = []
    for (const change of changes) {
      const lost = notPointers(change.removed)
      const paths = change.added.filter((token) => /^`[^`]*\.md`$/i.test(token))
      if (lost.length > 0) why.push(`it loses words that are not a pointer ("above", "below", "here", "this file"): ${spoken(lost)}`)
      if (paths.length === 0) why.push(`it names no file in backticks where it adds ${change.added.length === 0 ? 'nothing' : `"${spoken(change.added)}"`}`)
      if (change.added.length > MOST_WORDS_PER_REFERENCE) why.push(`it adds ${change.added.length} words, more than ${MOST_WORDS_PER_REFERENCE} for one reference`)
      for (const path of paths) if (stagedPathOf(path, staged) === null) why.push(`${path} names no staged file`)
    }
    if (why.length > 0) {
      problems.push(`A block changed, and it is not a reference change (${where}): ${why.join('; ')}\n${shown}`)
      continue
    }
    // Only a change a person ruled is a reference: the block with its rulings applied must be the staged block.
    let ruledText = s.text
    for (const ruling of rulings) ruledText = ruledText.replace(ruling.before, () => ruling.after)
    if (ruledText !== t.text) {
      const hint = noReferencesFile
        ? ': there is no ruled-references.json in the staged folder, where each reference a person ruled is listed'
        : rulings.length === 0
          ? ': no ruling in ruled-references.json is for this block'
          : `: with the ${rulings.length === 1 ? 'ruling' : `${rulings.length} rulings`} for this block applied, it still differs`
      problems.push(`A block changed by words no ruled reference explains (${where})${hint}\n${shown}`)
      continue
    }
    references.push({ where, shown, refs, line: s.line, rulings: rulings.map((ruling) => ruling.ruling) })
  }
  for (const ruling of ruled) if (!ruling.settled) problems.push(`A ruled reference is not in the split: ${ruling.shown}`)

  for (const block of sourceBlocks) {
    if (block.removed !== null && block.places.length > 0) problems.push(`A block is ruled removed, and still staged (source line ${block.line}; staged ${block.places.map((p) => `${p.file}:${p.line}`).join(', ')}):\n      ${snippet(block.text)}`)
    else if (block.removed === null && block.places.length === 0) problems.push(`A block of the source is in no staged file (source line ${block.line}):\n      ${snippet(block.text)}`)
    else if (block.places.length > 1) problems.push(`A block of the source is in ${block.places.length} staged places (source line ${block.line}; staged ${block.places.map((p) => `${p.file}:${p.line}`).join(', ')}):\n      ${snippet(block.text)}`)
  }
  for (const block of stagedBlocks) if (block.source === null) problems.push(`A staged block is not in the source (${block.file}:${block.line}):\n      ${snippet(block.text)}`)

  for (const file of files) {
    const order = file.blocks.filter((block) => block.source !== null).map((block) => block.source)
    for (let k = 1; k < order.length; k++) {
      if (order[k].index < order[k - 1].index) {
        problems.push(`The blocks of ${file.name} are out of the source's order: source line ${order[k - 1].line} comes before source line ${order[k].line}`)
        break
      }
    }
  }

  const total = references.reduce((sum, ref) => sum + ref.refs, 0)
  if (expected !== null && total !== expected) problems.push(`There are ${total} reference changes, and ${expected} were expected`)

  // The report.
  const removed = sourceBlocks.filter((block) => block.removed !== null && block.places.length === 0)
  say(`Source: ${source}`)
  say(`  ${sourceBlocks.length} blocks, ${count(sourceText.length)} characters`)
  say()
  say(`Staged: ${staged}`)
  const width = Math.max(...files.map((file) => file.name.length), 10)
  for (const file of files) say(`  ${file.name.padEnd(width)}   ${file.summary}   (${file.blocks.length} block${file.blocks.length === 1 ? '' : 's'}, ${count(file.text.length)} characters in the file)`)
  say()
  if (map === null) say('Topics map in CLAUDE.md: none')
  else {
    say(`Topics map in CLAUDE.md: ${map.lines.length} line${map.lines.length === 1 ? '' : 's'}, ${map.lines.length === details.length ? 'one' : 'against one'} for each of the ${details.length} detail file${details.length === 1 ? '' : 's'}`)
    for (const line of map.lines) say(`  ${line}`)
  }
  say()
  say(`Ruled removed, in no staged file: ${removed.length}`)
  for (const block of removed) say(`  source line ${block.line}: ${snippet(block.text)}\n      ruling: ${block.removed}`)
  say()
  say(`Reference changes: ${total}${expected === null ? '' : ` (expected ${expected})`}`)
  references.sort((p, q) => p.line - q.line)
  references.forEach((ref, k) => say(`  ${k + 1}. ${ref.where}${ref.refs > 1 ? `, ${ref.refs} references` : ''}\n${ref.shown}${ref.rulings.map((ruling) => `\n      ruling: ${ruling}`).join('')}`))
  say()
  const placed = sourceBlocks.filter((block) => block.places.length === 1 && block.removed === null).length
  say(`Source blocks in exactly one staged file: ${placed} of ${sourceBlocks.length - removed.length} (the other ${removed.length} ruled removed)`)
  if (problems.length > 0) {
    say()
    say('Problems:')
    for (const problem of problems) say(`  - ${problem}`)
  }
  say()
  say(`Result: ${problems.length === 0 ? 'PASS' : 'FAIL'}`)
  process.stdout.write(`${lines.join('\n')}\n`)
  process.exit(problems.length === 0 ? 0 : 1)
}

main()
