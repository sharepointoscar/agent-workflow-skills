/**
 * Reading a shell command line far enough to know which programs it runs.
 *
 * This is not a shell. It splits a line into the simple commands a POSIX shell
 * would run, in order, and gives each as its words with the quoting removed.
 * It knows the things that decide whether text is a command or only mentions
 * one: quotes, comments, here-documents, redirections, command substitutions
 * and subshells. It expands nothing: a word that holds a variable or a
 * substitution is marked as not exact, because its value exists only when the
 * line runs.
 *
 * It never throws on a line it cannot make sense of. A quote that is not
 * closed runs to the end of the text, as it would in a shell waiting for more.
 */

/**
 * @typedef {{ text: string, exact: boolean, raw: string }} Word
 *   `text` is the word with its quoting removed, `raw` the word as it was typed.
 * @typedef {{ text: string, exact: boolean }} Input
 *   Text the line itself hands a command on its standard input: the body of a
 *   here-document, or the word after `<<<`. Not exact when the shell expands
 *   something in it before the command reads it.
 * @typedef {'&&' | '||' | '|' | ';' | '&' | null} Joined
 *   What joins a command to the one before it in its list: `&&`, `||`, a pipe
 *   (`|` or `|&`), `;` (also a new line), or `&` (the one before runs in the
 *   background). `null` for the first command of a line or of a subshell.
 * @typedef {{ type: 'command', words: Word[], input: Input[], joined: Joined, pipe?: true, fromPipe?: true } | { type: 'enter', joined: Joined, group?: true } | { type: 'leave' }} Step
 *   `enter` and `leave` bracket a subshell or a substitution: a `cd` between
 *   them does not move the commands after them. An `enter` with `group` opens
 *   a subshell, which is a step of its list like a command, and is `joined` to
 *   the step before it; one without opens a substitution, which runs as part
 *   of the command it is in, and carries that command's `joined`. `pipe` marks
 *   a command whose output a `|` hands to the next one, and `fromPipe` the
 *   command that reads it.
 */

const BLANK = new Set([' ', '\t', '\r'])
const ENDS_A_DELIMITER = new Set([' ', '\t', '\r', '\n', ';', '&', '|', '(', ')', '<', '>'])
const ARRAY_ASSIGNMENT = /^[A-Za-z_]\w*\+?=$/
const PARAMETER = /(?:[A-Za-z_]\w*|[0-9]|[@*#?$!-])/y
const ANSI_C = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v', 0: '\0' }

/** The simple commands of `source`, in the order a shell would start them. */
export function readLine(source) {
  const reader = new Reader(String(source ?? ''))
  reader.list(false)
  return reader.steps
}

class Reader {
  constructor(source) {
    this.s = source
    this.i = 0
    /** @type {Step[]} */
    this.steps = []
    /** What joins the command being read to the one before it, for a substitution read inside it. */
    this.joined = null
    /** Here-documents announced on the current line, whose bodies start after it. */
    this.heredocs = []
  }

  /** Read commands to the end of the text, or to the `)` that closes this scope when `closing`. */
  list(closing) {
    const { s } = this
    let words = []
    let inputs = [] // what the command being read is handed on its input
    let word = null // the word being read, or null between words
    let start = 0
    let target = false // the next word is where a redirection points, not an argument; 'input' when it is a here-string
    let depth = 0 // subshells opened in this list and not yet closed
    let fromPipe = false // the next command reads what a `|` hands it
    let joiner = null // what joins the next step of this list to the one before it
    let ended = false // a step of this list ended and no operator has come since, so a new line or `;` joins the next one
    this.joined = joiner

    const begin = () => {
      if (!word) {
        word = { text: '', exact: true }
        start = this.i
      }
      return word
    }
    const endWord = () => {
      if (!word) return
      if (target === 'input') inputs.push({ text: word.text, exact: word.exact })
      if (target) target = false
      else words.push({ ...word, raw: s.slice(start, this.i) })
      word = null
    }
    /** End the command being read. Returns the step it became, or null when it had no words. */
    const endCommand = () => {
      endWord()
      target = false
      let step = null
      if (words.length) {
        step = { type: 'command', words, input: inputs, joined: joiner }
        if (fromPipe) step.fromPipe = true
        fromPipe = false
        this.steps.push(step)
        ended = true
      }
      words = []
      inputs = []
      return step
    }
    /** An operator after a step: what it joins the next step with. A new line or `;` with no step before it joins nothing new. */
    const join = (operator) => {
      if (operator !== ';' || ended) joiner = operator
      ended = false
      this.joined = joiner
    }

    while (this.i < s.length) {
      const c = s[this.i]

      if (c === '\\') {
        if (s[this.i + 1] === '\n') {
          this.i += 2 // a line carried on to the next
          continue
        }
        begin().text += s[this.i + 1] ?? ''
        this.i += 2
      } else if (c === "'") {
        begin()
        const close = s.indexOf("'", this.i + 1)
        const end = close === -1 ? s.length : close
        word.text += s.slice(this.i + 1, end)
        this.i = Math.min(end + 1, s.length)
      } else if (c === '"') {
        begin()
        this.i += 1
        this.doubleQuoted(word)
      } else if (c === '$') {
        this.dollar(begin(), false)
      } else if (c === '`') {
        this.backticks(begin())
      } else if (BLANK.has(c)) {
        endWord()
        this.i += 1
      } else if (c === '\n') {
        endCommand()
        join(';')
        fromPipe = false
        this.i += 1
        this.skipHeredocs()
      } else if (c === '#' && !word) {
        const end = s.indexOf('\n', this.i) // a comment runs to the end of its line
        this.i = end === -1 ? s.length : end
      } else if (c === ';') {
        endCommand()
        join(';')
        fromPipe = false
        this.i += 1
      } else if (c === '&' && s[this.i + 1] === '>') {
        endWord()
        this.i += s[this.i + 2] === '>' ? 3 : 2
        target = true
      } else if (c === '&' || c === '|') {
        const pipe = c === '|' && s[this.i + 1] !== '|' // `|` and `|&`, not `||`
        const sender = endCommand()
        if (pipe && sender) sender.pipe = true
        fromPipe = pipe
        const doubled = s[this.i + 1] === c
        join(pipe ? '|' : doubled ? `${c}${c}` : '&')
        this.i += doubled || (c === '|' && s[this.i + 1] === '&') ? 2 : 1
      } else if (c === '(') {
        if (word?.exact && ARRAY_ASSIGNMENT.test(word.text)) {
          word.exact = false // name=(a b c): a list of values, not a subshell
          this.i += 1
          this.skipNested('(', ')', 1)
          continue
        }
        endCommand()
        this.steps.push({ type: 'enter', joined: joiner, group: true })
        depth += 1
        joiner = null // the first step of the subshell
        ended = false
        this.joined = joiner
        this.i += 1
      } else if (c === ')') {
        endCommand()
        this.i += 1
        if (depth > 0) {
          depth -= 1
          this.steps.push({ type: 'leave' })
          ended = true // the subshell is a step of the list it is in
        } else if (closing) {
          return
        }
      } else if (c === '<' || c === '>') {
        // A number right against the operator names a descriptor and is not an argument.
        if (word?.exact && /^\d+$/.test(word.text)) word = null
        else endWord()
        if (s[this.i + 1] === '(') {
          begin().exact = false // <(…) or >(…): a command run for its output
          this.i += 2
          this.scope()
        } else if (c === '<' && s[this.i + 1] === '<' && s[this.i + 2] !== '<') {
          this.i += 2
          const strip = s[this.i] === '-'
          if (strip) this.i += 1
          const body = { text: '', exact: true } // filled in when the line ends and the body is read
          inputs.push(body)
          this.heredocs.push({ ...this.delimiter(), strip, body })
        } else if (c === '<' && s[this.i + 1] === '<' && s[this.i + 2] === '<') {
          this.i += 3
          target = 'input'
        } else {
          while ('<>&|'.includes(s[this.i] ?? ' ')) this.i += 1
          target = true
        }
      } else {
        begin().text += c
        this.i += 1
      }
    }
    endCommand()
    while (depth-- > 0) this.steps.push({ type: 'leave' })
  }

  /** A scope of its own that ends at its `)`: the commands inside a substitution. */
  scope() {
    const joined = this.joined
    this.steps.push({ type: 'enter', joined })
    this.list(true)
    this.joined = joined
    this.steps.push({ type: 'leave' })
  }

  /** The rest of a double-quoted string, from just after its opening quote. */
  doubleQuoted(word) {
    const { s } = this
    while (this.i < s.length) {
      const c = s[this.i]
      if (c === '"') {
        this.i += 1
        return
      }
      if (c === '\\' && s[this.i + 1] === '\n') {
        this.i += 2
      } else if (c === '\\' && '$`"\\'.includes(s[this.i + 1] ?? ' ')) {
        word.text += s[this.i + 1]
        this.i += 2
      } else if (c === '$') {
        this.dollar(word, true)
      } else if (c === '`') {
        this.backticks(word)
      } else {
        word.text += c
        this.i += 1
      }
    }
  }

  /** Whatever a `$` starts: a quoted string, a substitution, arithmetic or a variable. */
  dollar(word, quoted) {
    const { s } = this
    const next = s[this.i + 1]

    if (next === "'" && !quoted) {
      this.i += 2 // $'…': a string with backslash escapes
      while (this.i < s.length && s[this.i] !== "'") {
        if (s[this.i] === '\\' && this.i + 1 < s.length) {
          word.text += ANSI_C[s[this.i + 1]] ?? s[this.i + 1]
          this.i += 2
        } else {
          word.text += s[this.i]
          this.i += 1
        }
      }
      this.i += 1
    } else if (next === '"' && !quoted) {
      this.i += 2 // $"…": a double-quoted string looked up for translation
      this.doubleQuoted(word)
    } else if (next === '(' && s[this.i + 2] === '(') {
      word.exact = false
      this.i += 3 // $((…)): arithmetic, which runs no command
      this.skipNested('(', ')', 2)
    } else if (next === '(') {
      word.exact = false
      this.i += 2
      this.scope()
    } else if (next === '{') {
      word.exact = false
      this.i += 2
      this.skipNested('{', '}', 1)
    } else {
      PARAMETER.lastIndex = this.i + 1
      const name = PARAMETER.exec(s)
      if (name) {
        word.exact = false
        this.i += 1 + name[0].length
      } else {
        word.text += '$' // a dollar sign that names nothing is itself
        this.i += 1
      }
    }
  }

  /** A command substitution written with backticks, read as a line of its own. */
  backticks(word) {
    const { s } = this
    word.exact = false
    let inner = ''
    this.i += 1
    while (this.i < s.length && s[this.i] !== '`') {
      if (s[this.i] === '\\' && '`\\$'.includes(s[this.i + 1] ?? ' ')) {
        inner += s[this.i + 1]
        this.i += 2
      } else {
        inner += s[this.i]
        this.i += 1
      }
    }
    this.i += 1
    this.steps.push({ type: 'enter', joined: this.joined }, ...readLine(inner), { type: 'leave' })
  }

  /** Move past a bracketed stretch that holds no commands, `depth` brackets deep on entry. */
  skipNested(open, close, depth) {
    const { s } = this
    while (this.i < s.length && depth > 0) {
      const c = s[this.i]
      if (c === '\\') this.i += 1
      else if (c === open) depth += 1
      else if (c === close) depth -= 1
      this.i += 1
    }
  }

  /**
   * The word that ends a here-document, with its quoting removed, and whether
   * any of it was quoted: then the body is handed on as it is written.
   */
  delimiter() {
    const { s } = this
    while (BLANK.has(s[this.i])) this.i += 1
    let text = ''
    let quoted = false
    while (this.i < s.length && !ENDS_A_DELIMITER.has(s[this.i])) {
      const c = s[this.i]
      if (c === "'" || c === '"' || c === '\\') quoted = true
      if (c === "'" || c === '"') {
        const close = s.indexOf(c, this.i + 1)
        const end = close === -1 ? s.length : close
        text += s.slice(this.i + 1, end)
        this.i = Math.min(end + 1, s.length)
      } else if (c === '\\') {
        text += s[this.i + 1] ?? ''
        this.i += 2
      } else {
        text += c
        this.i += 1
      }
    }
    return { delimiter: text, quoted }
  }

  /**
   * Move past the bodies of the here-documents announced on the line that just
   * ended, keeping each as the input of the command that announced it. A body
   * is text handed to a program, never a command of this line: whether it is
   * read as a script is up to the program. One with no closing line takes the
   * rest of the text.
   */
  skipHeredocs() {
    const { s } = this
    for (const { delimiter, quoted, strip, body } of this.heredocs.splice(0)) {
      const lines = []
      while (this.i < s.length) {
        const newline = s.indexOf('\n', this.i)
        const end = newline === -1 ? s.length : newline
        const raw = s.slice(this.i, end).replace(/\r$/, '')
        this.i = Math.min(end + 1, s.length)
        const line = strip ? raw.replace(/^\t+/, '') : raw
        if (line === delimiter) break
        lines.push(line)
      }
      body.text = lines.join('\n')
      body.exact = quoted || !/[$`\\]/.test(body.text) // an unquoted delimiter lets the shell expand the body
    }
  }
}
