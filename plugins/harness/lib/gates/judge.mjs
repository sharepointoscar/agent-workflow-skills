/**
 * Every gate, asked about one Bash command line.
 *
 * The line is read once into the programs it would start, and each is shown
 * to the gates in the order it would run, because a later command is judged
 * by what the earlier ones leave behind: `git switch main && git push` pushes
 * `main`, whatever branch the repository is on now.
 */

import { readCommands } from './commands.mjs'
import { Repos, gitGates } from './git.mjs'
import { githubGates } from './github.mjs'
import { kubectlGates, terraformGates } from './infra.mjs'
import { ownSettingsGate } from './own-settings.mjs'
import { madeNameGate, productionGate, unreadScriptGate } from './production.mjs'

/**
 * The findings of every gate for `line`, started in `cwd`. `settings` gives
 * each repository's list of production commands.
 *
 * Reading the line cannot fail, and a gate that has recognised a command and
 * cannot judge it reports that as a finding rather than throwing. So this
 * throws only on a fault in the gates themselves, before anything was
 * recognised.
 * @returns {import('./finding.mjs').Finding[]}
 */
export function findingsFor(line, cwd, settings) {
  const repos = new Repos()
  const { commands: started, unnamed } = readCommands(line, cwd)
  const findings = [...ownSettingsGate(line, started.filter((command) => !command.unread), cwd), ...madeNameGate(unnamed, settings)]
  for (const command of started) {
    // A shell handed a script made when the line runs names no program: only the production gate has something to say about it.
    if (command.unread) {
      findings.push(...unreadScriptGate(command, repos, settings))
      continue
    }
    // Any program may be on a repository's list of production commands. It is judged by what the line leaves before it runs.
    findings.push(...productionGate(command, repos, settings))
    if (command.program === 'git') findings.push(...gitGates(command, repos, settings))
    else if (command.program === 'gh') findings.push(...githubGates(command))
    else if (command.program === 'terraform') findings.push(...terraformGates(command))
    else if (command.program === 'kubectl') findings.push(...kubectlGates(command))
  }
  return findings
}
