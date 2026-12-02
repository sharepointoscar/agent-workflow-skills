#!/usr/bin/env node
/**
 * #24 · Context budget & PreCompact snapshot hook (Claude Code & Antigravity).
 *
 * - On `PreCompact` (Claude Code) and `Stop`: writes a compact context-window
 *   measurement ledger under `<harnessHome>/context/<session>.json` so a person
 *   can inspect exact per-call token usage and top tool-output consumers.
 * - On `PostToolUse` (when transcript window crosses warn/critical thresholds):
 *   records the snapshot and surfaces a concise window-pressure notice naming
 *   the largest tool-output consumer.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_CRITICAL_RATIO,
  DEFAULT_WARN_RATIO,
  DEFAULT_WINDOW_TOKENS,
  measureTranscript,
} from '../lib/context-measure.mjs'
import { harnessHome } from '../lib/home.mjs'
import { guard, pass, tellPerson } from '../lib/hook.mjs'

function safeSessionId(id) {
  const clean = String(id || 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_')
  return clean === '.' || clean === '..' ? 'session' : clean
}

function writeLedger(sessionId, report, event) {
  const dir = join(harnessHome(), 'context')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${safeSessionId(sessionId)}.json`)
  const payload = {
    updatedAt: new Date().toISOString(),
    event,
    sessionId: sessionId || '',
    ...report,
  }
  writeFileSync(file, JSON.stringify(payload, null, 2) + '\n', 'utf8')
  return file
}

guard('context', (input) => {
  const event = input.hook_event_name
  if (event !== 'PreCompact' && event !== 'PostToolUse' && event !== 'Stop') return pass()

  const windowTokens = Number(process.env.HARNESS_CONTEXT_WINDOW) || DEFAULT_WINDOW_TOKENS
  const warnRatio = Number(process.env.HARNESS_CONTEXT_WARN_RATIO) || DEFAULT_WARN_RATIO
  const criticalRatio = Number(process.env.HARNESS_CONTEXT_CRITICAL_RATIO) || DEFAULT_CRITICAL_RATIO

  const report = measureTranscript(input.transcript_path, { windowTokens })
  if (!report.exists) return pass()

  const ledgerFile = writeLedger(input.session_id, report, event)

  if (event === 'PreCompact') {
    const pct = (report.peakRatio * 100).toFixed(1)
    return tellPerson(
      `Harness context snapshot saved before compaction (${report.peakInputTokens.toLocaleString()} tokens, ${pct}% of window) -> ${ledgerFile}`,
    )
  }

  if (event === 'PostToolUse' && report.peakRatio >= warnRatio) {
    const level = report.peakRatio >= criticalRatio ? 'CRITICAL' : 'WARNING'
    const pct = (report.peakRatio * 100).toFixed(1)
    const top = report.topToolOutputs[0]
      ? ` Largest tool output: ${report.topToolOutputs[0].tool} (~${report.topToolOutputs[0].estimatedTokens.toLocaleString()} tokens).`
      : ''
    return tellPerson(
      `Harness context ${level}: ${report.peakInputTokens.toLocaleString()} / ${windowTokens.toLocaleString()} tokens (${pct}%).${top} Record key decisions to harness state and consider compacting.`,
    )
  }

  return pass()
})
