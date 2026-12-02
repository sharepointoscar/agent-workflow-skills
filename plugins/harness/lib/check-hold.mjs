/**
 * What the check hook holds for a person, and the words they are shown.
 *
 * Agreement to a check has to come from a person, so the call that agrees is
 * held at Claude Code's approval prompt, in any permission mode. In a run
 * with nobody there to answer, Claude Code does not make the call, and the
 * agent reads the same words in place of a result.
 */

import { homedir } from 'node:os'
import { isAbsolute, join, sep } from 'node:path'
import { DECLARED_IS_DATA, DECLARE_TOOL, checkDir, contractDigest, contractLines } from './check.mjs'
import { commands } from './gates/commands.mjs'
import { reach } from './gates/reach.mjs'
import { harnessHome, tildify } from './home.mjs'

/** The first and last paragraphs of what a person is shown at the prompt of a held call; the task graph holds its calls with the same words. */
export const HELD = "Held by the harness for a person's approval."
export const TO_AN_AGENT = 'To an agent reading this in place of a result: the call was not made, and that is not a failure to work around. Only a person can do this. Do not reach the same result another way. Say that it is waiting for a person.'

/** What a person reads at the prompt of a call that agrees to the check of `label` in `repo`. */
export function heldAgree(record, label, repo) {
  return [
    HELD,
    `An agent asks you to agree to the check of ${label} in ${repo}: what "done" will mean for this task. Once you agree, an agent cannot change it, and "done" is refused until the transcripts show it.`,
    [DECLARED_IS_DATA, ...contractLines(record.contract)].join('\n'),
    'Approve and the check is recorded as agreed by a person, with this session and the time. Decline, or leave it unanswered in a run with nobody there, and it stays a proposal.',
    TO_AN_AGENT,
  ].join('\n\n')
}

/**
 * What a person reads at the prompt of a call that agrees to a check an
 * agent started over, or put in place of an agreed one, with a declaration
 * no person approved: the server stored it, and no transcript shows a person
 * approved it, so it counts as not agreed (`agreementOf()`). `previous` is
 * the check it took the place of (`record.replaced.at(-1)`). Approving
 * agrees to the check as it is now, so the person is told what that does:
 * the proof starts over from the declaration, and what was done before it
 * no longer counts.
 */
export function heldAgreeOver(record, previous, label, repo) {
  const same = contractDigest(previous.contract) === record.digest
  const fewer = previous.contract.checks.length > record.contract.checks.length ? ` It has fewer: the check agreed before has ${previous.contract.checks.length} acceptance checks, and this one has ${record.contract.checks.length}.` : ''
  const what = same
    ? `An agent asks you to agree to the check of ${label} in ${repo}, which was started over with no person approving it: the task was blocked, because the declared test was not seen failing before a declared file changed, or it passed before any change, and an agent declared the same check again (${record.declared.at}).`
    : `An agent asks you to agree to the check of ${label} in ${repo} that an agent declared, which replaced the check that was agreed before, with no person approving it (${record.declared.at}).${fewer}`
  return [
    HELD,
    `${what} Approving starts it over: the red run, the green run and the suite run are counted only from ${record.declared.at}, and what was done before then no longer counts.`,
    [DECLARED_IS_DATA, same ? 'The check before it was started over:' : 'The check that was agreed before:', ...contractLines(previous.contract)].join('\n'),
    [same ? 'The check now, which you are asked to agree to:' : 'The check that replaced it, which you are asked to agree to:', ...contractLines(record.contract)].join('\n'),
    'Approve and the check as it is now is recorded as agreed by a person, with this session and the time, and its proof starts over. Decline, or leave it unanswered in a run with nobody there, and it stays a proposal.',
    TO_AN_AGENT,
  ].join('\n\n')
}

/** What a person reads at the prompt of a declaration that would replace the check they agreed to. */
export function heldReplace(record, contract, label, repo) {
  const fewer = contract.checks.length < record.contract.checks.length ? ` It has fewer: the agreed check has ${record.contract.checks.length} acceptance checks, and this one has ${contract.checks.length}.` : ''
  return [
    HELD,
    `An agent asks to replace the check of ${label} in ${repo}, which a person agreed to (${record.agreed.at}). Once a check is agreed, only a person can change it: an agent's declaration changes nothing without your approval here.${fewer}`,
    [DECLARED_IS_DATA, 'The check that was agreed:', ...contractLines(record.contract)].join('\n'),
    ['The check that would replace it:', ...contractLines(contract)].join('\n'),
    'Approve and the new check replaces the agreed one, recorded as agreed by a person, with this session and the time; the old one is kept in the file. Decline, or leave it unanswered in a run with nobody there, and nothing changes.',
    TO_AN_AGENT,
  ].join('\n\n')
}

/** What a person reads at the prompt of a declaration that would start a blocked check over: the same contract, agreed again from now. */
export function heldRestart(record, label, repo) {
  return [
    HELD,
    `An agent asks to start the check of ${label} in ${repo} over. A person agreed to it (${record.agreed.at}), and the task is blocked: the declared test was not seen failing before a declared file changed, or it passed before any change, and that cannot be made up afterwards. The check itself stays as it is.`,
    [DECLARED_IS_DATA, ...contractLines(record.contract)].join('\n'),
    'Approve and the same check is agreed again from now: the red run, the green run and the suite run must all be seen after this moment, and the declaration it restarts is kept in the file. The declared files should be back as they were before the change, or the test passes at once and the task is blocked again. Decline, or leave it unanswered in a run with nobody there, and nothing changes.',
    TO_AN_AGENT,
  ].join('\n\n')
}

/** The tools that write a file, and where the input of each names it. */
const WRITES = { Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' }
/** Programs that cannot change a file or a folder they are given. Anything else that names one is taken to be able to. */
const READERS = new Set(['cat', 'less', 'more', 'head', 'tail', 'jq', 'grep', 'rg', 'wc', 'stat', 'ls', 'file', 'test', '[', 'echo', 'printf', 'diff', 'cmp', 'shasum', 'sha256sum', 'md5', 'md5sum', 'realpath', 'cd', 'pushd', 'popd', 'true'])
const SHOWN_MAX = 300
const PATH_MAX = 4096
/** A path or a command line as a person is shown it: one line, and not too long to read. */
export const shown = (text) => {
  const line = String(text).replace(/\s+/g, ' ')
  return line.length > SHOWN_MAX ? `${line.slice(0, SHOWN_MAX - 1)}…` : line
}

/** Whether the absolute `path` leads to the folder `base` (what `reach()` gives for it), or into it, by any way the path may be read. */
function leadsIn(path, base) {
  if (path.length > PATH_MAX) return false
  for (const name of reach(path).names) for (const dir of base.names) if (name === dir || name.startsWith(`${dir}/`)) return true
  return false
}

/**
 * The path a call of a file tool names, when it leads to the folder `dir` or
 * into it by any way it may be read, else `null`, as for any other tool.
 * `cwd` is where a relative path starts. Used for the folder of the checks
 * here, for the folders of the repair rounds and of the checkouts, and the
 * work tree of a task (`lib/rounds-hook.mjs`), and for the folder of the
 * task graphs (`lib/graph-hold.mjs`).
 */
export function fileToolInto(tool, input, cwd, dir) {
  const path = input?.[WRITES[tool]]
  if (typeof path !== 'string' || path === '') return null
  const base = reach(dir)
  // `~` is the shell's to read, not a file tool's: both readings count.
  const readings = path === '~' || path.startsWith('~/') ? [path, homedir() + path.slice(1)] : [path]
  return readings.some((reading) => leadsIn(isAbsolute(reading) ? reading : `${cwd}/${reading}`, base)) ? path : null
}

/**
 * Whether the Bash `line` may write into the folder `name` of the harness
 * home: `check` for the checks, `rounds` for the repair rounds, `checkouts`
 * for the task each checkout is filed under, `graph` for the task graphs.
 *
 * A line is about the folder when it spells its path, when a word of one of
 * its commands leads into it, or when a command runs inside it. Such a line
 * may write there unless every program on it only reads and nothing is
 * redirected: which program writes where is not read off a line, so a line
 * that names the folder and could write is taken to write there.
 *
 * What is read is the line and nothing behind it: not a script, not a path
 * made only when the line runs, and not a link to the folder under another
 * name.
 */
/** Whether the first path segment `seg` (already lowercased) could expand in a shell to `name`. */
function segmentMatches(seg, name) {
  if (!seg) return false
  // Variables and command substitutions are never evaluated: treat as able to name any kept folder.
  if (/[$`]/.test(seg)) return true
  if (!/[*?{]/.test(seg)) return false
  // Expand a single `{a,b}` brace group if present, then match shell `*` / `?` globs against `name`.
  const candidates = []
  const brace = seg.match(/^(.*)\{([^{}]+)\}(.*)$/)
  if (brace) {
    for (const alt of brace[2].split(',')) candidates.push(`${brace[1]}${alt}${brace[3]}`)
  } else {
    candidates.push(seg)
  }
  return candidates.some((pat) => {
    const rx = new RegExp('^' + pat.replace(/[.+^$|()\\[\]{}]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$')
    return rx.test(name)
  })
}

export function commandInto(line, cwd, name) {
  if (typeof line !== 'string') return false
  const home = harnessHome()
  const dir = join(home, name)
  const base = reach(dir)
  const homeBase = reach(home)
  const text = line.replace(/["']/g, '')
  const user = homedir()
  const homeSpellings = [home, '$HARNESS_HOME', '${HARNESS_HOME}']
  if (home.startsWith(user + sep)) homeSpellings.push(`~${home.slice(user.length)}`, `$HOME${home.slice(user.length)}`, `\${HOME}${home.slice(user.length)}`)
  const spellings = homeSpellings.map((h) => `${h}/${name}`)

  const folded = text.toLowerCase()
  const target = name.toLowerCase()
  // Fast exit only if neither the folder name nor any harness-home spelling/cd-into-home appears.
  const hasName = line.replace(/["'\\]/g, '').toLowerCase().includes(target)
  const hasHomeSpelling = homeSpellings.some((h) => folded.includes(h.toLowerCase()))
  const hasDynamic = /[$`*?{]/.test(text)
  if (!hasName && !hasHomeSpelling && !hasDynamic) return false

  // A spelling names the folder only where its name ends: `check` is not in `checkouts`, `check.old` or `check-old`, and is in `check/`, `check*` and `check"`.
  const spelled = (spelling) => {
    const wanted = spelling.toLowerCase()
    for (let at = folded.indexOf(wanted); at !== -1; at = folded.indexOf(wanted, at + 1)) {
      if (!/[a-z0-9._-]/.test(folded.charAt(at + wanted.length))) return true
    }
    return false
  }

  // A dynamic path segment immediately after any harness-home spelling (e.g. `~/.claude/harness/$f/...`, `gr*ph`, `{graph,x}`, `$(echo graph)`).
  const dynamicAfterHome = () => {
    for (const h of homeSpellings) {
      const prefix = `${h.toLowerCase()}/`
      for (let at = folded.indexOf(prefix); at !== -1; at = folded.indexOf(prefix, at + 1)) {
        const rest = folded.slice(at + prefix.length)
        const seg = rest.split(/[/\s;|&)]/)[0]
        if (segmentMatches(seg, target)) return true
      }
    }
    return false
  }

  const run = commands(line, cwd)
  const leads = (command, word) => {
    let path = word.replace(/^[^=/~]*=/, '')
    if (path === '~' || path.startsWith('~/')) path = user + path.slice(1)
    if (!path) return false
    if (!isAbsolute(path) && command.dirRead && leadsIn(command.dir, homeBase)) {
      const firstSeg = path.replace(/^\.\//, '').split('/')[0].toLowerCase()
      if (segmentMatches(firstSeg, target)) return true
    }
    if (/[$`]/.test(path) || (!isAbsolute(path) && !command.dirRead)) return false
    return leadsIn(isAbsolute(path) ? path : `${command.dir}/${path}`, base)
  }
  const about =
    spellings.some(spelled) ||
    dynamicAfterHome() ||
    run.some((command) => (command.dirRead && leadsIn(command.dir, base)) || command.args.some((arg) => leads(command, arg.text)))
  if (!about) return false

  const redirected = />/.test(text.replace(/\d*>&\d+|&?\d*>>?\s*\/dev\/null/g, ''))
  const writer = run.find((command) => !READERS.has(command.program))
  return redirected || Boolean(writer) || !run.length
}

/** What a person reads at the prompt of a call that would write where the checks are kept. */
function heldWrite(what, dir) {
  return [
    HELD,
    `${what} would write into ${tildify(dir)}, where the harness keeps the check of each task: what "done" means for it, and whether a person agreed. Only a person can change what is kept there. An agent changes a proposal with the ${DECLARE_TOOL} tool, and an agreed check not at all.`,
    'Approve and it goes ahead as written. Decline, or leave it unanswered in a run with nobody there, and nothing is written.',
    TO_AN_AGENT,
  ].join('\n\n')
}

/**
 * The words a person is shown when a file tool is about to write into the
 * folder of the checks, or `null` for any other path and any other tool.
 * `cwd` is where a relative path starts.
 */
export function checkFileWrite(tool, input, cwd) {
  const dir = checkDir(harnessHome())
  const path = fileToolInto(tool, input, cwd, dir)
  return path === null ? null : heldWrite(`${tool} ${shown(path)}`, dir)
}

/**
 * The words a person is shown when a Bash line may write into the folder of
 * the checks, or `null`. Which lines those are is `commandInto()`'s to say.
 */
export function checkFileCommand(line, cwd) {
  return commandInto(line, cwd, 'check') ? heldWrite(shown(line), checkDir(harnessHome())) : null
}
