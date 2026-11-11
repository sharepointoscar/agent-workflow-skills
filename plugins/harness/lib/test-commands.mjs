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

/**
 * The test runner a shell command starts, as a short label such as `npm test`
 * or `node --test`, or `null` when the command runs no known test runner.
 *
 * The command is split at `&&`, `||`, `;`, `|` and newlines, so
 * `cd api && npm test` is a test run. The split does not understand quoting;
 * a runner's name inside a quoted string after one of those separators is
 * taken for a run.
 */
export function testRunner(command) {
  for (const part of command.split(/&&|\|\||[;|\n]/)) {
    const simple = unwrap(part)
    for (const { pattern, label } of RUNNERS) {
      const match = pattern.exec(simple)
      if (match) return label(match)
    }
  }
  return null
}
