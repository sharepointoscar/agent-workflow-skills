/**
 * The production gate: a command a repository lists as a production build or
 * deploy runs only from the default branch, level with its upstream.
 *
 * Which commands are production differs by project, so each repository lists
 * its own, in `.claude/harness.json`:
 *
 *   { "gates": { "production_commands": ["./scripts/deploy.sh prod", "terraform apply"] } }
 *
 * With no list, nothing is a deploy. An entry is a command as it is typed. A
 * command on a line is that entry when it runs the same program and carries
 * the entry's other words, in the entry's order, anywhere among its own: so
 * `terraform -chdir=live apply -auto-approve` is the entry `terraform apply`.
 * A program written with a `/` is the file it names, from the repository's
 * root, however the line reaches it (`bash scripts/deploy.sh`, `cd scripts &&
 * ./deploy.sh`, an absolute path). A program written without one is matched
 * by name.
 *
 * "Level" is judged against the upstream as it was last fetched: the gate
 * does not fetch. What a script, a Makefile target or a CI job goes on to
 * run is not seen; list the command a person types.
 */

import { existsSync, realpathSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { git } from '../git.mjs'
import { mayBe } from './commands.mjs'
import { Unsure, found, judged, unjudged } from './finding.mjs'
import { UNKNOWN, defaultBranches } from './git.mjs'

const GATE = 'production-deploy'
const real = (path) => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}
const quoted = (names) => [...names].map((name) => `\`${name}\``).join(' or ')

/**
 * Whether `command` is the production command `entry`: `'yes'`, `'no'`, or
 * the word made when the line runs that may make it so.
 */
function isEntry(entry, command, root) {
  const [program, ...rest] = entry.words
  const sameProgram = !program.includes('/')
    ? command.program === program
    : command.dirRead
      ? real(resolve(command.dir, command.words[0].text)) === real(resolve(root, program))
      : command.program === basename(program)
  if (!sameProgram) return 'no'

  let from = 0
  let maybe = null
  for (const word of rest) {
    const at = command.args.findIndex((arg, i) => i >= from && arg.exact && arg.text === word)
    if (at !== -1) {
      from = at + 1
      continue
    }
    const open = command.args.find((arg, i) => i >= from && !arg.exact && mayBe(arg, [word]))
    if (!open) return 'no'
    maybe ??= { arg: open, word }
  }
  return maybe ?? 'yes'
}

/** What stands in the way of a production command run in the repository at `root` now: a sentence, or `null` when nothing does. */
function obstacle(root, repos) {
  const branch = repos.branchAt(root)
  if (repos.lost || repos.left(root).disturbed || branch === UNKNOWN) {
    throw new Unsure('an earlier command on the line changes the repository, so the branch it will be on, and whether that branch will be level with its upstream, cannot be known before the line runs. Run the production command as a command of its own.')
  }
  const defaults = defaultBranches(root)
  if (!defaults.has(branch)) return `the repository is on ${branch ? `\`${branch}\`` : 'no branch'}, not on its default branch ${quoted(defaults)}`

  const upstream = git(root, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', `${branch}@{upstream}`) || (git(root, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`) !== null ? `origin/${branch}` : null)
  if (!upstream) return `\`${branch}\` has no upstream to be level with`
  const counts = git(root, 'rev-list', '--left-right', '--count', `refs/heads/${branch}...${upstream}`)
  const [ahead, behind] = (counts ?? '').split(/\s+/).map(Number)
  if (!Number.isInteger(ahead) || !Number.isInteger(behind)) throw new Unsure(`git could not say how far \`${branch}\` is from \`${upstream}\`.`)
  return ahead || behind ? `\`${branch}\` is not level with \`${upstream}\`: ${behind} behind, ${ahead} ahead` : null
}

/**
 * The finding of the production gate for one command, of any program.
 * `settings` gives the list for the repository the command runs in.
 * Never throws.
 */
export function productionGate(command, repos, settings) {
  const production = settings.productionFor(command.dir)
  if (!production.length) return []

  let root
  try {
    root = existsSync(command.dir) ? repos.rootOf(command.dir) : null
  } catch {
    root = null // git gives no answer: a program written with a `/` is then matched from where the line stands
  }
  let match = 'no'
  let entry
  for (entry of production) {
    match = isEntry(entry, command, root ?? command.dir)
    if (match !== 'no') break
  }
  if (match === 'no') return []

  const listed = `listed as a production command: \`${entry.text}\``
  return judged(GATE, command, () => {
    if (!command.dirRead) throw new Unsure('the directory it runs in is not spelled out on the line, so the branch it would deploy from cannot be read.')
    const top = repos.rootOf(command.dir)
    if (top === null) return found(GATE, command, `${listed}; it would run outside the repository, where there is no default branch to be on`)
    const problem = obstacle(top, repos)
    if (problem === null) return []
    if (match === 'yes') return found(GATE, command, `${listed}; ${problem}`)
    return unjudged(GATE, command, `\`${match.arg.raw}\` is made when the line runs and may be \`${match.word}\`, which would make this the production command \`${entry.text}\`, and ${problem}.`)
  })
}
