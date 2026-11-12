/**
 * Reading the options of a git command as git reads them.
 *
 * Git's option reader takes a short option's value from the rest of its
 * cluster or from the next word (`-ma` is the message `a`, `-m -a` the
 * message `-a`), reads `-h` and `--help` anywhere as "print how to use this
 * and do nothing", and takes a long option cut short as far as it still names
 * one option only. What is written here was checked against git 2.50.1
 * (`git commit -h`, `git add -h`, and running each form in a scratch
 * repository).
 *
 * A word made at run time (`"$FLAGS"`) cannot be read, and is passed over.
 */

/** The short options of `git commit` that take a value: from the rest of the cluster, or else from the next word. */
const COMMIT_VALUE_LETTERS = new Set(['C', 'c', 'F', 'm', 't'])
/** The short options of `git commit` whose value is optional and only ever the rest of the cluster (`-Skey`, `-uall`). */
const COMMIT_OPTIONAL_LETTERS = new Set(['S', 'u'])
/** The long options of `git commit` that take the next word as their value when no `=` is given. */
const COMMIT_LONG_WITH_VALUE = new Set(['author', 'date', 'message', 'file', 'reuse-message', 'reedit-message', 'fixup', 'squash', 'cleanup', 'template', 'trailer', 'pathspec-from-file'])

/**
 * What the words after `git commit` ask for: `all` (stage every tracked change
 * first: `-a`, `--all`), `dryRun` (show what would be committed and commit
 * nothing: `--dry-run`, and its short forms down to `--dr`; `--d` is refused
 * by git as ambiguous), and `help` (`-h`, `--help`: print how to use it and
 * do nothing). `--all` is read only in full: git refuses `--a` and `--al` as
 * ambiguous. Words after `--` are paths.
 */
export function commitOptions(args) {
  const read = { all: false, dryRun: false, help: false }
  for (let i = 0; i < args.length; i++) {
    const { text, exact } = args[i]
    if (!exact) continue
    if (text === '--') break
    if (text.startsWith('--')) {
      const name = text.slice(2)
      if (name === 'all') read.all = true
      else if (name === 'help') read.help = true
      else if (name.length >= 2 && 'dry-run'.startsWith(name)) read.dryRun = true
      else if (COMMIT_LONG_WITH_VALUE.has(name)) i++ // the next word is its value
      continue
    }
    if (!text.startsWith('-') || text.length < 2) continue
    for (let j = 1; j < text.length; j++) {
      const letter = text[j]
      if (COMMIT_VALUE_LETTERS.has(letter)) {
        if (j === text.length - 1) i++ // the value is the next word
        break
      }
      if (COMMIT_OPTIONAL_LETTERS.has(letter)) break // the rest of the cluster is its value
      if (letter === 'a') read.all = true
      if (letter === 'h') read.help = true
    }
  }
  return read
}

/**
 * Whether a long option of `git add` is `--update` (`-u`) under a name git
 * takes for it: git reads `--u`, `--up` and every longer start of `--update`
 * as `--update`.
 */
export function meansUpdate(option) {
  const name = option.slice(2)
  return option.startsWith('--') && name.length >= 1 && 'update'.startsWith(name)
}
