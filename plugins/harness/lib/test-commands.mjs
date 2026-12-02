/**
 * Telling a test run from any other shell command.
 *
 * A receipt lists the test commands a task ran and whether each passed. This is
 * the list of commands that count as one. It is a list on purpose: adding a
 * runner is one line here, and nothing is inferred from a command's output.
 */

/** A runner is recognised at the start of a simple command, after any wrappers. */
const RUNNERS = [
  { pattern: /^(npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?(test(?::[\w:.-]+)?)(?=\s|$)/, label: (m) => `${m[1]} ${m[2]}` },
  { pattern: /^node\s(?:.*\s)?--test(?=[\s=]|$)/, label: () => 'node --test' },
  { pattern: /^(vitest|jest|mocha|ava|pytest|py\.test|rspec|phpunit|bats|ctest|tox|nox)(?=\s|$)/, label: (m) => m[1] },
  { pattern: /^(playwright|go|cargo|dotnet|terraform|deno|swift)\s+test(?=\s|$)/, label: (m) => `${m[1]} test` },
  { pattern: /^cypress\s+run(?=\s|$)/, label: () => 'cypress run' },
  { pattern: /^python[\d.]*\s+-m\s+(pytest|unittest)(?=\s|$)/, label: (m) => `python -m ${m[1]}` },
  { pattern: /^bundle\s+exec\s+rspec(?=\s|$)/, label: () => 'bundle exec rspec' },
  { pattern: /^make\s+(?:.*\s)?(test|check)(?=\s|$)/, label: (m) => `make ${m[1]}` },
  { pattern: /^(mvn|mvnw|gradle|gradlew)\s+(?:.*\s)?(test|verify|check)(?=\s|$)/, label: (m) => `${m[1]} ${m[2]}` },
]

/** What may stand in front of a runner without changing what is being run. */
const WRAPPERS = [
  /^[A-Za-z_][A-Za-z0-9_]*=\S*\s+/, // FOO=bar npm test
  /^(?:rtk\s+proxy|rtk|time|command|exec|env|nice|sudo)\s+/,
  /^(?:npx|bunx|pnpm\s+exec|pnpm\s+dlx|yarn\s+exec|yarn\s+dlx)\s+(?:--?[\w-]+\s+)*/,
  /^(?:\.{0,2}\/)?(?:[\w.@-]+\/)+(?=[\w.-]+(?:\s|$))/, // ./node_modules/.bin/jest
]

const unwrap = (command) => {
  let rest = command.trimStart()
  for (let stripped = true; stripped; ) {
    stripped = false
    for (const wrapper of WRAPPERS) {
      const next = rest.replace(wrapper, '')
      if (next !== rest) {
        rest = next
        stripped = true
      }
    }
  }
  return rest
}

/** The runner a simple command starts, as its label, or `null`. */
function runnerOf(simple) {
  const rest = unwrap(simple)
  for (const { pattern, label } of RUNNERS) {
    const match = pattern.exec(rest)
    if (match) return label(match)
  }
  return null
}

/**
 * The test runner a shell command line runs, as a short label such as
 * `npm test` or `node --test`, or `null` when it runs no known test runner.
 *
 * Only a runner in command position counts: one that starts a simple command
 * of the line, as in `cd api && npm test`, `(cd api && npm test)` or
 * `! npm test`, or one that starts a simple command inside a `$( … )` or
 * backticks, which the shell runs too. A runner that is only named is not a
 * test command: inside a quoted string (a commit message), in the body of a
 * heredoc, or after the `#` of a comment.
 *
 * What is read is the command line and nothing behind it: not what a script,
 * a Makefile target or `bash -c '…'` goes on to run.
 */
export function testRunner(command) {
  return commandsOf(command).find((simple) => simple.runner)?.runner ?? runnerInside(command)
}

/** Where the quoted text that starts at `text[i]` ends (the index after it), or `null` when no quote starts there. */
function quotedEnd(text, i) {
  const quote = text[i]
  if (quote !== "'" && quote !== '"' && quote !== '`') return null
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '\\' && quote !== "'") j++
    else if (text[j] === quote) return j + 1
  }
  return text.length
}

/** Where the `$( … )` that starts at `text[i]` ends, counting the parentheses and skipping what is quoted inside. */
function substitutionEnd(text, i) {
  let depth = 0
  for (let j = i + 1; j < text.length; j++) {
    const quoted = quotedEnd(text, j)
    if (quoted !== null) j = quoted - 1
    else if (text[j] === '\\') j++
    else if (text[j] === '(') depth++
    else if (text[j] === ')' && --depth === 0) return j + 1
  }
  return text.length
}

/**
 * A shell command line as its simple commands, in order: `{ text, then }`,
 * where `then` is what joins the command to the next one (`&&`, `||`, `;`,
 * `|`, `&` for a command put in the background) or `null` after the last.
 *
 * Unlike a plain split this reads the line the way a shell does: nothing
 * inside quotes, a `$( … )` or backticks is a separator, the body of a heredoc
 * is not a command, a `#` that starts a word starts a comment, and the `&` of
 * a redirection (`2>&1`, `&>`) is not the background operator.
 */
export function splitCommands(line) {
  const commands = []
  const heredocs = [] // the end words of the heredocs opened on the current line
  let text = ''
  const end = (then) => {
    if (text.trim()) commands.push({ text: text.trim(), then })
    text = ''
  }
  for (let i = 0; i < line.length; ) {
    const quoted = quotedEnd(line, i)
    if (quoted !== null) {
      text += line.slice(i, quoted)
      i = quoted
      continue
    }
    const char = line[i]
    const two = line.slice(i, i + 2)
    const before = text.at(-1) ?? ' '
    if (char === '\\') {
      text += two
      i += 2
    } else if (two === '$(') {
      const stop = substitutionEnd(line, i)
      text += line.slice(i, stop)
      i = stop
    } else if (char === '#' && /\s/.test(before)) {
      while (i < line.length && line[i] !== '\n') i++
    } else if (line.startsWith('<<<', i)) {
      text += '<<<' // a here-string: one word of input, with no body on the lines below
      i += 3
    } else if (two === '<<') {
      const opened = /^<<(-?)\s*(?:'([^'\n]*)'|"([^"\n]*)"|([^\s;&|<>()]+))/.exec(line.slice(i))
      if (opened) heredocs.push({ word: opened[2] ?? opened[3] ?? opened[4], tabs: opened[1] === '-' })
      text += opened ? opened[0] : two
      i += opened ? opened[0].length : 2
    } else if (char === '\n') {
      end('\n')
      i++
      // The lines up to each heredoc's end word are its body, not commands.
      for (const { word, tabs } of heredocs.splice(0)) {
        for (;;) {
          const stop = line.indexOf('\n', i)
          const body = line.slice(i, stop === -1 ? line.length : stop)
          i = stop === -1 ? line.length : stop + 1
          if ((tabs ? body.replace(/^\t+/, '') : body) === word || stop === -1) break
        }
      }
    } else if (two === '&&' || two === '||') {
      end(two)
      i += 2
    } else if (two === '|&') {
      end('|')
      i += 2
    } else if (char === '|' && before !== '>') {
      end('|')
      i++
    } else if (char === ';') {
      end(';')
      i += two === ';;' ? 2 : 1
    } else if (char === '&' && before !== '>' && before !== '<' && line[i + 1] !== '>') {
      end('&')
      i++
    } else {
      text += char
      i++
    }
  }
  end(null)
  // A new line joins two commands the way `;` does, and after the last command neither joins anything.
  for (const command of commands) if (command.then === '\n') command.then = ';'
  if (commands.length && commands.at(-1).then === ';') commands.at(-1).then = null
  return commands
}

/**
 * The words of one simple command, with their quotes taken off. A word the
 * line does not spell out, because it holds a `$` or a backtick outside single
 * quotes, is given as `null`: what it stands for cannot be read from the line.
 */
export function shellWords(simple) {
  const words = []
  let word = null
  let known = true
  const end = () => {
    if (word !== null) words.push(known ? word : null)
    word = null
    known = true
  }
  for (let i = 0; i < simple.length; i++) {
    const char = simple[i]
    if (/\s/.test(char)) {
      end()
      continue
    }
    word ??= ''
    const stop = quotedEnd(simple, i)
    if (char === "'") {
      word += simple.slice(i + 1, stop - 1)
      i = stop - 1
    } else if (char === '"') {
      const inside = simple.slice(i + 1, stop - 1)
      if (/[$`]/.test(inside)) known = false
      word += inside.replace(/\\(["\\$`])/g, (_, escaped) => escaped)
      i = stop - 1
    } else if (char === '$' || char === '`') {
      known = false
      if (stop !== null) i = stop - 1
      else if (simple[i + 1] === '(') i = substitutionEnd(simple, i) - 1
    } else if (char === '\\') {
      word += simple[++i] ?? ''
    } else {
      word += char
    }
  }
  end()
  return words
}

/** The shell's own words in front of a command: a group that opens, or a part of an `if`, `while` or `for`. */
const OPENING = /^(?:[({]\s*|(?:then|else|do)\s+)/
/** The ones that make the exit status something other than the command's own. */
const TESTING = /^(?:!\s*|(?:if|elif|while|until)\s+)/

/**
 * The simple commands of a line, in order, each as the test runner it starts
 * (or `null`), what joins it to the next command, and whether the shell
 * inverts or tests its result.
 */
function commandsOf(line) {
  return splitCommands(line).map(({ text, then }) => {
    let rest = text
    let tested = false
    for (let stripped = true; stripped; ) {
      const testing = TESTING.exec(rest)
      const opening = testing ?? OPENING.exec(rest)
      stripped = opening !== null
      if (stripped) rest = rest.slice(opening[0].length)
      tested ||= testing !== null
    }
    return { runner: runnerOf(rest.replace(/[\s)}]+$/, '')), then, tested }
  })
}

/**
 * The command lines inside the `$( … )` and the backticks of one simple
 * command, outermost only. Inside single quotes nothing is substituted, so
 * nothing there is one; inside double quotes it is.
 */
function substituted(simple) {
  const inside = []
  let inDouble = false
  for (let i = 0; i < simple.length; i++) {
    const char = simple[i]
    if (char === '\\') i++
    else if (char === '"') inDouble = !inDouble
    else if (char === "'" && !inDouble) i = quotedEnd(simple, i) - 1
    else if (char === '`' || (char === '$' && simple[i + 1] === '(')) {
      const stop = char === '`' ? quotedEnd(simple, i) : substitutionEnd(simple, i)
      inside.push(simple.slice(i + (char === '`' ? 1 : 2), stop - 1))
      i = stop - 1
    }
  }
  return inside
}

/** The test runner that runs inside a `$( … )` or backticks of the line, at any depth, or `null`. */
function runnerInside(line) {
  for (const { text } of splitCommands(line)) {
    for (const inner of substituted(text)) {
      const runner = testRunner(inner)
      if (runner) return runner
    }
  }
  return null
}

/**
 * Why the result of the test run in `command` cannot be told from whether the
 * whole command line failed, which is all a transcript records; or `null` when
 * it can, because the line's exit status is the test runner's own.
 *
 * The result is known when the last command of the line is a test runner that
 * is not piped onward, not put in the background, not inverted or tested by
 * the shell, and not reached through `||`; and every other test run in the
 * line is joined to what follows it by `&&`. Commands before it that are not
 * test runs do not matter: `cd api && npm test` and `npm run lint; npm test`
 * are known.
 *
 * Everything else is unknown, and is never counted as passed or failed:
 * `npm test | tail`, `npm test || true`, `npm test; echo $?`,
 * `npm test && npm run build`, `npm test &`, `lint || npm test`, `! npm test`,
 * `npm test; npm run e2e`. So is any line with a test run inside a `$( … )`
 * or backticks, `OUT=$(npm test)`: what the line does with it cannot be read
 * off its exit status. A line that restores the status itself, with
 * `set -o pipefail` or `exit ${PIPESTATUS[0]}`, is not read for that and stays
 * unknown.
 */
export function unknownResultReason(command) {
  if (runnerInside(command)) return 'a test runner runs inside a command substitution, $( … ) or backticks, so its result is not the exit status of the line'
  const commands = commandsOf(command)
  const runs = commands.flatMap((c, index) => (c.runner ? [index] : []))
  if (!runs.length) return 'no command of the line is a test runner'
  for (const index of runs) {
    const run = commands[index]
    if (run.then === '|') return "its output is piped into another command, so the exit status is that command's"
    if (run.then === '&') return 'it is run in the background, so the command line does not wait for its result'
    if (run.tested) return 'its result is inverted or tested by the shell (!, if, while, until)'
    if (index > 0 && commands[index - 1].then === '||') return 'it runs only when the command before it fails'
  }
  if (runs.at(-1) !== commands.length - 1) return "another command runs after it, so the exit status is not the test run's own"
  if (runs.slice(0, -1).some((index) => commands[index].then !== '&&')) return 'more than one test run in the line and not all joined by &&, so the result of an earlier one is lost'
  return null
}
