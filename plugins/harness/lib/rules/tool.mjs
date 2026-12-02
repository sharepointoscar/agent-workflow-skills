/**
 * The rules about a command an agent asks to run.
 *
 * Each check is handed the calls of one Bash command line a rule is about (its
 * git and gh calls, and those `claude-session.mjs` may refuse), as
 * `command.mjs` reads them, and returns a finding for every call that breaks
 * its rule. A check knows nothing about modes or wording: whether a finding
 * refuses, warns or is dropped is decided afterwards.
 *
 * @typedef {object} Finding
 * @property {string} rule     the rule's name in the catalog
 * @property {string} found    what broke it, as the agent wrote it
 * @property {string} instead  what to do instead, as the end of the sentence "Instead: …"
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { claudeWithoutHarness } from './claude-session.mjs'
import { aliasNotRead } from './command.mjs'
import { landsOnDefaultBranch } from './default-branch.mjs'
import { commitOptions, meansUpdate } from './git-options.mjs'

/**
 * Whether git reads a long option of `git add` as `--all`. Git takes a long
 * option cut short as far as it still names one option only, and
 * `--no-ignore-removal` is its other name for `--all` (git 2.50: `--a` and
 * `--no-ignore-r` are taken, `--no-ignore-` is refused as ambiguous).
 */
function meansAll(option) {
  const name = option.slice(2)
  return option.startsWith('--') && ((name.length >= 1 && 'all'.startsWith(name)) || (name.length >= 'no-ignore-r'.length && 'no-ignore-removal'.startsWith(name)))
}

/**
 * A path that names every file below the directory it is given in: a dot (and
 * the same place written `./` or `./.`), or a bare `*` or `**`, which the
 * shell or git expands to everything there. Quoted or not, the files staged
 * are the same. `*.md` and `src/*` name some files, and are not this.
 */
const NAMES_EVERYTHING = /^\.(?:\/\.?)*$|^(?:\.\/)*\*\*?$/

/**
 * Whether the words after `git add` stage files nobody named: a path that
 * names everything, `-A` or `--all`, or `-u` or `--update` (every tracked
 * change), under any name git gives them. `git add` has no short option that
 * takes a value, so every letter of a cluster is an option of its own.
 */
function stagesEverything(args) {
  let onlyPaths = false // after `--` every word is a path, whatever it looks like
  for (const { text, exact } of args) {
    if (!exact) continue // made at run time: not known to be any of these
    if (!onlyPaths && text === '--') onlyPaths = true
    else if (!onlyPaths && (meansAll(text) || meansUpdate(text) || /^-[A-Za-z]*[Au][A-Za-z]*$/.test(text))) return true
    else if (NAMES_EVERYTHING.test(text)) return true
  }
  return false
}

/**
 * `git add .`, `git add -A`, `git add --all`, `git add -u`, `git add *`, the
 * same through `git stage`, which is the same command, and `git commit -a`,
 * which stages every tracked change before it commits. A `git commit` that
 * only shows what it would do (`--dry-run`, `-h`, `--help`) stages nothing.
 */
function addAll(calls) {
  const findings = []
  for (const call of calls) {
    if (call.program !== 'git') continue
    if (call.unresolved) {
      findings.push(aliasNotRead(call, 'git-add-all'))
    } else if ((call.subcommand === 'add' || call.subcommand === 'stage') && stagesEverything(call.args.slice(1))) {
      findings.push({ rule: 'git-add-all', found: call.shown, instead: 'add each file by its path, as in `git add path/to/file`.' })
    } else if (call.subcommand === 'commit') {
      const asked = commitOptions(call.args.slice(1))
      if (asked.all && !asked.dryRun && !asked.help) {
        findings.push({ rule: 'git-add-all', found: call.shown, instead: 'add each file by its path, then commit without `-a`: `git add path/to/file && git commit -m "…"`.' })
      }
    }
  }
  return findings
}

/**
 * The flags of `gh pr merge` that take a value (gh 2.95 manual). The word
 * after one is its value, so `--subject "--squash"` asks for no squash.
 */
const GH_VALUE_FLAGS = new Set(['--author-email', '--body', '--body-file', '--match-head-commit', '--subject', '--repo'])
const GH_VALUE_LETTERS = 'AbFtR'
/** What gh reads as "off" after a flag's `=`. */
const OFF = new Set(['false', 'False', 'FALSE', 'f', 'F', '0'])

/** Whether the words after `gh` are `pr merge` with `--squash`, `--rebase`, `-s` or `-r` switched on. */
function squashesOrRebases(args) {
  const named = [] // the words that are neither flags nor the value of one
  const flags = new Set()
  for (let i = 0; i < args.length; i += 1) {
    const { text } = args[i]
    if (text.startsWith('--')) {
      const [name, value] = text.split(/=(.*)/s, 2)
      if (value === undefined && GH_VALUE_FLAGS.has(name)) i += 1
      else if (!OFF.has(value)) flags.add(name)
    } else if (/^-[A-Za-z]/.test(text)) {
      // Short flags may be run together; one that takes a value ends the run.
      for (let k = 1; k < text.length; k += 1) {
        if (GH_VALUE_LETTERS.includes(text[k])) {
          if (k === text.length - 1) i += 1
          break
        }
        flags.add(`-${text[k]}`)
      }
    } else {
      named.push(text)
    }
  }
  return named[0] === 'pr' && named[1] === 'merge' && ['--squash', '-s', '--rebase', '-r'].some((flag) => flags.has(flag))
}

/** The flags of `gh api` that take a value (gh manual, `gh api`), long and as single letters. */
const GH_API_VALUE_FLAGS = new Set(['--cache', '--field', '--header', '--hostname', '--input', '--jq', '--method', '--preview', '--raw-field', '--template'])
const GH_API_VALUE_LETTERS = { F: '--field', H: '--header', X: '--method', f: '--raw-field', p: '--preview', q: '--jq', t: '--template' }
/** The REST endpoint that merges a pull request (GitHub REST API, "Merge a pull request"), as `gh api` takes it. */
const MERGE_ENDPOINT = /^\/?repos\/[^/]+\/[^/]+\/pulls\/([^/]+)\/merge\/?$/
/** The GraphQL mutations that merge a pull request, now or once its checks pass, and the method each is given. */
const MERGE_MUTATIONS = /\b(?:mergePullRequest|enablePullRequestAutoMerge)\b/
const MERGE_METHOD_ARGUMENT = /\bmergeMethod\s*:\s*(\$?\w+)/g
const SQUASH_OR_REBASE = /^(?:squash|rebase)$/i

/**
 * What a `gh api` call sends: the endpoint (null when it is made at run time),
 * its fields as `{ key, value }` (`value` null when it is made at run time or
 * cannot be read), and the body it reads with `--input`, parsed, or
 * `{ unread: why }`.
 */
function apiRequest(call) {
  const words = call.args.slice(1)
  const request = { endpoint: undefined, fields: [], body: null }
  const take = (flag, word) => {
    if (!word) return
    if (flag === '--field' || flag === '--raw-field') {
      const at = word.text.indexOf('=')
      if (at < 1) return
      let value = word.exact ? word.text.slice(at + 1) : null
      // `-F key=@file` sends what the file holds.
      if (flag === '--field' && value?.startsWith('@')) value = readGiven(call, value.slice(1)) ?? null
      request.fields.push({ key: word.text.slice(0, at), value })
    } else if (flag === '--input') {
      const text = word.exact ? readGiven(call, word.text) : undefined
      if (text === undefined) request.body = { unread: `it reads the request from \`${word.raw}\`, which the harness cannot read` }
      else {
        try {
          request.body = JSON.parse(text)
        } catch {
          request.body = { unread: `the request it reads from \`${word.raw}\` is not JSON the harness can read` }
        }
      }
    }
  }
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]
    if (word.exact && word.text.startsWith('--')) {
      const [flag, value] = word.text.split(/=(.*)/s, 2)
      if (!GH_API_VALUE_FLAGS.has(flag)) continue
      if (value !== undefined) take(flag, { ...word, text: value, raw: value })
      else take(flag, words[(i += 1)])
    } else if (word.exact && /^-[A-Za-z]/.test(word.text)) {
      // Single letters may be run together; one that takes a value takes the rest of the word, or the next word.
      for (let k = 1; k < word.text.length; k += 1) {
        const flag = GH_API_VALUE_LETTERS[word.text[k]]
        if (!flag) continue
        const rest = word.text.slice(k + 1)
        if (rest) take(flag, { ...word, text: rest, raw: rest })
        else take(flag, words[(i += 1)])
        break
      }
    } else if (request.endpoint === undefined) {
      request.endpoint = word.exact ? word.text : null
    }
  }
  return request
}

/** The text `--input` or `-F key=@…` names: the file, read where the command runs, or the line's own input for `-`. Undefined when it cannot be read. */
function readGiven(call, path) {
  if (path === '-') return call.input.length ? call.input.join('\n') : undefined
  try {
    return readFileSync(resolve(call.dir, path), 'utf8')
  } catch {
    return undefined
  }
}

/**
 * Whether a `gh api` call asks GitHub to merge a pull request by squashing or
 * rebasing. Returns `{ asks }` with the method, `{ unknown: why }` when it
 * merges with a method that cannot be read, or null. Through REST it is the
 * merge endpoint with `merge_method`; at an endpoint made at run time, only a
 * merge takes a `merge_method`, so that field is enough. Through GraphQL it is
 * a merging mutation with `mergeMethod`, given in the query or as a variable.
 * A merge with no method named is a merge commit, and a query made at run
 * time is not read.
 */
function apiMergeMethod(call) {
  if (call.args[0]?.text !== 'api') return null
  const { endpoint, fields, body } = apiRequest(call)
  if (endpoint === 'graphql') {
    const query = fields.find((field) => field.key === 'query')?.value ?? (typeof body?.query === 'string' ? body.query : null)
    if (!query || !MERGE_MUTATIONS.test(query)) return null
    for (const [, given] of query.matchAll(MERGE_METHOD_ARGUMENT)) {
      if (!given.startsWith('$')) {
        if (SQUASH_OR_REBASE.test(given)) return { asks: given, of: 'a pull request' }
        continue
      }
      const name = given.slice(1)
      const field = fields.find((each) => each.key === name)
      const value = field ? field.value : body?.variables?.[name]
      if (value === null || (field === undefined && value === undefined && body?.unread)) return { unknown: `the merge method \`${given}\` is made at run time`, of: 'a pull request' }
      if (typeof value === 'string' && SQUASH_OR_REBASE.test(value)) return { asks: value, of: 'a pull request' }
    }
    return null
  }
  const merge = endpoint ? MERGE_ENDPOINT.exec(endpoint) : null
  if (endpoint && !merge) return null
  const of = merge ? `pull request ${merge[1]}` : 'a pull request'
  const field = fields.find((each) => each.key === 'merge_method')
  if (field) {
    if (field.value === null) return { unknown: 'its `merge_method` is made at run time', of }
    return SQUASH_OR_REBASE.test(field.value) ? { asks: field.value, of } : null
  }
  if (body?.unread) return merge ? { unknown: body.unread, of } : null
  const method = body?.merge_method
  return typeof method === 'string' && SQUASH_OR_REBASE.test(method) ? { asks: method, of } : null
}

/**
 * `gh pr merge` with `--squash` or `--rebase`, and the same asked of GitHub
 * through `gh api`. A merge with `--merge`, or with no method named, is not
 * this rule's business. A git alias that could not be read may run gh, so it
 * counts too.
 */
function squashOrRebase(calls) {
  const findings = []
  for (const call of calls) {
    if (call.program === 'git' && call.unresolved) {
      findings.push(aliasNotRead(call, 'pr-squash-or-rebase'))
    } else if (call.program === 'gh' && squashesOrRebases(call.args)) {
      findings.push({ rule: 'pr-squash-or-rebase', found: call.shown, instead: 'if this pull request is to be merged, the only method allowed is a merge commit: `--merge`.' })
    } else if (call.program === 'gh') {
      const api = apiMergeMethod(call)
      if (!api) continue
      const what = api.asks ? `which asks GitHub to merge ${api.of} with \`${api.asks}\`` : `which asks GitHub to merge ${api.of}, and ${api.unknown}, so the harness cannot tell it is not a squash or a rebase`
      findings.push({ rule: 'pr-squash-or-rebase', found: `${call.shown} (${what})`, instead: 'if this pull request is to be merged, the only method allowed is a merge commit: `gh pr merge <number> --merge`, or through the API `merge_method=merge` (REST) or `mergeMethod: MERGE` (GraphQL).' })
    }
  }
  return findings
}

/** Every check made on a Bash command line, in the order their findings are reported. */
export const TOOL_CHECKS = [addAll, landsOnDefaultBranch, squashOrRebase, claudeWithoutHarness]
