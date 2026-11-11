/**
 * Every gate, asked about one Bash command line.
 *
 * The line is read once into the programs it would start, and each is shown
 * to the gates in the order it would run, because a later command is judged
 * by what the earlier ones leave behind: `git switch main && git push` pushes
 * `main`, whatever branch the repository is on now.
 */

import { commands } from './commands.mjs'
import { Repos, gitGates } from './git.mjs'
import { githubGates } from './github.mjs'
import { kubectlGates, terraformGates } from './infra.mjs'

/**
 * The findings of every gate for `line`, started in `cwd`.
 *
 * Reading the line cannot fail, and a gate that has recognised a command and
 * cannot judge it reports that as a finding rather than throwing. So this
 * throws only on a fault in the gates themselves, before anything was
 * recognised.
 * @returns {import('./finding.mjs').Finding[]}
 */
export function findingsFor(line, cwd) {
  const repos = new Repos()
  const findings = []
  for (const command of commands(line, cwd)) {
    if (command.program === 'git') findings.push(...gitGates(command, repos))
    else if (command.program === 'gh') findings.push(...githubGates(command))
    else if (command.program === 'terraform') findings.push(...terraformGates(command))
    else if (command.program === 'kubectl') findings.push(...kubectlGates(command))
  }
  return findings
}
