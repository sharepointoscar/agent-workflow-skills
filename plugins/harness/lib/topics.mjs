/**
 * Rules on demand: the topics a person keeps in `~/.claude/rules-detail/`,
 * and which of them a prompt or a tool call calls for.
 *
 * Each Markdown file in that folder is one topic. Its frontmatter says what
 * calls for it; the rest of the file is the rules, handed to the agent word
 * for word. The plugin holds no rule text of its own: it reads whatever the
 * folder holds.
 *
 *     ---
 *     topic: branches-and-commits      # required: lower-case letters, digits and dashes
 *     title: Branches and commits      # optional: the heading the rules are handed over under
 *     commands:                        # a Bash command that runs one of these
 *       - git commit
 *       - git checkout -b
 *     tools: [Agent]                   # a call to one of these tools
 *     paths: ["**\/docs/**"]           # a write, by Write, Edit, MultiEdit or NotebookEdit, to one of these
 *     prompts: [commit*, branch*]      # a prompt with one of these words or phrases
 *     ---
 *     - The rules, in Markdown.
 *
 * Everything is matched without regard to letter case.
 *
 * - A command pattern is a program, then words. The program is matched
 *   against the program each simple command of the line starts, as
 *   `readCommands` reads it: behind `cd`, `env`, `rtk`, `sh -c` and the rest.
 *   For `git` the next word is the subcommand, wherever git's own options
 *   put it, and any further words must come after it, in order. For any other
 *   program the words must appear one after another among its arguments, so
 *   `gh issue comment` is `gh -R o/r issue comment 3` and not
 *   `gh issue list --search comment`. `*` matches any run of characters.
 * - A tool pattern is matched against the tool's name. `*` matches any run.
 * - A path pattern is matched against the file a writing tool writes. One
 *   that starts with `~/` is under the home folder, one that starts with `/`
 *   is absolute, and any other is under the folder the call runs in. `**`
 *   matches any run of folders, `*` and `?` stay within one name.
 * - A prompt pattern is a word or a phrase, matched against the words of the
 *   prompt (runs of letters and digits). `*` matches any run of letters and
 *   digits, so `commit*` is "commit", "commits" and "committed", and
 *   `pull request*` is "pull request" and "pull-requests".
 *
 * Claude Code takes at most 10,000 characters from one hook; longer text is
 * filed where the agent is not asked to read it (its hooks documentation).
 * So no answer is longer than `HOOK_TEXT_LIMIT`, a topic is handed over
 * whole or not at all, and a topic too long to be handed over in one answer
 * is named instead, with where to read it.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { tildify } from './home.mjs'
import { readCommands } from './rules/command.mjs'

/** The most text Claude Code takes from one hook answer. */
export const HOOK_TEXT_LIMIT = 10000

/** The folder of detail files: `~/.claude/rules-detail`. */
export function detailFolder() {
  return join(homedir(), '.claude', 'rules-detail')
}

const KEYS = ['topic', 'title', 'commands', 'tools', 'paths', 'prompts']
const LISTS = ['commands', 'tools', 'paths', 'prompts']
const TOPIC_NAME = /^[a-z0-9][a-z0-9-]*$/

/** The tools that write a file, and where their input names it. */
const WRITING_TOOLS = { write: 'file_path', edit: 'file_path', multiedit: 'file_path', notebookedit: 'notebook_path' }

/**
 * @typedef {object} Topic
 * @property {string} topic    its name
 * @property {string} title    the heading it is handed over under
 * @property {string} file     the detail file, as a path with `~` for the home folder
 * @property {string} body     the rules, word for word
 * @property {string[]} commands
 * @property {string[]} tools
 * @property {string[]} paths
 * @property {string[]} prompts
 */

/**
 * Every topic in `dir`, and what is wrong with the files that could not be
 * read. A folder that is not there holds no topics, and nothing is wrong
 * with it. A file that cannot be read, or whose frontmatter cannot, is left
 * out and named among the problems; every other topic still loads.
 * @returns {{ topics: Topic[], problems: { file: string, error: string }[] }}
 */
export function loadTopics(dir = detailFolder()) {
  const topics = []
  const problems = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return { topics, problems }
    problems.push({ file: tildify(dir), error: `the folder of detail files cannot be read: ${error.message}` })
    return { topics, problems }
  }
  const names = entries.filter((entry) => entry.name.toLowerCase().endsWith('.md') && isFile(join(dir, entry.name), entry)).map((entry) => entry.name).sort()
  const seen = new Map()
  for (const name of names) {
    const path = join(dir, name)
    const file = tildify(path)
    let parsed
    try {
      parsed = parseDetail(readFileSync(path, 'utf8'))
    } catch (error) {
      problems.push({ file, error: error.message })
      continue
    }
    const { warnings, ...topic } = parsed
    for (const warning of warnings) problems.push({ file, error: warning })
    if (seen.has(topic.topic)) {
      problems.push({ file, error: `it names the topic "${topic.topic}", which ${seen.get(topic.topic)} already names, so it is left out` })
      continue
    }
    seen.set(topic.topic, file)
    topics.push({ ...topic, file })
  }
  return { topics, problems }
}

/** Whether a folder entry is a file, following a link to one. */
function isFile(path, entry) {
  if (entry.isFile()) return true
  if (!entry.isSymbolicLink()) return false
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/**
 * The topic a detail file defines. Throws, saying why, when its frontmatter
 * cannot be read or names no topic. Keys the harness does not read are
 * reported as warnings and the file still loads.
 */
export function parseDetail(text) {
  const { values, warnings, body } = splitFrontmatter(text, KEYS)
  if (values === null) throw new Error('it has no frontmatter, so it names no topic: the file must start with a line "---"')
  const topic = values.topic
  if (typeof topic !== 'string' || topic === '') throw new Error('its frontmatter names no topic: add a line "topic: <name>"')
  if (!TOPIC_NAME.test(topic)) throw new Error(`its topic "${topic}" is not a name the harness takes: lower-case letters, digits and dashes only`)
  const title = typeof values.title === 'string' && values.title !== '' ? values.title : topic
  const lists = {}
  for (const key of LISTS) {
    const value = values[key]
    lists[key] = (value === undefined ? [] : Array.isArray(value) ? value : [value]).map((item) => String(item).trim()).filter(Boolean)
  }
  return { topic, title, body, ...lists, warnings }
}

/* ---- The topics map ---- */

/** The line before the topics map in the root `CLAUDE.md`. */
export const TOPICS_MAP_BEGIN = '<!-- harness:topics-map:begin -->'

/** The line after it. */
export const TOPICS_MAP_END = '<!-- harness:topics-map:end -->'

/**
 * The topics map's line for one detail file: its topic, the file as it is
 * installed, and what calls for it, in the words of its frontmatter.
 * `file` is the file's path under `~/.claude/`, such as `rules-detail/commits.md`.
 */
export function topicsMapLine(topic, file) {
  const calls = [
    topic.commands.join(', '),
    topic.tools.length > 0 ? `calls to ${topic.tools.join(', ')}` : '',
    topic.paths.length > 0 ? `writes to ${topic.paths.join(', ')}` : '',
    topic.prompts.length > 0 ? `prompts with ${topic.prompts.join(', ')}` : '',
  ].filter(Boolean)
  return `- The \`${topic.topic}\` rules are in \`~/.claude/${file}\`, handed over by the harness on: ${calls.length > 0 ? calls.join('; ') : 'nothing'}.`
}

/**
 * The whole topics map, markers included: a line for each of `details`
 * (`{ topic, file }`, `topic` as `parseDetail` reads it), in the order of
 * their files' names.
 */
export function topicsMap(details) {
  const lines = [...details].sort((p, q) => (p.file < q.file ? -1 : p.file > q.file ? 1 : 0)).map(({ topic, file }) => topicsMapLine(topic, file))
  return [TOPICS_MAP_BEGIN, ...lines, TOPICS_MAP_END].join('\n')
}

/**
 * A Markdown file's frontmatter and the text after it. `values` is `null`
 * when the file has none. `known` is the keys its reader takes: any other is
 * named in `warnings`. Throws when the frontmatter never ends or a line of it
 * cannot be read.
 * @returns {{ values: object | null, warnings: string[], body: string }}
 */
export function splitFrontmatter(text, known) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/)
  if (lines[0].trim() !== '---') return { values: null, warnings: [], body: lines.join('\n').trimEnd() }
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---')
  if (end === -1) throw new Error('its frontmatter never ends: no second line "---" closes it')
  const { values, warnings } = readFrontmatter(lines.slice(1, end), known)
  return { values, warnings, body: lines.slice(end + 1).join('\n').replace(/^\n+/, '').trimEnd() }
}

/**
 * The frontmatter's keys, read as the part of YAML a detail file needs: a
 * key with a value, a key with a list in brackets, and a key followed by
 * `- item` lines. Values may be quoted, and `#` starts a comment outside
 * quotes. Throws on a line it cannot read.
 */
function readFrontmatter(lines, known) {
  const values = {}
  const warnings = []
  let list = null
  lines.forEach((raw, index) => {
    const line = stripComment(raw).trimEnd()
    if (line.trim() === '') return
    const item = /^\s+-\s+(.*)$/.exec(line) ?? /^-\s+(.*)$/.exec(line)
    if (item && list) {
      list.push(unquote(item[1].trim()))
      return
    }
    const pair = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line)
    if (!pair) throw new Error(`line ${index + 2} of its frontmatter cannot be read: ${JSON.stringify(raw)}`)
    const [, key, rest] = pair
    if (!known.includes(key)) warnings.push(`its frontmatter has a key "${key}" that is not read: the keys read are ${known.join(', ')}`)
    if (rest === '') {
      list = []
      values[key] = list
    } else if (rest.startsWith('[')) {
      if (!rest.endsWith(']')) throw new Error(`line ${index + 2} of its frontmatter opens a list with "[" and does not close it`)
      values[key] = splitFlow(rest.slice(1, -1))
      list = null
    } else {
      values[key] = unquote(rest.trim())
      list = null
    }
  })
  // A key with nothing after it and no items below is an empty value, not an empty list.
  for (const [key, value] of Object.entries(values)) if (Array.isArray(value) && value.length === 0 && (key === 'topic' || key === 'title')) values[key] = ''
  return { values, warnings }
}

/** The line without a `#` comment that is not inside quotes. */
function stripComment(line) {
  let quote = null
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      if (c === quote) quote = null
    } else if (c === '"' || c === "'") quote = c
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i)
  }
  return line
}

/** The items of a list in brackets, split at commas outside quotes. */
function splitFlow(text) {
  const items = []
  let current = ''
  let quote = null
  for (const c of text) {
    if (quote) {
      if (c === quote) quote = null
      current += c
    } else if (c === '"' || c === "'") {
      quote = c
      current += c
    } else if (c === ',') {
      items.push(current)
      current = ''
    } else current += c
  }
  items.push(current)
  return items.map((item) => unquote(item.trim())).filter((item) => item !== '')
}

function unquote(text) {
  if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) return text.slice(1, -1)
  return text
}

/* ---- What calls for a topic ---- */

const escape = (text) => text.replace(/[.+^${}()|[\]\\]/g, '\\$&')

/** A pattern in which `*` is any run of characters and `?` any one. */
function anyRun(pattern) {
  return new RegExp(`^${escape(pattern).replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'isu')
}

/** A word pattern in which `*` is any run of letters and digits. */
function wordRun(pattern) {
  return new RegExp(`^${escape(pattern).replace(/\*/g, '[\\p{L}\\p{N}]*').replace(/\?/g, '[\\p{L}\\p{N}]')}$`, 'iu')
}

/** A path pattern in which `**` is any run of folders, and `*` and `?` stay within one name. */
function pathRun(pattern) {
  let out = ''
  for (let i = 0; i < pattern.length; ) {
    if (pattern.startsWith('**/', i)) {
      out += '(?:.*/)?'
      i += 3
    } else if (pattern.startsWith('/**', i) && i + 3 === pattern.length) {
      out += '(?:/.*)?'
      i += 3
    } else if (pattern.startsWith('**', i)) {
      out += '.*'
      i += 2
    } else if (pattern[i] === '*') {
      out += '[^/]*'
      i += 1
    } else if (pattern[i] === '?') {
      out += '[^/]'
      i += 1
    } else {
      out += escape(pattern[i])
      i += 1
    }
  }
  return new RegExp(`^${out}$`, 'iu')
}

/** The words of a prompt or a prompt pattern. */
const wordsOf = (text, keep = '') => String(text ?? '').split(new RegExp(`[^\\p{L}\\p{N}${keep}]+`, 'u')).filter(Boolean)

/** Whether the phrase `pattern` is among the words of `prompt`. */
function promptCallsFor(pattern, words) {
  const phrase = wordsOf(pattern, '*?').map(wordRun)
  if (phrase.length === 0) return false
  for (let start = 0; start + phrase.length <= words.length; start++) {
    if (phrase.every((word, offset) => word.test(words[start + offset]))) return true
  }
  return false
}

/** The topics a prompt calls for, in the order of their files. */
export function topicsForPrompt(topics, prompt) {
  const words = wordsOf(prompt)
  return topics.filter((topic) => topic.prompts.some((pattern) => promptCallsFor(pattern, words)))
}

/** Whether a command, as `readCommands` reads it, runs what `pattern` names. */
function commandCallsFor(pattern, command) {
  const [program, ...rest] = pattern.trim().split(/\s+/)
  if (!program || !anyRun(program).test(command.program ?? '')) return false
  if (rest.length === 0) return true
  const args = (command.args ?? []).map((arg) => arg.text ?? '')
  if (String(command.program).toLowerCase() === 'git') {
    if (!command.subcommand || !anyRun(rest[0]).test(command.subcommand)) return false
    let at = 1
    for (const word of rest.slice(1).map(anyRun)) {
      while (at < args.length && !word.test(args[at])) at++
      if (at === args.length) return false
      at++
    }
    return true
  }
  const words = rest.map(anyRun)
  for (let start = 0; start + words.length <= args.length; start++) {
    if (words.every((word, offset) => word.test(args[start + offset]))) return true
  }
  return false
}

/** Whether a path pattern covers `file`, resolved from `cwd`. */
function pathCallsFor(pattern, file, cwd) {
  const home = homedir()
  const absolute = pattern === '~' ? home : pattern.startsWith('~/') ? join(home, pattern.slice(2)) : isAbsolute(pattern) ? pattern : join(cwd, pattern)
  return pathRun(absolute).test(file)
}

/**
 * The topics a tool call calls for, in the order of their files: by the
 * commands of a Bash line, by the tool's name, and by the file a writing
 * tool writes.
 */
export function topicsForCall(topics, { tool_name: tool, tool_input: input, cwd }) {
  const name = String(tool ?? '')
  const here = typeof cwd === 'string' && cwd !== '' ? cwd : process.cwd()
  let commands = null
  const commandsOf = () => {
    if (commands === null) commands = name === 'Bash' && typeof input?.command === 'string' ? readCommands(input.command, here) : []
    return commands
  }
  const key = WRITING_TOOLS[name.toLowerCase()]
  const written = key && typeof input?.[key] === 'string' && input[key] !== '' ? resolve(here, input[key]) : null
  return topics.filter(
    (topic) =>
      topic.tools.some((pattern) => anyRun(pattern).test(name)) ||
      (written !== null && topic.paths.some((pattern) => pathCallsFor(pattern, written, here))) ||
      (topic.commands.length > 0 && commandsOf().some((command) => topic.commands.some((pattern) => commandCallsFor(pattern, command)))),
  )
}

/* ---- The text handed over ---- */

const OWN_RULES = "They are the person's own rules, kept in ~/.claude/rules-detail/ and handed over by the harness plugin they installed. Follow them as you follow the rules in CLAUDE.md."

/** What the prompt hook's text starts with. */
export const PROMPT_LEAD = `The harness added the rules below because this prompt calls for their topic. ${OWN_RULES}`

/** What the backstop's refusal starts with. */
export const HOLD_LEAD = `The harness held this call back once, so that you read the rules it needs first. Nothing was run. Read the rules below, then make the same call again: it is not held back for these rules again in this conversation. This is not a failure and not a refusal to work around. ${OWN_RULES}`

/** What a call made at the same time as the one held back with its rules is answered: those rules are in that call's answer. */
export const SAME_TIME_LEAD = 'The harness held this call back, so that the rules it needs are read before it runs. Nothing was run. You made it at the same time as another call that was held back with those rules: read them in that call\'s answer, then make this call again.'

/** What a call is answered, once, when the hook cannot find it in the agent's transcript in time. */
export const NOT_FOUND_LEAD = 'The harness held this call back once more: it could not find this call in the conversation yet, so it cannot tell whether the rules it needs were read before it. Nothing was run. They are in the answer to an earlier call that was held back with them. Make this call again: it is not held back for this reason again in this conversation.'

/** A refusal that points to the rules handed over elsewhere: `lead`, then the topics, named. */
export const pointTo = (lead, topics) => `${lead}\n\nThe rules it needs: ${topics.map((topic) => `${topic.title} (${topic.file})`).join('; ')}.`

const LONGEST_LEAD = [PROMPT_LEAD, HOLD_LEAD].reduce((a, b) => (a.length >= b.length ? a : b))

const count = (n) => n.toLocaleString('en-US')

/** A topic as it is handed over. */
export const sectionOf = (topic) => `## ${topic.title} (${topic.file})\n\n${topic.body}`

/** Whether a topic can be handed over whole in one answer, beside the longest lead. */
export function fitsInOneAnswer(topic) {
  return `${LONGEST_LEAD}\n\n${sectionOf(topic)}`.length <= HOOK_TEXT_LIMIT
}

/** The size, in characters, of the longest answer that hands over `topic` alone. */
export function answerSize(topic) {
  return `${LONGEST_LEAD}\n\n${sectionOf(topic)}`.length
}

/** What the agent is handed in place of a topic too long for one answer. */
const tooLongSection = (topic) =>
  `## ${topic.title} (${topic.file})\n\nThis topic's rules are ${count(topic.body.length)} characters, more than one hook answer can hold, so none of them are here. Before you go on, read the whole file with the Read tool: ${topic.file}`

/** What the person and the error log are told of a topic too long for one answer. */
export const tooLongMessage = (topic) =>
  `${topic.file} is ${count(topic.body.length)} characters of rules: with the note the harness puts around them, that is more than the ${count(HOOK_TEXT_LIMIT)} characters Claude Code takes from one hook, so the agent was told to read the file itself. Shorten it, or split it into two topics.`

/**
 * One answer for `topics`, in order, at most `HOOK_TEXT_LIMIT` characters:
 * each topic whole, a topic too long for any answer named with where to read
 * it, and those that do not fit beside the others named as coming `later`.
 * When even that note does not fit beside the first topic, the first goes out
 * without it: the rest are not marked as handed over, so they still come.
 * @returns {{ text: string, handed: Topic[], tooLong: Topic[], later: Topic[] }}
 */
export function compose(topics, lead, later) {
  const sections = topics.map((topic) => ({ topic, tooLong: !fitsInOneAnswer(topic) }))
  for (let keep = sections.length; keep >= 1; keep--) {
    const handed = sections.slice(0, keep)
    const left = sections.slice(keep).map((s) => s.topic)
    const body = [lead, ...handed.map((s) => (s.tooLong ? tooLongSection(s.topic) : sectionOf(s.topic)))].join('\n\n')
    const notes = left.length === 0 ? [''] : [
      `Not here, because one hook answer holds at most ${count(HOOK_TEXT_LIMIT)} characters: ${left.map((topic) => `${topic.title} (${topic.file})`).join('; ')}. ${later}`,
      `Not here, because one hook answer holds at most ${count(HOOK_TEXT_LIMIT)} characters: ${left.length === 1 ? 'one more topic' : `${left.length} more topics`}. ${later}`,
    ]
    for (const note of notes) {
      const text = note === '' ? body : `${body}\n\n${note}`
      if (text.length <= HOOK_TEXT_LIMIT) return { text, handed: handed.map((s) => s.topic), tooLong: handed.filter((s) => s.tooLong).map((s) => s.topic), later: left }
    }
    // The first topic alone fits beside the lead, so it goes out even when no note about the rest fits beside it.
    if (keep === 1) return { text: body, handed: handed.map((s) => s.topic), tooLong: handed.filter((s) => s.tooLong).map((s) => s.topic), later: left }
  }
  return { text: lead, handed: [], tooLong: [], later: topics }
}
