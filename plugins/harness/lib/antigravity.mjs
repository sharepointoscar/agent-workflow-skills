/**
 * Bidirectional adapter between Google Antigravity (`agy`) hook payloads
 * (protojson camelCase, native Antigravity tool names, `decision` / `injectSteps`
 * stdout) and the canonical Claude Code hook shape used across `plugins/harness`.
 *
 * When a hook receives a Claude Code payload, this module does nothing so
 * existing Claude Code behavior stays byte-for-byte unchanged.
 */

const HOST_MARKER = Symbol('antigravityHost')

const MCP_SERVER_MAP = new Map([
  ['harness-state', 'state'],
  ['harness_state', 'state'],
  ['state', 'state'],
  ['harness-check', 'check'],
  ['harness_check', 'check'],
  ['check', 'check'],
  ['harness-graph', 'graph'],
  ['harness_graph', 'graph'],
  ['graph', 'graph'],
  ['harness-lessons', 'lessons'],
  ['harness_lessons', 'lessons'],
  ['lessons', 'lessons'],
])

/** True when `raw` looks like an Antigravity protojson hook payload. */
export function isAntigravityInput(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  if ('hook_event_name' in raw || 'tool_name' in raw || 'tool_input' in raw) return false
  return (
    'hookEventName' in raw ||
    'conversationId' in raw ||
    'toolCall' in raw ||
    'workspacePaths' in raw ||
    'continuationActive' in raw
  )
}

/** True when a normalized input object originated from Antigravity. */
export function isFromAntigravity(input) {
  return Boolean(input && input[HOST_MARKER])
}

/** Original Antigravity `hookEventName` preserved on a normalized input object. */
export function antigravityEventOf(input) {
  return input?.[HOST_MARKER]?.rawEvent ?? null
}

/** Map an Antigravity tool call (`{ name, args }`) to its canonical Claude-style `{ tool_name, tool_input }`. */
function mapToolCall(toolCall) {
  if (!toolCall || typeof toolCall !== 'object') return { tool_name: undefined, tool_input: undefined }
  const name = typeof toolCall.name === 'string' ? toolCall.name : ''
  const args = toolCall.args && typeof toolCall.args === 'object' ? toolCall.args : {}

  switch (name) {
    case 'run_command':
      return {
        tool_name: 'Bash',
        tool_input: {
          command: typeof args.CommandLine === 'string' ? args.CommandLine : (typeof args.command === 'string' ? args.command : ''),
        },
      }
    case 'write_file':
      return {
        tool_name: 'Write',
        tool_input: {
          file_path: typeof args.Path === 'string' ? args.Path : (typeof args.path === 'string' ? args.path : ''),
          content: typeof args.Content === 'string' ? args.Content : (typeof args.content === 'string' ? args.content : ''),
        },
      }
    case 'edit_file':
      return {
        tool_name: 'Edit',
        tool_input: {
          file_path: typeof args.Path === 'string' ? args.Path : (typeof args.path === 'string' ? args.path : ''),
        },
      }
    case 'invoke_subagent':
      return {
        tool_name: 'Agent',
        tool_input: {
          prompt: typeof args.Prompt === 'string' ? args.Prompt : (typeof args.prompt === 'string' ? args.prompt : ''),
          subagent_type: typeof args.TypeName === 'string' ? args.TypeName : '',
          description: typeof args.Role === 'string' ? args.Role : '',
        },
      }
    default: {
      // Normalize Antigravity MCP tool spellings (`mcp_harness-state_record`, `harness-state/record`, `mcp__harness_state__record`).
      const slash = name.match(/^([a-z0-9_-]+)\/([a-z0-9_-]+)$/i)
      if (slash && MCP_SERVER_MAP.has(slash[1])) {
        return {
          tool_name: `mcp__plugin_harness_${MCP_SERVER_MAP.get(slash[1])}__${slash[2]}`,
          tool_input: args,
        }
      }
      const prefixed = name.match(/^mcp_+(?:plugin_)?([a-z0-9_-]+?)_+([a-z0-9-]+)$/i)
      if (prefixed && MCP_SERVER_MAP.has(prefixed[1])) {
        return {
          tool_name: `mcp__plugin_harness_${MCP_SERVER_MAP.get(prefixed[1])}__${prefixed[2]}`,
          tool_input: args,
        }
      }
      return { tool_name: name, tool_input: args }
    }
  }
}

/** Map an Antigravity `hookEventName` (and optional `error`) to the canonical event name expected by harness handlers. */
function mapEventName(raw) {
  const event = typeof raw.hookEventName === 'string' ? raw.hookEventName : null
  if (event === 'PreInvocation') return 'UserPromptSubmit'
  if (event === 'PostToolUse' && typeof raw.error === 'string' && raw.error.trim() !== '') {
    return 'PostToolUseFailure'
  }
  return event
}

/** Normalize an Antigravity hook stdin object into the canonical shape consumed by `plugins/harness`. */
export function normalizeAntigravityInput(raw) {
  const cwd =
    typeof raw.cwd === 'string' && raw.cwd
      ? raw.cwd
      : Array.isArray(raw.workspacePaths) && typeof raw.workspacePaths[0] === 'string'
        ? raw.workspacePaths[0]
        : ''

  const { tool_name, tool_input } = mapToolCall(raw.toolCall)
  const normalized = {
    hook_event_name: mapEventName(raw),
    session_id: typeof raw.conversationId === 'string' ? raw.conversationId : '',
    transcript_path: typeof raw.transcriptPath === 'string' ? raw.transcriptPath : '',
    cwd,
    prompt: typeof raw.lastUserInput === 'string' ? raw.lastUserInput : '',
    stop_hook_active: raw.continuationActive === true,
    ...(tool_name !== undefined ? { tool_name } : {}),
    ...(tool_input !== undefined ? { tool_input } : {}),
    ...(raw.toolCall?.id ? { tool_use_id: String(raw.toolCall.id) } : {}),
    ...(typeof raw.error === 'string' && raw.error ? { error: raw.error } : {}),
  }

  Object.defineProperty(normalized, HOST_MARKER, {
    value: { rawEvent: raw.hookEventName ?? null },
    enumerable: false,
  })
  return normalized
}

/**
 * Translate a canonical harness handler output object into the exact JSON
 * stdout contract Antigravity expects for `rawEvent`.
 */
export function formatAntigravityOutput(answer, rawEvent) {
  if (!answer || typeof answer !== 'object') {
    // Antigravity requires an explicit `decision` on PreToolUse; `{}` fails closed as deny.
    return rawEvent === 'PreToolUse' ? { decision: 'allow' } : {}
  }

  const hso = answer.hookSpecificOutput && typeof answer.hookSpecificOutput === 'object'
    ? answer.hookSpecificOutput
    : null

  if (rawEvent === 'PreToolUse') {
    const decision = hso?.permissionDecision
    const reason = hso?.permissionDecisionReason ?? answer.reason ?? answer.systemMessage ?? undefined
    if (decision === 'deny') {
      return reason ? { decision: 'deny', reason } : { decision: 'deny' }
    }
    if (decision === 'ask') {
      // `force_ask` mirrors Claude Code's ask gate even when cached permissions exist.
      return reason ? { decision: 'force_ask', reason } : { decision: 'force_ask' }
    }
    if (hso?.additionalContext || answer.systemMessage) {
      return {
        decision: 'allow',
        reason: hso?.additionalContext ?? answer.systemMessage,
      }
    }
    return { decision: 'allow' }
  }

  if (rawEvent === 'Stop') {
    if (answer.decision === 'block') {
      return {
        decision: 'continue',
        ...(answer.reason ? { reason: answer.reason } : {}),
      }
    }
    return {}
  }

  if (rawEvent === 'SessionStart' || rawEvent === 'PreInvocation' || rawEvent === 'PostInvocation') {
    const injectSteps = []
    if (typeof answer.systemMessage === 'string' && answer.systemMessage) {
      injectSteps.push({ systemMessage: { systemMessage: answer.systemMessage } })
    }
    if (typeof hso?.additionalContext === 'string' && hso.additionalContext) {
      injectSteps.push({ systemMessage: { systemMessage: hso.additionalContext } })
    }
    return injectSteps.length > 0 ? { injectSteps } : {}
  }

  if (rawEvent === 'PostToolUse') {
    return {}
  }

  return {}
}
