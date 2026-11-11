/**
 * The gates about infrastructure: destroying what Terraform manages, making
 * Terraform forget a resource, deleting a Terraform workspace, and three
 * deletes in Kubernetes: of a namespace, of everything, and of whatever a
 * file names.
 *
 * All of them are read off the words of the command and ask nothing of the
 * machine. A word made when the line runs is known only as far as it is
 * typed: `terraform apply -var-file="$ENV.tfvars"` cannot be a destroy and is
 * left alone, `terraform apply $FLAGS` can, and is held as not judged.
 *
 * Terraform also takes options from two variables, `TF_CLI_ARGS` and
 * `TF_CLI_ARGS_apply`, and adds them to its command line. They are read where
 * the line shows them: typed in front of the command, or set or exported
 * earlier on the line. Set before the session started, they are not seen.
 *
 * kubectl is read by its words too: `kubectl delete` of a namespace kind,
 * `kubectl delete --raw` of a namespace's address in the API, `kubectl delete
 * all --all` in whatever namespace scope, and `kubectl delete` handed a file
 * or a kustomization (`-f`, `--filename`, `-k`, `--kustomize`), since what
 * that deletes is in the file and not on the line. A flag the gates have no
 * record of may or may not take the next word as its value, so the command is
 * read both ways and held if either way is a gated delete.
 *
 * A command asked for its help runs nothing and is not held: `-h`, `-help`
 * or `--help` anywhere among Terraform's words, and `--help` or `-h` read by
 * kubectl as a flag of its own. One dry run is let through, because the tool
 * promises it changes nothing: `kubectl delete --dry-run=client` or
 * `--dry-run=server`, when no later word can take it back and nothing can
 * have taken it as a value. `kubectl delete --raw` ignores the flag, and a
 * bare `--dry-run` and `terraform state rm -dry-run` are held like any other.
 *
 * Not seen here: applying a plan file that was saved by `terraform plan
 * -destroy`, and the same programs under another name (`tofu`, `terragrunt`,
 * an alias `k`).
 */

import { mayBe, standsAlone, typedStart } from './commands.mjs'
import { found, unjudged } from './finding.mjs'

/* terraform */

const DESTROY_FLAGS = ['-destroy', '--destroy']
/** Every way Terraform reads "true" in `-destroy=<value>`. Anything else is false, or an error that applies nothing. */
const TRUE = ['1', 't', 'T', 'true', 'TRUE', 'True']
/** Every way of typing an option that makes an apply a destroy: `-destroy`, `--destroy`, `-destroy=true`. */
const DESTROYS = DESTROY_FLAGS.flatMap((flag) => [flag, ...TRUE.map((value) => `${flag}=${value}`)])
/** The variables whose words Terraform adds to the command line of an apply. */
const APPLY_OPTIONS_FROM = ['TF_CLI_ARGS', 'TF_CLI_ARGS_apply']
/** The words that make Terraform print a command's help and run nothing. */
const TERRAFORM_HELP = ['-h', '-help', '--help']
/** Terraform's command for workspaces, and the name it had before, which older versions still take. */
const WORKSPACE = ['workspace', 'env']
/** A word that is an option as far as it is typed: `-auto-approve`, and `-chdir="$STACK"` too. */
const isOption = (word) => typedStart(word).startsWith('-')

/**
 * The findings of the Terraform gates for one command, which is known to be a
 * `terraform` command. Never throws.
 */
export function terraformGates(command) {
  // Terraform's options before its command (`-chdir=…`, `-version`) are each one word.
  const words = command.args
  // Asked for help anywhere before `--`, Terraform prints it and runs nothing. Words it is handed in a variable may put a `--` first.
  const help = words.findIndex((word) => word.exact && TERRAFORM_HELP.includes(word.text))
  const handedWords = [...command.set.keys(), ...command.env.keys()].some((name) => name.startsWith('TF_CLI_ARGS'))
  if (help !== -1 && !handedWords && words.slice(0, help).every((word) => word.exact && word.text !== '--')) return []
  let i = 0
  while (words[i] && isOption(words[i])) i += 1
  const action = words[i]
  const rest = words.slice(i + 1)
  if (!action) return []

  if (!action.exact) {
    const gates = [mayBe(action, ['destroy', 'apply']) && 'terraform-destroy', mayBe(action, ['state']) && 'terraform-state-rm', mayBe(action, WORKSPACE) && 'terraform-workspace-delete'].filter(Boolean)
    return unjudged(gates, command, "terraform's command is made when the line runs, so it cannot be told apart from a destroy, a `state rm` or a `workspace delete`.")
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
  if (WORKSPACE.includes(action.text)) {
    const operation = rest.find((word) => !isOption(word))
    if (!operation) return []
    if (!operation.exact) return mayBe(operation, ['delete']) ? unjudged('terraform-workspace-delete', command, `\`${operation.raw}\` is made when the line runs and may be \`delete\`.`) : []
    return operation.text === 'delete' ? found('terraform-workspace-delete', command) : []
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
  '-f', '--filename', '-k', '--kustomize', '-l', '--selector', '--field-selector', '--grace-period', '--timeout', '-o', '--output', '--raw',
])
/** kubectl's flags that stand alone, for every command and for `kubectl delete`. */
const KUBECTL_FLAGS_ALONE = new Set(['--insecure-skip-tls-verify', '--match-server-version', '--warnings-as-errors', '--disable-compression', '-A', '--all-namespaces', '--all', '--force', '--now', '--wait', '--ignore-not-found', '-R', '--recursive', '--cascade', '--dry-run', '-i', '--interactive', '-h', '--help'])
/** Past this many flags of neither kind, they are read all one way and all the other, not every way. */
const MOST_FLAGS_READ_EVERY_WAY = 6
/** The address of a namespace in the API, which `kubectl delete --raw <address>` deletes. */
const NAMESPACE_ADDRESS = /^\/api\/v1\/namespaces\/[^/]+\/?$/
const NAMESPACES_ADDRESS = '/api/v1/namespaces/'

/** The kind a resource word names: `ns` for `ns`, `ns/shop` and `NS.v1`. Kinds are matched whatever their case, as kubectl does. */
const kindOf = (text) => text.split('/')[0].split('.')[0].toLowerCase()
const isNamespace = (text) => NAMESPACE_KINDS.includes(kindOf(text))

/**
 * The words of a kubectl command that are neither a flag nor a flag's value:
 * the verb, then what it works on. A flag that is on neither list above may
 * take the next word as its value or stand alone, and kubectl gains flags, so
 * the words are given every way such flags allow.
 */
function namedEveryWay(args) {
  const open = []
  args.forEach((word, i) => {
    const typed = typedStart(word)
    if (isOption(word) && !typed.includes('=') && !(word.exact && (KUBECTL_FLAGS_WITH_VALUE.has(typed) || KUBECTL_FLAGS_ALONE.has(typed)))) open.push(i)
  })
  const ways = open.length > MOST_FLAGS_READ_EVERY_WAY ? [0, 2 ** open.length - 1] : Array.from({ length: 2 ** open.length }, (_, way) => way)
  return ways.map((way) => {
    const named = []
    for (let i = 0; i < args.length; i += 1) {
      const word = args[i]
      // A flag as far as it is typed, so `--context="$CONTEXT"` is one too.
      if (!isOption(word)) named.push(word)
      else if (word.exact && KUBECTL_FLAGS_WITH_VALUE.has(word.text)) i += 1
      else if (open.includes(i) && Math.floor(way / 2 ** open.indexOf(i)) % 2 === 1) i += 1 // this way, the flag takes the next word
    }
    return named
  })
}

const KUBECTL_GATES = ['kubectl-delete-namespace', 'kubectl-delete-all', 'kubectl-delete-file']

/** The namespace gate's findings for one way of reading the words of a kubectl command, and every gate's when the command itself cannot be read. */
function namespaceDeleted(named, command) {
  const [verb, first, ...others] = named
  if (!verb) return []
  const gate = 'kubectl-delete-namespace'

  if (!verb.exact) return mayBe(verb, ['delete']) ? unjudged(KUBECTL_GATES, command, "kubectl's command is made when the line runs, so it cannot be told apart from a delete of a namespace, of everything, or of what a file names.") : []
  if (verb.text !== 'delete') return []

  // `kubectl delete --raw <address>` asks the API to delete what is at that address.
  const at = command.args.findIndex((word) => typedStart(word) === '--raw' || typedStart(word).startsWith('--raw='))
  if (at !== -1) {
    const joined = typedStart(command.args[at]).startsWith('--raw=')
    const address = joined ? { text: command.args[at].text.slice('--raw='.length), exact: command.args[at].exact, typed: typedStart(command.args[at]).slice('--raw='.length), raw: command.args[at].raw } : command.args[at + 1] && { ...command.args[at + 1], typed: typedStart(command.args[at + 1]) }
    if (address?.exact && NAMESPACE_ADDRESS.test(address.text.split('?')[0])) return found(gate, command, 'asks the API to delete the namespace at that address')
    // An address made when the line runs is a namespace's when what is typed of it goes no further than a namespace's name.
    if (address && !address.exact && (NAMESPACES_ADDRESS.startsWith(address.typed) || (address.typed.startsWith(NAMESPACES_ADDRESS) && !address.typed.slice(NAMESPACES_ADDRESS.length).includes('/')))) {
      return unjudged(gate, command, `\`${address.raw}\` is made when the line runs and may be the address of a namespace.`)
    }
  }
  if (!first) return []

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

/** Every way of typing the flag that makes a delete take everything of the kinds it names: `--all`, `--all=true`. */
const EVERY = ['--all', ...TRUE.map((value) => `--all=${value}`)]

/**
 * `kubectl delete all --all`, for one way of reading the words: the kinds
 * named hold `all`, alone or among others, and `--all` is there. Which
 * namespaces it reaches (`-n`, `-A`, the current one) changes nothing here.
 */
function everythingDeleted(named, command) {
  const [verb, first] = named
  if (!verb?.exact || verb.text !== 'delete' || !first) return []
  const gate = 'kubectl-delete-all'
  const kinds = typedStart(first).split(',')
  // A kind is typed in full when it is followed by `,`, or by the end of a word typed in full.
  const complete = kinds.map((kind, k) => first.exact || k < kinds.length - 1)
  const names = kinds.some((kind, k) => complete[k] && kind.toLowerCase() === 'all')
  const mayName = !names && kinds.some((kind, k) => !complete[k] && 'all'.startsWith(kind.toLowerCase()))
  if (!names && !mayName) return []

  const every = command.args.some((word) => word.exact && EVERY.includes(word.text))
  if (names && every) return found(gate, command)
  const mayEvery = every ? undefined : command.args.find((word) => !word.exact && word !== first && mayBe(word, EVERY))
  if (!every && !mayEvery) return []
  return unjudged(gate, command, names ? `\`${mayEvery.raw}\` is made when the line runs and may be \`--all\`.` : `\`${first.raw}\` is made when the line runs and may be \`all\`.`)
}

const FILE_FLAGS = ['--filename', '--kustomize']
/** kubectl's one-letter flags whose value is the rest of the word or the next word, other than `-f` and `-k`. */
const SHORT_FLAGS_WITH_VALUE = 'nsvlo'

/**
 * Whether a word hands `kubectl delete` a file or a kustomization: `'yes'`,
 * `'no'`, or `'maybe'` for a word made when the line runs that may. The long
 * flags are `--filename` and `--kustomize`, alone or with `=`. The short
 * ones, `-f` and `-k`, may carry their value (`-fx.yaml`) and may stand
 * behind others run together (`-Rf`).
 */
function handsFile(word) {
  const typed = typedStart(word)
  if (!typed.startsWith('-') || typed === '-') return !word.exact && typed === '-' ? 'maybe' : 'no'
  if (typed.startsWith('--')) {
    if (FILE_FLAGS.includes(typed.split('=')[0])) return 'yes'
    return !word.exact && !typed.includes('=') && FILE_FLAGS.some((flag) => flag.startsWith(typed)) ? 'maybe' : 'no'
  }
  for (const letter of typed.slice(1)) {
    if (letter === 'f' || letter === 'k') return 'yes'
    if (letter === '=' || SHORT_FLAGS_WITH_VALUE.includes(letter)) return 'no' // the rest of the word is a value
  }
  return word.exact ? 'no' : 'maybe'
}

/** `kubectl delete` handed a file or a kustomization, for one way of reading the words. */
function fileDeleted(named, command) {
  const [verb] = named
  if (!verb?.exact || verb.text !== 'delete') return []
  const gate = 'kubectl-delete-file'
  const hands = command.args.map(handsFile)
  if (hands.includes('yes')) return found(gate, command)
  const open = hands.indexOf('maybe')
  return open === -1 ? [] : unjudged(gate, command, `\`${command.args[open].raw}\` is made when the line runs and may be \`-f\` or \`-k\`, which hand it a file.`)
}

/** The two values of `--dry-run` with which kubectl changes nothing: it prints what it would send, or sends it marked as a dry run. */
const DRY_RUNS = ['--dry-run=client', '--dry-run=server']

/**
 * Whether a kubectl command is a dry run for certain. Every word is typed in
 * full; each `--dry-run` on it is one of the two above and is read as a flag
 * of its own, so none takes the other back and none is another flag's value;
 * and `--raw` is not there, since a raw delete does not look at the flag.
 */
function rehearsed(args) {
  if (!args.every((word) => word.exact) || args.some(({ text }) => text === '--raw' || text.startsWith('--raw='))) return false
  const dry = args.flatMap(({ text }, i) => (text.startsWith('--dry-run') ? [i] : []))
  return dry.length > 0 && dry.every((i) => DRY_RUNS.includes(args[i].text) && standsAlone(args, i, KUBECTL_FLAGS_ALONE))
}

/**
 * The findings of the Kubernetes gates for one command, which is known to be
 * a `kubectl` command. Never throws.
 */
export function kubectlGates(command) {
  const { args } = command
  // With `--help` or `-h` kubectl shows the command's help and runs nothing.
  if (args.some((word, i) => word.exact && (word.text === '--help' || word.text === '-h') && standsAlone(args, i, KUBECTL_FLAGS_ALONE))) return []
  if (rehearsed(args)) return []
  const readings = namedEveryWay(command.args).map((named) => [...namespaceDeleted(named, command), ...everythingDeleted(named, command), ...fileDeleted(named, command)])
  // Gate by gate, a reading that finds the delete outright says more than one that could not judge it.
  return KUBECTL_GATES.flatMap((gate) => {
    const byReading = readings.map((findings) => findings.filter((finding) => finding.gate === gate))
    return byReading.find((findings) => findings.some((finding) => !finding.unjudged)) ?? byReading.find((findings) => findings.length) ?? []
  })
}
