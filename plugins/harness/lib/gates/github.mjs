/**
 * The gates about GitHub, through the `gh` CLI: merging, opening or closing
 * a pull request, closing or deleting an issue, deleting a repository,
 * moving a project card to Done.
 *
 * A `gh` command is known by the words that are its command, wherever flags
 * sit among them: `gh pr merge 12`, `gh pr --repo o/r merge 12`. What is read
 * is the command gh itself would run, so `gh pr new`, which gh takes for
 * `gh pr create`, is the same gate, and a search for the word "merge" is not.
 *
 * A card is moved by ids, and an id does not say which column it stands for.
 * So that one gate asks GitHub, with a read and nothing else, which options
 * the field has, and holds the command when the option is named Done. When
 * GitHub cannot be asked, or the ids are made when the line runs, it holds
 * the command as not judged. Two ways of moving a card are recognised:
 *
 *   gh project item-edit … --field-id <field> --single-select-option-id <option>
 *   gh api graphql -f query='mutation { updateProjectV2ItemFieldValue(…) }'
 *     with the document typed on the line, and `fieldId` and
 *     `singleSelectOptionId` written in it or passed as `-f`/`-F` variables
 *
 * Not seen here: any of these done through `gh api` (REST or GraphQL), other
 * than moving a card, and anything done to GitHub without the `gh` program.
 */

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mayBe, typedStart } from './commands.mjs'
import { Unsure, found, judged, unjudged } from './finding.mjs'

/** The flags that may stand ahead of gh's command words and take the next word as their value. */
const TAKES_VALUE_AHEAD = new Set(['-R', '--repo'])

/**
 * The words after `gh` that are its command and arguments: neither a flag nor
 * the value of `-R` or `--repo`. Only the first words matter here, and those
 * two flags are the only ones gh takes ahead of them.
 */
function namedWords(args) {
  const named = []
  for (let i = 0; i < args.length; i += 1) {
    const { text } = args[i]
    if (TAKES_VALUE_AHEAD.has(text)) i += 1
    else if (!text.startsWith('-')) named.push(args[i])
  }
  return named
}

/** The gates a `gh <group> <command>` belongs to. */
const COMMANDS = {
  pr: { merge: 'pr-merge', create: 'pr-create', new: 'pr-create', close: 'pr-close' },
  issue: { close: 'issue-close', delete: 'issue-delete' },
  repo: { delete: 'repo-delete' },
}
const gatesOf = (...groups) => [...new Set(groups.flatMap((actions) => Object.values(actions)))]

/* Moving a project card to Done */

/** A column counts as Done when its name holds the word, in any case: "Done", "✅ Done". */
const DONE = /\bdone\b/i
const LOOKUP_TIMEOUT_MS = 8000
const FIELD_OPTIONS = 'query($field: ID!) { node(id: $field) { ... on ProjectV2SingleSelectField { name options { id name } } } }'

/** The value of the flag `name`, written `--name value` or `--name=value`, as a word. `undefined` when the flag is not there. */
function flagValue(args, name) {
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i]
    if (word.exact && word.text === name) return args[i + 1] ?? { text: '', exact: false }
    if (typedStart(word).startsWith(`${name}=`)) return { text: word.text.slice(name.length + 1), exact: word.exact }
  }
  return undefined
}

/**
 * The name of a single-select field and of each of its options, by id, asked
 * of GitHub with a read. Throws `Unsure` when GitHub cannot be asked or knows
 * no such field.
 */
function fieldOptions(fieldId, command) {
  const host = command.env.get('GH_HOST')
  let out
  try {
    out = execFileSync('gh', ['api', 'graphql', '-f', `query=${FIELD_OPTIONS}`, '-f', `field=${fieldId}`], {
      cwd: existsSync(command.dir) ? command.dir : undefined,
      env: host?.exact ? { ...process.env, GH_HOST: host.text } : process.env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: LOOKUP_TIMEOUT_MS,
    })
  } catch (error) {
    throw new Unsure(error.code === 'ENOENT' ? 'the gh CLI was not found, so GitHub could not be asked which column the option id stands for.' : 'GitHub could not be asked which column the option id stands for (gh failed or took too long).')
  }
  let node
  try {
    node = JSON.parse(out).data?.node
  } catch {
    node = null
  }
  if (!Array.isArray(node?.options)) throw new Unsure(`GitHub knows no single-select field with the id \`${fieldId}\`, so the column the option id stands for is not known.`)
  return { name: String(node.name ?? fieldId), options: new Map(node.options.map((option) => [option.id, String(option.name)])) }
}

/**
 * The finding for a command that sets single-select fields: held when one of
 * the options is a Done column. `moves` is one `{ field, option }` per value
 * set, each a word or `undefined` when the line does not give it.
 */
function movesToDone(command, moves) {
  return judged('card-done', command, () => {
    for (const { field, option } of moves) {
      if (!option?.exact || !option.text) throw new Unsure('the option id is made when the line runs, so the column it stands for cannot be looked up. Type the id itself on the line.')
      if (!field?.exact || !field.text) throw new Unsure('the field id is missing or made when the line runs, so the column the option id stands for cannot be looked up. Type the id itself on the line.')
      const { name, options } = fieldOptions(field.text, command)
      const column = options.get(option.text)
      if (column === undefined) throw new Unsure(`the field "${name}" has no option with the id \`${option.text}\`, so the column it stands for is not known.`)
      if (DONE.test(column)) return found('card-done', command, `sets "${name}" to "${column}"`)
    }
    return []
  })
}

/** `gh project item-edit`: a status is set when it carries `--single-select-option-id`. */
function itemEdit(command) {
  const option = flagValue(command.args, '--single-select-option-id')
  return option ? movesToDone(command, [{ field: flagValue(command.args, '--field-id'), option }]) : []
}

const API_FIELD_FLAGS = new Set(['-f', '--raw-field', '-F', '--field'])
/** The other flags of `gh api` whose next word is their value. */
const API_FLAGS_WITH_VALUE = new Set(['-X', '--method', '-H', '--header', '-q', '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview'])

/**
 * The words after `gh api`, sorted: the endpoint, the fields given with
 * `-f`/`-F` by name, whether the body comes from `--input`, and whether a
 * field's name is made when the line runs.
 */
function readApi(words) {
  const api = { endpoint: undefined, fields: new Map(), input: false, unread: false }
  const field = (word, typed) => {
    const equals = word.text.indexOf('=')
    if (equals === -1 || (!word.exact && !typedStart(word).includes('='))) {
      api.unread = true
      return
    }
    const value = word.text.slice(equals + 1)
    // `-F name=@file` reads the value from a file; `-f` takes it as typed.
    api.fields.set(word.text.slice(0, equals), { text: value, exact: word.exact && !(typed && value.startsWith('@')) })
  }
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]
    const typed = typedStart(word)
    const joined = /^--(raw-field|field)=/.exec(typed) ?? /^-([fF])(?=.)/.exec(typed)
    if (word.exact && API_FIELD_FLAGS.has(word.text)) {
      if (words[i + 1]) field(words[(i += 1)], word.text === '-F' || word.text === '--field')
    } else if (joined) {
      field({ ...word, text: word.text.slice(joined[0].length) }, joined[1] === 'F' || joined[1] === 'field')
    } else if (typed === '--input' || typed.startsWith('--input=')) {
      api.input = true
      if (typed === '--input') i += 1
    } else if (word.exact && API_FLAGS_WITH_VALUE.has(word.text)) {
      i += 1
    } else if (!typed.startsWith('-') && !api.endpoint) {
      api.endpoint = word
    }
  }
  return api
}

/** A GraphQL value at `name:` in a document: a string typed there, or the `-f`/`-F` field its variable is given by. */
function documentValues(document, name, fields) {
  return [...document.matchAll(new RegExp(`\\b${name}\\s*:\\s*(?:"([^"]*)"|\\$(\\w+))`, 'g'))].map(([, typed, variable]) => (typed !== undefined ? { text: typed, exact: true } : fields.get(variable)))
}

/** `gh api graphql` with the mutation that sets a project item's field. */
function apiGates(command, words) {
  const api = readApi(words)
  if (!api.endpoint || !mayBe(api.endpoint, ['graphql'])) return []
  const query = api.fields.get('query')
  if (!query && !api.input && !api.unread) return [] // no document at all, as in `gh api graphql --help`
  if (!query?.exact) return unjudged('card-done', command, "the GraphQL document is not typed on the line, so it cannot be told apart from the mutation that moves a card to Done. Type it on the line, as in `-f query='…'`.")

  const document = query.text
  if (!/\bupdateProjectV2ItemFieldValue\b/.test(document)) return []
  if (/\b(?:value|input)\s*:\s*\$\w+/.test(document)) return unjudged('card-done', command, 'what the mutation sets is passed whole as a variable, so the option it sets cannot be read. Write `value: {singleSelectOptionId: …}` in the document.')
  const options = documentValues(document, 'singleSelectOptionId', api.fields)
  if (!options.length) return [] // it sets a text, a number, a date or an iteration, which is no column
  const fieldIds = documentValues(document, 'fieldId', api.fields)
  return movesToDone(command, options.map((option, i) => ({ option, field: fieldIds[i] ?? fieldIds[0] })))
}

/**
 * The findings of every GitHub gate for one command, which is known to be a
 * `gh` command. Never throws.
 */
export function githubGates(command) {
  const named = namedWords(command.args)
  const [group, action] = named
  if (!group) return []

  // `gh "$GROUP" …` or `gh pr "$ACTION"`: the command is made when the line runs, and may be any of the gated ones.
  if (!group.exact) return unjudged([...gatesOf(...Object.values(COMMANDS)), 'card-done'], command, "gh's command is made when the line runs, so it cannot be told apart from a merge, a close, a delete, a new pull request or a card moved to Done.")
  if (group.text === 'api') return apiGates(command, command.args.slice(command.args.indexOf(group) + 1))
  if (group.text === 'project') {
    if (action?.exact) return action.text === 'item-edit' ? itemEdit(command) : []
    return action && mayBe(action, ['item-edit']) ? unjudged('card-done', command, 'what `gh project` is asked to do is made when the line runs, so it cannot be told apart from moving a card to Done.') : []
  }
  const actions = COMMANDS[group.text]
  if (!actions || !action) return []
  if (!action.exact) return unjudged(gatesOf(actions), command, `what \`gh ${group.text}\` is asked to do is made when the line runs, so it cannot be told apart from a gated command.`)

  const gate = actions[action.text]
  return gate ? found(gate, command) : []
}
