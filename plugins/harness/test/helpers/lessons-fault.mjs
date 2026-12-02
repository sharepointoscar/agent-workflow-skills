/**
 * A fault in naming lessons, for the three tests that prove a refusal stands
 * without them, in
 * #15 · [Task] Each lesson becomes a constraint on the layer that owns it —
 * a lesson is recorded once and the system enforces it the next time, so
 * whatever goes wrong in reading the lessons must never let through what
 * the lesson's constraint refuses.
 *
 * No input makes `lessonsForNaming` throw: everything it does but finding
 * the harness home is inside its own try/catch. So the fault is put in from
 * outside the plugin. A module Node loads before the hook or server starts
 * (`--import`, through `NODE_OPTIONS` in the sandbox's environment) swaps
 * `lib/lesson.mjs` for a module that exports everything it does, with a
 * `lessonsForNaming` that throws. Nothing in `lib/`, `hooks/` or `servers/`
 * reads a variable for it or knows it is there: Node reads `NODE_OPTIONS`,
 * and the plugin runs unchanged.
 *
 * It is the one thing the tests mock (README, "Running the harness tests"),
 * and only `test/lessons-fault-*.test.mjs` use it. As with the stand-in of
 * `test/root-owned.mjs`, the loader is written into a temporary folder when a
 * test file first asks for it and removed when that test file ends: a plugin
 * is installed as its whole folder, and no loader is installed with it.
 */

import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PLUGIN_ROOT } from './sandbox.mjs'

/** What `lessonsForNaming` throws while the fault is in. */
export const LESSONS_FAULT = 'a fault put in by the test: lessonsForNaming throws'

/** The module swapped, as Node resolves it: symbolic links followed. */
const LESSON = pathToFileURL(realpathSync(join(PLUGIN_ROOT, 'lib', 'lesson.mjs'))).href
const SWAPPED = `${LESSON}?lessons-fault=swapped`
const REAL = `${LESSON}?lessons-fault=real`

/** What the swapped module is: everything the real one exports, and a `lessonsForNaming` of its own, which wins over the one `export *` would bring. */
const SWAPPED_SOURCE = `export * from ${JSON.stringify(REAL)}\nexport function lessonsForNaming() {\n  throw new Error(${JSON.stringify(LESSONS_FAULT)})\n}\n`

const HOOKS = `// Written by test/helpers/lessons-fault.mjs for one test file. Not part of the plugin.
const LESSON = ${JSON.stringify(LESSON)}
const SWAPPED = ${JSON.stringify(SWAPPED)}
const SOURCE = ${JSON.stringify(SWAPPED_SOURCE)}

export async function resolve(specifier, context, nextResolve) {
  const resolved = await nextResolve(specifier, context)
  return resolved.url === LESSON ? { ...resolved, url: SWAPPED, shortCircuit: true } : resolved
}

export async function load(url, context, nextLoad) {
  if (url !== SWAPPED) return nextLoad(url, context)
  return { format: 'module', source: SOURCE, shortCircuit: true }
}
`

let made = null

/** The module `--import` loads: it registers the hooks above. Written once per test file. */
function loader() {
  if (made === null) {
    made = mkdtempSync(join(tmpdir(), 'harness-lessons-fault-'))
    const folder = made
    process.on('exit', () => rmSync(folder, { recursive: true, force: true }))
  }
  const hooks = join(made, 'lessons-fault-hooks.mjs')
  const register = join(made, 'lessons-fault.mjs')
  if (!existsSync(hooks)) writeFileSync(hooks, HOOKS)
  if (!existsSync(register)) writeFileSync(register, `// Written by test/helpers/lessons-fault.mjs for one test file. Not part of the plugin.\nimport { register } from 'node:module'\n\nregister(${JSON.stringify(pathToFileURL(hooks).href)})\n`)
  return pathToFileURL(register).href
}

/**
 * From now on, `lessonsForNaming` throws in every hook and server `box`
 * starts. Put it in after the lessons are recorded, so recording them is not
 * part of what is under test. Returns a function that takes the fault out.
 */
export function faultLessonsNaming(box) {
  const before = box.env.NODE_OPTIONS
  box.env.NODE_OPTIONS = [before, `--import=${loader()}`].filter(Boolean).join(' ')
  return () => {
    if (before === undefined) delete box.env.NODE_OPTIONS
    else box.env.NODE_OPTIONS = before
  }
}
