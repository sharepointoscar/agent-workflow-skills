#!/usr/bin/env node
/**
 * Syncs first-party customizations from this repository into Google Antigravity (~/.gemini/config)
 * without duplicating skills or modifying ~/.claude/.
 *
 *   node scripts/sync-antigravity.mjs [--dry-run] [--target <dir>] [--skip-skills-json]
 *
 * What it manages:
 *   1. <target>/plugins/core-agents/
 *      - plugin.json
 *      - agents/*.md          (translated from plugins/core-agents/agents/*.md to native Antigravity tools)
 *      - skills/core-agents-swarm/SKILL.md  (role roster for /swarm coordinators)
 *   2. <target>/skills.json   (non-destructive merge adding plugins/devopsoscar/skills)
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const DEFAULT_REPO = resolve(SCRIPT_DIR, '..')
const DEFAULT_TARGET = join(homedir(), '.gemini', 'config')

const RESERVED_ANTIGRAVITY_NAMES = new Set([
  'self',
  'browser',
  'research',
  'deepagent',
  'review-agent',
])

const CLAUDE_TO_AGY_TOOLS = new Map([
  ['Read', ['read_file']],
  ['Glob', ['read_file']],
  ['Grep', ['read_file']],
  ['Edit', ['edit_file']],
  ['MultiEdit', ['edit_file']],
  ['Write', ['write_file']],
  ['Bash', ['run_command', 'manage_task']],
  ['WebSearch', ['search_web']],
  ['WebFetch', ['search_web']],
])

const DEFAULT_ALL_AGY_TOOLS = [
  'read_file',
  'edit_file',
  'write_file',
  'run_command',
  'manage_task',
  'search_web',
]

function parseArgs(argv) {
  const opts = {
    dryRun: false,
    skipSkillsJson: false,
    repo: DEFAULT_REPO,
    target: DEFAULT_TARGET,
    help: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--dry-run') {
      opts.dryRun = true
    } else if (arg === '--skip-skills-json') {
      opts.skipSkillsJson = true
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true
    } else if (arg === '--target') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-')) throw new Error('--target requires a directory path')
      opts.target = resolve(argv[++i])
    } else if (arg === '--repo') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-')) throw new Error('--repo requires a directory path')
      opts.repo = resolve(argv[++i])
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return opts
}

function usage() {
  return [
    'Usage: node scripts/sync-antigravity.mjs [options]',
    '',
    'Options:',
    '  --dry-run           Show planned changes without writing files',
    '  --target <dir>      Antigravity config root (default: ~/.gemini/config)',
    '  --repo <dir>        Repository root (default: parent of scripts/)',
    '  --skip-skills-json  Do not update <target>/skills.json',
    '  -h, --help          Show this help message',
  ].join('\n')
}

export function parseFrontmatter(content, sourcePath) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!match) {
    throw new Error(`Missing YAML frontmatter in ${sourcePath}`)
  }
  const rawYaml = match[1]
  const body = match[2].replace(/^\r?\n+/, '')
  const meta = {}

  for (const rawLine of rawYaml.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const sep = line.indexOf(':')
    if (sep === -1) {
      throw new Error(`Unsupported frontmatter line in ${sourcePath}: ${line}`)
    }
    const key = line.slice(0, sep).trim()
    let val = line.slice(sep + 1).trim()
    if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
      try {
        val = JSON.parse(val)
      } catch {
        val = val.slice(1, -1)
      }
    } else if (val.length >= 2 && val.startsWith("'") && val.endsWith("'")) {
      val = val.slice(1, -1).replace(/''/g, "'")
    }
    meta[key] = val
  }

  return { meta, body }
}

export function mapToolsToAntigravity(rawTools, sourcePath) {
  if (!rawTools) return [...DEFAULT_ALL_AGY_TOOLS]
  const cleaned = rawTools.replace(/^\[|\]$/g, '')
  const grants = cleaned
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)

  const mapped = []
  const seen = new Set()
  for (const grant of grants) {
    const agyTools = CLAUDE_TO_AGY_TOOLS.get(grant)
    if (!agyTools) {
      throw new Error(`Unsupported Claude tool "${grant}" in ${sourcePath}`)
    }
    for (const tool of agyTools) {
      if (!seen.has(tool)) {
        seen.add(tool)
        mapped.push(tool)
      }
    }
  }
  if (mapped.length === 0) {
    throw new Error(`No mapped Antigravity tools produced for ${sourcePath}`)
  }
  return mapped
}

function yamlQuote(str) {
  return JSON.stringify(String(str))
}

function resolveCanonicalSkillsPath(repoDir) {
  const candidateInRepo = join(repoDir, 'plugins', 'devopsoscar', 'skills')
  try {
    const commonDir = execFileSync(
      'git',
      ['-C', repoDir, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim()
    if (commonDir.endsWith('/.git')) {
      const mainCheckout = dirname(commonDir)
      const candidateInMain = join(mainCheckout, 'plugins', 'devopsoscar', 'skills')
      if (existsSync(candidateInMain)) {
        return candidateInMain
      }
    }
  } catch {
    // Non-git directory or git unavailable; fall back to repoDir.
  }
  return candidateInRepo
}

function buildSwarmSkill(agents, pluginDir) {
  const lines = [
    '---',
    'name: core-agents-swarm',
    'description: "Curated 10-agent role roster for /swarm coordinators. Load when planning a /swarm to assign standard engineering, security, documentation, QA, and read-only review roles."',
    '---',
    '',
    '# Core Agents Roster for `/swarm`',
    '',
    'Use these canonical roles when staffing a `/swarm`. Keep read-only verifiers/reviewers on',
    '`workspace: "inherit"` and parallel code authors on `workspace: "share"`.',
    '',
    '| Role | Access | Persona Definition | Purpose |',
    '|---|---|---|---|',
  ]

  for (const agent of agents) {
    const isReadOnly =
      !agent.agyTools.includes('edit_file') && !agent.agyTools.includes('write_file')
    const access = isReadOnly ? 'Read-only' : 'Read / Write'
    const personaPath = join(pluginDir, 'agents', `${agent.name}.md`)
    const desc = agent.description.replace(/\|/g, '\\|')
    lines.push(`| \`${agent.name}\` | ${access} | \`${personaPath}\` | ${desc} |`)
  }

  lines.push(
    '',
    '## Briefing Pattern',
    '',
    'When calling `swarm{action:"add", name, brief, workspace}`, instruct the worker to read its',
    'persona file first and obey its Non-Negotiable Rules and Output Contract:',
    '',
    '```text',
    `First read ${join(pluginDir, 'agents', '<role>.md')} and follow its rules and output contract.`,
    'Then complete your scoped assignment: ...',
    '```',
    '',
  )

  return lines.join('\n')
}

export function syncAntigravity({ repo, target, dryRun = false, skipSkillsJson = false }) {
  const srcPluginRoot = join(repo, 'plugins', 'core-agents')
  const srcManifestPath = join(srcPluginRoot, '.claude-plugin', 'plugin.json')
  const srcAgentsDir = join(srcPluginRoot, 'agents')

  if (!existsSync(srcManifestPath)) {
    throw new Error(`Missing source plugin manifest: ${srcManifestPath}`)
  }
  if (!existsSync(srcAgentsDir)) {
    throw new Error(`Missing source agents directory: ${srcAgentsDir}`)
  }

  const srcManifest = JSON.parse(readFileSync(srcManifestPath, 'utf8'))
  const agentFiles = readdirSync(srcAgentsDir)
    .filter((f) => f.endsWith('.md'))
    .sort()

  if (agentFiles.length === 0) {
    throw new Error(`No agent markdown files found in ${srcAgentsDir}`)
  }

  const parsedAgents = agentFiles.map((file) => {
    const stem = file.slice(0, -3)
    const fullPath = join(srcAgentsDir, file)
    const { meta, body } = parseFrontmatter(readFileSync(fullPath, 'utf8'), fullPath)

    if (!meta.name) throw new Error(`Missing "name" in ${fullPath}`)
    if (meta.name !== stem) {
      throw new Error(`Frontmatter name "${meta.name}" does not match filename "${stem}" in ${fullPath}`)
    }
    if (RESERVED_ANTIGRAVITY_NAMES.has(meta.name)) {
      throw new Error(`Agent name "${meta.name}" collides with a built-in Antigravity agent`)
    }
    if (!meta.description) throw new Error(`Missing "description" in ${fullPath}`)

    const agyTools = mapToolsToAntigravity(meta.tools, fullPath)
    const rendered = [
      '---',
      `name: ${meta.name}`,
      `description: ${yamlQuote(meta.description)}`,
      'subagent: true',
      'mainAgent: false',
      `tools: [${agyTools.join(', ')}]`,
      '---',
      '',
      body.trimEnd(),
      '',
    ].join('\n')

    return {
      name: meta.name,
      description: meta.description,
      agyTools,
      rendered,
    }
  })

  const destPluginDir = join(target, 'plugins', 'core-agents')
  const destAgentsDir = join(destPluginDir, 'agents')
  const destSwarmSkillDir = join(destPluginDir, 'skills', 'core-agents-swarm')

  const agyManifest = {
    name: 'core-agents',
    displayName: srcManifest.displayName || 'Core Engineering & QA Agents',
    version: srcManifest.version || '1.0.0',
    description: srcManifest.description,
  }

  const swarmSkillContent = buildSwarmSkill(parsedAgents, destPluginDir)

  const skillsJsonPath = join(target, 'skills.json')
  const devopsoscarSkillsPath = resolveCanonicalSkillsPath(repo)
  let nextSkillsConfig = null
  let skillsJsonAction = 'skipped'

  if (!skipSkillsJson && existsSync(devopsoscarSkillsPath)) {
    let existing = {}
    if (existsSync(skillsJsonPath)) {
      const parsed = JSON.parse(readFileSync(skillsJsonPath, 'utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`Expected JSON object in ${skillsJsonPath}`)
      }
      existing = parsed
    }
    const entries = Array.isArray(existing.entries) ? [...existing.entries] : []
    const normalizedTarget = resolve(devopsoscarSkillsPath)
    const alreadyPresent = entries.some((entry) => {
      if (!entry || typeof entry.path !== 'string') return false
      const expanded = entry.path.startsWith('~/')
        ? join(homedir(), entry.path.slice(2))
        : entry.path
      return resolve(expanded) === normalizedTarget
    })

    if (!alreadyPresent) {
      entries.push({ path: normalizedTarget })
      nextSkillsConfig = { ...existing, entries }
      skillsJsonAction = existsSync(skillsJsonPath) ? 'updated' : 'created'
    } else {
      nextSkillsConfig = existing
      skillsJsonAction = 'unchanged'
    }
  }

  if (!dryRun) {
    rmSync(destPluginDir, { recursive: true, force: true })
    mkdirSync(destAgentsDir, { recursive: true })
    mkdirSync(destSwarmSkillDir, { recursive: true })

    writeFileSync(
      join(destPluginDir, 'plugin.json'),
      JSON.stringify(agyManifest, null, 2) + '\n',
      'utf8',
    )
    for (const agent of parsedAgents) {
      writeFileSync(join(destAgentsDir, `${agent.name}.md`), agent.rendered, 'utf8')
    }
    writeFileSync(join(destSwarmSkillDir, 'SKILL.md'), swarmSkillContent, 'utf8')

    if (nextSkillsConfig && skillsJsonAction !== 'unchanged') {
      mkdirSync(target, { recursive: true })
      writeFileSync(
        skillsJsonPath,
        JSON.stringify(nextSkillsConfig, null, 2) + '\n',
        'utf8',
      )
    }
  }

  return {
    dryRun,
    destPluginDir,
    agentNames: parsedAgents.map((a) => a.name),
    swarmSkillPath: join(destSwarmSkillDir, 'SKILL.md'),
    skillsJsonPath,
    skillsJsonAction,
    devopsoscarSkillsPath,
  }
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))

if (isDirectRun) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    if (opts.help) {
      console.log(usage())
      process.exit(0)
    }
    const result = syncAntigravity(opts)
    const prefix = result.dryRun ? '[dry-run] Would sync' : 'Synced'
    console.log(`${prefix} ${result.agentNames.length} core agents -> ${result.destPluginDir}`)
    console.log(`  Agents: ${result.agentNames.join(', ')}`)
    console.log(`  Swarm skill: ${result.swarmSkillPath}`)
    console.log(
      `  skills.json: ${result.skillsJsonAction} (${result.skillsJsonPath} -> ${result.devopsoscarSkillsPath})`,
    )
  } catch (err) {
    console.error(`Error: ${err.message}`)
    process.exit(1)
  }
}
