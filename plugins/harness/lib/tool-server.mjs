/**
 * A tool server as Claude Code talks to one, written by hand with no
 * dependencies.
 *
 * Claude Code starts the server as a child process and speaks JSON-RPC 2.0 to
 * it over stdin and stdout, one message per line. Seen live on 2.1.311
 * (2026-11-11), it sends `server/discover` first and carries on when that is
 * answered as unknown, then `initialize`, `notifications/initialized`,
 * `tools/list`, and a `tools/call` for each call of a tool. Stdout is the
 * wire, so nothing else is ever written to it. The server ends when Claude
 * Code closes its stdin.
 *
 * A call is answered in one of two ways. A tool the server does not have, or
 * a request it cannot read, is a protocol error. A call the tool cannot carry
 * out, because of an argument or of where the agent is, is a result marked
 * `isError` whose text says what to do instead: that is what the agent reads.
 */

import { createInterface } from 'node:readline'

/** The versions of the protocol this server speaks, the latest first. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

/** JSON-RPC error codes. */
export const PARSE_ERROR = -32700
export const INVALID_REQUEST = -32600
export const METHOD_NOT_FOUND = -32601
export const INVALID_PARAMS = -32602
export const INTERNAL_ERROR = -32603

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * Serve `tools` (`{ name, description, inputSchema }` each) on stdin and
 * stdout. `call(name, args, meta)` carries out one call of a tool the server
 * has and returns `{ text, isError }`; `onError(error)` is told of anything
 * it throws, which the agent is then told of in one line.
 */
export function serveTools({ name, version, tools, call, onError = () => {} }) {
  const names = tools.map((tool) => tool.name)
  const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  /** Send an error. It returns nothing, so `return fail(…)` in `answer()` leaves no result to send. */
  const fail = (id, code, message) => {
    send({ id, error: { code, message } })
  }

  function answer(request) {
    const { id, method, params } = request
    if (method === 'initialize') {
      const asked = isObject(params) ? params.protocolVersion : null
      return { protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name, version } }
    }
    if (method === 'ping') return {}
    if (method === 'tools/list') return { tools }
    if (method === 'tools/call') {
      const tool = isObject(params) ? params.name : undefined
      if (typeof tool !== 'string' || !names.includes(tool)) {
        return fail(id, INVALID_PARAMS, `There is no tool called ${JSON.stringify(String(tool ?? '')).slice(0, 82)}. The tools are: ${names.join(', ')}.`)
      }
      let done
      try {
        done = call(tool, params.arguments ?? {}, isObject(params._meta) ? params._meta : {})
      } catch (error) {
        onError(error)
        done = { text: `The ${tool} tool failed and did nothing: ${String(error?.message ?? error).split('\n')[0]}`, isError: true }
      }
      return { content: [{ type: 'text', text: done.text }], ...(done.isError ? { isError: true } : {}) }
    }
    return fail(id, METHOD_NOT_FOUND, `This server does not know the method ${JSON.stringify(String(method)).slice(0, 82)}.`)
  }

  function handle(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return fail(null, PARSE_ERROR, 'The line is not JSON.')
    }
    const hasId = isObject(message) && Object.hasOwn(message, 'id') && (typeof message.id === 'string' || typeof message.id === 'number')
    if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      // A response or a notification the server cannot read is not answered: nobody waits for it.
      if (hasId && !Object.hasOwn(message, 'result') && !Object.hasOwn(message, 'error')) fail(message.id, INVALID_REQUEST, 'The message is not a JSON-RPC 2.0 request.')
      else if (!isObject(message)) fail(null, INVALID_REQUEST, 'The message is not a JSON-RPC 2.0 request.')
      return
    }
    if (!hasId) return // a notification: initialized, cancelled. Nothing is owed.
    const result = answer(message)
    if (result !== undefined) send({ id: message.id, result })
  }

  process.stdout.on('error', () => {}) // a reader that went away is not a crash
  createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
    if (!line.trim()) return
    try {
      handle(line)
    } catch (error) {
      onError(error)
    }
  })
}
