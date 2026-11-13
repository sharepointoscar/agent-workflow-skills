/**
 * The harness settings a person wrote, for the place a session is working in.
 *
 * Two files, both optional. `<harness home>/config.json` is the person's, and
 * holds everywhere. `<repo root>/.claude/harness.json` holds for one
 * repository. Each top-level key belongs to one concern, which reads and
 * checks its own part: `rules` today, `retry`, `gates` and `check` as those
 * are built. Both files are written by the account an agent runs as, so a
 * concern lets each only tighten: the person-wide file what the root-owned
 * file (`lib/gates/root-settings.mjs`) or the default sets, and a repository's
 * what those set. For that the loader gives each file's own values as well as
 * the two merged.
 *
 * A file that is missing is not a problem. A file that is there and wrong is
 * never silent: it is ignored whole, so what it meant to set stays at its
 * default, and the reason is logged and returned as a sentence for the hook
 * to pass on.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { harnessHome, logError, tildify } from './home.mjs'
import { ask, GitSilent } from './rules/ask.mjs'

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * The two files settings are read from for `cwd`. `repo` is `null` when `cwd`
 * is not inside a git work tree.
 */
export function configFiles(cwd) {
  const root = repoTop(cwd)
  return { person: join(harnessHome(), 'config.json'), repo: root ? join(root, '.claude', 'harness.json') : null }
}

/**
 * The top of the work tree `cwd` is in, or `null`. Git is asked; when git gives
 * no answer, the top is the nearest directory up from `cwd` that holds a
 * `.git`, so a repository's settings still apply while git is stalled.
 */
function repoTop(cwd) {
  if (!cwd || !existsSync(cwd)) return null
  try {
    return ask(cwd, 'rev-parse', '--show-toplevel')
  } catch (error) {
    if (!(error instanceof GitSilent)) throw error
  }
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir
    if (dirname(dir) === dir) return null
  }
}

/** The object in one settings file, or why it cannot be used. A missing file is neither. */
function readFile(path) {
  const named = tildify(path)
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return { value: null, problem: null }
    return { value: null, problem: `The harness settings file ${named} could not be read (${error.code ?? error.message}), so it was ignored.` }
  }
  let value
  try {
    value = JSON.parse(text)
  } catch (error) {
    return { value: null, problem: `The harness settings file ${named} is not valid JSON (${error.message}), so it was ignored.` }
  }
  if (!isPlainObject(value)) return { value: null, problem: `The harness settings file ${named} does not hold a JSON object, so it was ignored.` }
  return { value, problem: null }
}

/**
 * `over` laid on `base`: where both hold an object under a key the two are
 * merged the same way, otherwise `over` wins. A key named `__proto__` is
 * dropped, so no file can change what a settings object inherits.
 */
function merge(base, over) {
  const out = {}
  for (const source of [base, over]) {
    for (const [key, value] of Object.entries(source)) {
      if (key === '__proto__') continue
      out[key] = isPlainObject(value) ? merge(isPlainObject(out[key]) ? out[key] : {}, value) : value
    }
  }
  return out
}

/**
 * The settings for `cwd`, with what was wrong with the files.
 *
 * Returns `{ config, own, problems, files }`. `config` is the two files
 * merged, the repository's over the person's key by key: what they say, not
 * what holds where a file may only tighten. `own` is `{ person, repo }`, each
 * file's object as it is, `null` for a file that is missing or ignored; a
 * concern that lets both files only tighten judges from `own` (every rule:
 * `ruleModes`; the round limit: `limitOf`) or reads each file in `files` on
 * its own (the retry limit: `retryLimit`; every gate: `gateSettings`), with
 * the root-owned file read beside them. `problems` is one sentence per file that was ignored,
 * already written to the error log; `files` is what `configFiles` returns. A hook that refuses or
 * warns puts `problems` in what it tells the agent, so that a rule nobody
 * meant to be on is explained where it bites.
 *
 * Never throws because of git: when git gives no answer, the repository's
 * file is looked for by its `.git` (see `repoTop`).
 */
export function readConfig(cwd) {
  const files = configFiles(cwd)
  let config = {}
  const own = { person: null, repo: null }
  const problems = []
  for (const which of ['person', 'repo']) {
    const file = files[which]
    if (!file) continue
    const { value, problem } = readFile(file)
    if (problem) {
      problems.push(problem)
      logError('config', new Error(problem), { file })
    }
    if (value) {
      own[which] = merge({}, value)
      config = merge(config, value)
    }
  }
  return { config, own, problems, files }
}

/**
 * The merged settings for `cwd` as one plain object, for a hook that only
 * wants the values: `loadConfig(cwd).retry`. A file that was ignored is
 * logged; use `readConfig` to be told about it as well.
 */
export function loadConfig(cwd) {
  return readConfig(cwd).config
}
