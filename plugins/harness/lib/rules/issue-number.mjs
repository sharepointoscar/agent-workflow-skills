/**
 * Reading a message for issues named by their number alone.
 *
 * `#12` is an issue number. It is titled when its title follows it on the
 * same line, and bare when it does not:
 *
 *   titled   #12 · Upload endpoint      #12: Upload endpoint
 *            #12 — Upload endpoint      #12 - Upload endpoint
 *            #12 Upload endpoint        | #12 | Upload endpoint |
 *   bare     fixed #12                  #12, #13 and #14
 *            #12 is done                #18–#32
 *
 * After `·`, `:`, a dash or a table bar, any word counts as the start of a
 * title; after `·`, `:` or a table bar it may start with a digit, as in
 * `#12 · 3 files at once`, and after a dash it may not, or the range `#12–14`
 * would count. After a space alone, the word must start with a capital, or
 * "#12 is done" would count. The word may be set off by a quote or a bracket,
 * as in `#12 (Upload endpoint)`. Bold, a link or a repository name around the
 * number change nothing.
 *
 * Not read at all, because none of it is the agent naming an issue: code, in
 * a fenced block or an inline span; the address of a link; and a number named
 * as a pull request, as in `PR #12`.
 *
 * Two limits, both by design of a check with no judgement. Anything shaped
 * like an issue number is read as one: "the #1 reason", a colour written
 * outside code. And a title is not checked against the tracker: words in the
 * place of a title are taken for one.
 */

/** How long the line shown around a number may be. */
const SHOWN = 100

/** An issue number: it never starts with 0, and no letter or digit follows it (`#12ab34` is a colour). */
const NUMBER = /#[1-9]\d*(?![\p{L}\p{N}_#])/gu

/** What may close around a number before its title: the end of bold or italics, and the address of the link it is the text of. */
const CLOSING = /^[*_~]*(?:\]\([^)\s]*\))?[*_~]*/

/**
 * The start of a title. Either a separator and then a word, or a space and
 * then a word that starts with a capital. Either way the word may be set off
 * by bold, code, a quote or a bracket: `#12 (Upload endpoint)` is titled. A
 * hyphen separates only with a space on both sides, so `#12-related` has no
 * title.
 *
 * After `·`, `:` or a table bar the word may start with a digit, since titles
 * do: `#12 · 3 files at once`. After a dash it may not: `#12–14` and
 * `#12 - 14` are ranges, which name issues by number alone.
 */
const TITLE = /^(?:[ \t]*[·:|][ \t]*[*_~`"'“‘[(]*[\p{L}\p{N}]|(?:[ \t]*[—–][ \t]*|[ \t]+-{1,2}[ \t]+)[*_~`"'“‘[(]*\p{L}|[ \t]+[*_~`"'“‘[(]*\p{Lu})/u

/** The same text with `from`..`to` blanked. Line breaks stay, so every position still means what it did. */
const blank = (text, from, to) => text.slice(0, from) + text.slice(from, to).replace(/[^\n]/g, ' ') + text.slice(to)
const blankAll = (text, pattern) => text.replace(pattern, (found) => found.replace(/[^\n]/g, ' '))

/** Blank fenced code blocks. A block nothing closes runs to the end of the message. */
function withoutFences(text) {
  let out = text
  let fence = null // the run of ` or ~ that opened the block being skipped
  let from = 0
  let at = 0
  for (const line of text.split('\n')) {
    const end = at + line.length
    if (fence === null) {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
      // A line of backticks with more backticks after it is inline code, not a fence.
      if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
        fence = open[1]
        from = at
      }
    } else {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) {
        out = blank(out, from, end)
        fence = null
      }
    }
    at = end + 1
  }
  return fence === null ? out : blank(out, from, text.length)
}

/**
 * Blank inline code: a run of backticks up to the next run of the same length
 * in the same paragraph. A backtick with no partner is only a backtick.
 */
function withoutSpans(text) {
  let out = text
  const runs = [...text.matchAll(/`+/g)]
  for (let i = 0; i < runs.length; i += 1) {
    const open = runs[i]
    const paragraphEnd = text.slice(open.index).search(/\n[ \t]*\n/)
    const limit = paragraphEnd === -1 ? text.length : open.index + paragraphEnd
    for (let j = i + 1; j < runs.length && runs[j].index < limit; j += 1) {
      if (runs[j][0].length !== open[0].length) continue
      out = blank(out, open.index, runs[j].index + runs[j][0].length)
      i = j
      break
    }
  }
  return out
}

/** Blank where links point: the `(…)` after a link's text, and an address written out. */
const withoutAddresses = (text) => blankAll(blankAll(text, /(?<=\])\([^)\s]*\)/g), /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>]+/gi)

/** Blank numbers named as pull requests: `PR #12`, `pull request #12`, `PRs #12, #13 and #14`. */
const withoutPullRequests = (text) => blankAll(text, /\b(?:PRs?|pull[ -]requests?)\s*#\d+(?:(?:\s*,\s*(?:(?:and|or)\s+)?|\s+(?:and|or|&)\s+)#\d+)*/gi)

/**
 * Whether the `#` at `at` starts a reference. `##12` and `&#12;` do not. A
 * letter or digit right before it does only as the end of `owner/repo#12`.
 */
function startsReference(text, at) {
  if (at === 0) return true
  const before = text[at - 1]
  if (before === '#' || before === '&') return false
  if (!/[\p{L}\p{N}_]/u.test(before)) return true
  return /(?:^|[^\w./-])[\w.-]+\/[\w.-]+$/.test(text.slice(Math.max(0, at - 200), at))
}

/** The line `from`..`to` is on, trimmed, and cut around that place when it is long. */
function lineAround(text, from, to) {
  const lineStart = text.lastIndexOf('\n', from - 1) + 1
  const lineEnd = text.indexOf('\n', to)
  const line = text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd)
  if (line.trim().length <= SHOWN) return line.trim()

  const room = SHOWN - 2 // a mark at each cut
  const at = from - lineStart
  const right = Math.min(line.length, Math.max(0, at - Math.floor((room - (to - from)) / 2)) + room)
  const left = Math.max(0, right - room)
  return `${left > 0 ? '…' : ''}${line.slice(left, right).trim()}${right < line.length ? '…' : ''}`
}

/**
 * The issue numbers in `message` that have no title after them, in the order
 * they appear, each as `{ number, context }`: the number as written, `#12`,
 * and the line it is on. Every mention is read on its own, so a number titled
 * once and bare later is found the second time. A message that is not text
 * has none.
 */
export function bareIssueNumbers(message) {
  if (typeof message !== 'string' || !message.includes('#')) return []
  const read = withoutPullRequests(withoutAddresses(withoutSpans(withoutFences(message))))
  const bare = []
  for (const found of read.matchAll(NUMBER)) {
    const from = found.index
    const to = from + found[0].length
    if (!startsReference(read, from)) continue
    // The title is looked for in the message as written: it may itself be in code or be a link.
    const lineEnd = message.indexOf('\n', to)
    const after = message.slice(to, lineEnd === -1 ? message.length : lineEnd)
    if (TITLE.test(after.replace(CLOSING, ''))) continue
    bare.push({ number: found[0], context: lineAround(message, from, to) })
  }
  return bare
}
