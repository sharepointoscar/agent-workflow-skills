/**
 * The gates about infrastructure: destroying what Terraform manages, making
 * Terraform forget a resource, and deleting a Kubernetes namespace.
 *
 * All three are read off the words of the command and ask nothing of the
 * machine. A word made when the line runs is known only as far as it is
 * typed: `terraform apply -var-file="$ENV.tfvars"` cannot be a destroy and is
 * left alone, `terraform apply $FLAGS` can, and is held as not judged.
 *
 * Terraform also takes options from two variables, `TF_CLI_ARGS` and
 * `TF_CLI_ARGS_apply`, and adds them to its command line. They are read where
 * the line shows them: typed in front of the command, or set or exported
 * earlier on the line. Set before the session started, they are not seen.
 *
 * Not seen here: applying a plan file that was saved by `terraform plan
 * -destroy`, `kubectl delete -f` on a manifest that holds a namespace, and
 * the same programs under another name (`tofu`, `terragrunt`, an alias `k`).
 */

import { mayBe, typedStart } from './commands.mjs'
import { found, unjudged } from './finding.mjs'

/* terraform */

const DESTROY_FLAGS = ['-destroy', '--destroy']
/** Every way Terraform reads "true" in `-destroy=<value>`. Anything else is false, or an error that applies nothing. */
const TRUE = ['1', 't', 'T', 'true', 'TRUE', 'True']
/** Every way of typing an option that makes an apply a destroy: `-destroy`, `--destroy`, `-destroy=true`. */
const DESTROYS = DESTROY_FLAGS.flatMap((flag) => [flag, ...TRUE.map((value) => `${flag}=${value}`)])
/** The variables whose words Terraform adds to the command line of an apply. */
const APPLY_OPTIONS_FROM = ['TF_CLI_ARGS', 'TF_CLI_ARGS_apply']
/** A word that is an option as far as it is typed: `-auto-approve`, and `-chdir="$STACK"` too. */
const isOption = (word) => typedStart(word).startsWith('-')

/**
 * The findings of the Terraform gates for one command, which is known to be a
 * `terraform` command. Never throws.
 */
export function terraformGates(command) {
  // Terraform's options before its command (`-chdir=…`, `-version`) are each one word.
  const words = command.args
  let i = 0
  while (words[i] && isOption(words[i])) i += 1
  const action = words[i]
  const rest = words.slice(i + 1)
  if (!action) return []

  if (!action.exact) {
    const gates = [mayBe(action, ['destroy', 'apply']) && 'terraform-destroy', mayBe(action, ['state']) && 'terraform-state-rm'].filter(Boolean)
    return unjudged(gates, command, "terraform's command is made when the line runs, so it cannot be told apart from a destroy or a `state rm`.")
  }

  if (action.text === 'destroy') return found('terraform-destroy', command)
  if (action.text === 'apply') {
    if (rest.some((word) => word.exact && DESTROYS.includes(word.text))) return found('terraform-destroy', command)
    // Options Terraform is handed in a variable are split into words by Terraform itself.
    const handed = APPLY_OPTIONS_FROM.flatMap((name) => [command.set.get(name), command.env.get(name)].filter(Boolean).map((value) => ({ name, ...value })))
    const destroys = handed.find((value) => value.exact && value.text.split(/\s+/).some((option) => DESTROYS.includes(option.replace(/["']/g, ''))))
    if (destroys) return found('terraform-destroy', command, `\`${destroys.name}\` is set to \`${destroys.text}\` on the line, and Terraform adds it to the command`)
    const maybe = rest.find((word) => !word.exact && mayBe(word, DESTROYS))
    if (maybe) return unjudged('terraform-destroy', command, `\`${maybe.raw}\` is made when the line runs and may be \`-destroy\`.`)
    const unread = handed.find((value) => !value.exact)
    return unread ? unjudged('terraform-destroy', command, `\`${unread.name}\` is made when the line runs, Terraform adds it to the command, and it may hold \`-destroy\`.`) : []
  }
  if (action.text === 'state') {
    const operation = rest.find((word) => !isOption(word))
    if (!operation) return []
    if (!operation.exact) return mayBe(operation, ['rm']) ? unjudged('terraform-state-rm', command, `\`${operation.raw}\` is made when the line runs and may be \`rm\`.`) : []
    return operation.text === 'rm' ? found('terraform-state-rm', command) : []
  }
  return []
}

/* kubectl */

const NAMESPACE_KINDS = ['namespace', 'namespaces', 'ns']
/** kubectl's flags whose next word is their value, when the value is not joined on with `=`. */
const KUBECTL_FLAGS_WITH_VALUE = new Set([
  // for every kubectl command
  '--as', '--as-group', '--as-uid', '--cache-dir', '--certificate-authority', '--client-certificate', '--client-key', '--cluster', '--context', '--kubeconfig', '--log-flush-frequency', '-n', '--namespace', '--password', '--profile', '--profile-output', '--request-timeout', '-s', '--server', '--tls-server-name', '--token', '--user', '--username', '-v', '--v', '--vmodule',
  // for `kubectl delete`
  '-f', '--filename', '-k', '--kustomize', '-l', '--selector', '--field-selector', '--grace-period', '--timeout', '-o', '--output',
])

/** The kind a resource word names: `ns` for `ns`, `ns/shop` and `NS.v1`. Kinds are matched whatever their case, as kubectl does. */
const kindOf = (text) => text.split('/')[0].split('.')[0].toLowerCase()
const isNamespace = (text) => NAMESPACE_KINDS.includes(kindOf(text))

/**
 * The findings of the Kubernetes gate for one command, which is known to be a
 * `kubectl` command. Never throws.
 */
export function kubectlGates(command) {
  // The words that are neither a flag nor a flag's value: the verb, then what it works on.
  const named = []
  for (let i = 0; i < command.args.length; i += 1) {
    const word = command.args[i]
    // A flag as far as it is typed, so `--context="$CONTEXT"` is one too. Its value is the next word when it is one of those that take one.
    if (!isOption(word)) named.push(word)
    else if (word.exact && KUBECTL_FLAGS_WITH_VALUE.has(word.text)) i += 1
  }
  const [verb, first, ...others] = named
  if (!verb) return []
  const gate = 'kubectl-delete-namespace'

  if (!verb.exact) return mayBe(verb, ['delete']) ? unjudged(gate, command, "kubectl's command is made when the line runs, so it cannot be told apart from deleting a namespace.") : []
  if (verb.text !== 'delete' || !first) return []

  // `kubectl delete <kind>[,<kind>] <name>…` names its kinds once, in the first word.
  // `kubectl delete <kind>/<name> <kind>/<name>…` names one in every word.
  const slashed = typedStart(first).includes('/')
  for (const word of slashed ? [first, ...others] : [first]) {
    const typed = typedStart(word)
    const kinds = typed.split(',')
    // A kind is typed in full when it is followed by `/`, by `,`, or by the end of a word typed in full.
    const complete = kinds.map((kind, k) => word.exact || kind.includes('/') || k < kinds.length - 1)
    if (kinds.some((kind, k) => complete[k] && isNamespace(kind))) return found(gate, command)
    const open = kinds.find((kind, k) => !complete[k] && NAMESPACE_KINDS.some((name) => name.startsWith(kind.toLowerCase())))
    if (open !== undefined) return unjudged(gate, command, `\`${word.raw}\` is made when the line runs and may name a namespace.`)
  }
  return []
}
