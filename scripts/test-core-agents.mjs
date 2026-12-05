#!/usr/bin/env node
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseFrontmatter, syncAntigravity } from './sync-antigravity.mjs'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const EXPECTED_AGENTS = [
  'advisor',
  'api-tester',
  'backend-architect',
  'code-reviewer',
  'devops-automator',
  'frontend-developer',
  'reality-checker',
  'security-engineer',
  'senior-developer',
  'technical-writer',
  'test-engineer',
  'visual-qa-collector',
]

const ANTIGRAVITY_SYNCED_AGENTS = EXPECTED_AGENTS.filter((n) => n !== 'advisor')

const READ_ONLY_AGENTS = new Set([
  'advisor',
  'code-reviewer',
  'reality-checker',
  'visual-qa-collector',
])

const FORBIDDEN_PATTERNS = [
  'qa-playwright-capture.sh',
  'ai/agents/',
  'ai/system/',
  'Livewire',
  'FluxUI',
  'add_header X-XSS-Protection',
  'actions/checkout@v3',
  'AWS/ApplicationELB',
  'YOUR_APP_ID',
]

test('marketplace registers core-agents and vendor-collection filter preserves it', () => {
  const marketplace = JSON.parse(
    readFileSync(join(REPO, '.claude-plugin', 'marketplace.json'), 'utf8'),
  )
  const entry = marketplace.plugins.find((p) => p.name === 'core-agents')
  assert.ok(entry, 'core-agents missing from marketplace.json')
  assert.equal(entry.source, './plugins/core-agents')
  assert.equal(entry.name.startsWith('agents-'), false, 'must not start with agents-')
  assert.equal(entry.name.startsWith('skills-'), false, 'must not start with skills-')
})

test('core-agents plugin manifest and all agents are valid, lean, and clean', () => {
  const manifest = JSON.parse(
    readFileSync(join(REPO, 'plugins', 'core-agents', '.claude-plugin', 'plugin.json'), 'utf8'),
  )
  assert.equal(manifest.name, 'core-agents')
  assert.equal(
    manifest.agents,
    undefined,
    'omit "agents" so Claude Code auto-discovers ./agents/*.md (directory strings fail claude plugin validate)',
  )

  for (const name of EXPECTED_AGENTS) {
    const filePath = join(REPO, 'plugins', 'core-agents', 'agents', `${name}.md`)
    assert.ok(existsSync(filePath), `missing agent file: ${name}.md`)
    const raw = readFileSync(filePath, 'utf8')
    assert.ok(
      raw.length < 5000,
      `${name}.md is ${raw.length} bytes; keep core agents concise (<5000 bytes)`,
    )

    const { meta } = parseFrontmatter(raw, filePath)
    assert.equal(meta.name, name)
    assert.ok(meta.description && meta.description.length > 20)
    assert.equal(meta.effort, 'xhigh')
    assert.ok(meta.tools, `${name}.md must explicitly declare tools`)

    const tools = meta.tools.split(',').map((t) => t.trim())
    if (READ_ONLY_AGENTS.has(name)) {
      assert.equal(tools.includes('Edit'), false, `${name} must not grant Edit`)
      assert.equal(tools.includes('Write'), false, `${name} must not grant Write`)
    }

    for (const bad of FORBIDDEN_PATTERNS) {
      assert.equal(
        raw.includes(bad),
        false,
        `${name}.md contains forbidden legacy pattern "${bad}"`,
      )
    }
  }
})

test('sync-antigravity dry-run writes nothing and real run generates valid plugin + idempotent skills.json', () => {
  const tmpTarget = mkdtempSync(join(tmpdir(), 'agy-sync-test-'))
  try {
    const dry = syncAntigravity({ repo: REPO, target: tmpTarget, dryRun: true })
    assert.equal(dry.agentNames.length, ANTIGRAVITY_SYNCED_AGENTS.length)
    assert.equal(existsSync(join(tmpTarget, 'plugins', 'core-agents')), false)
    assert.equal(existsSync(join(tmpTarget, 'skills.json')), false)

    // Seed an existing skills.json entry to verify non-destructive merge.
    const existingSkillsPath = join(tmpTarget, 'skills.json')
    writeFileSync(
      existingSkillsPath,
      JSON.stringify({ entries: [{ path: '/tmp/custom-skills' }] }, null, 2) + '\n',
      'utf8',
    )

    const run1 = syncAntigravity({ repo: REPO, target: tmpTarget, dryRun: false })
    assert.equal(run1.skillsJsonAction, 'updated')

    const agyManifest = JSON.parse(
      readFileSync(join(tmpTarget, 'plugins', 'core-agents', 'plugin.json'), 'utf8'),
    )
    assert.deepEqual(Object.keys(agyManifest).sort(), [
      'description',
      'displayName',
      'name',
      'version',
    ])
    assert.equal(agyManifest.name, 'core-agents')

    for (const name of ANTIGRAVITY_SYNCED_AGENTS) {
      const agyAgentPath = join(tmpTarget, 'plugins', 'core-agents', 'agents', `${name}.md`)
      const raw = readFileSync(agyAgentPath, 'utf8')
      const { meta } = parseFrontmatter(raw, agyAgentPath)
      assert.equal(meta.name, name)
      assert.equal(meta.subagent, 'true')
      assert.equal(meta.mainAgent, 'false')
      assert.equal(meta.effort, undefined, 'Antigravity agent must drop effort')
      assert.equal(meta.color, undefined, 'Antigravity agent must drop color')

      if (READ_ONLY_AGENTS.has(name)) {
        assert.equal(meta.tools.includes('edit_file'), false)
        assert.equal(meta.tools.includes('write_file'), false)
      } else {
        assert.equal(meta.tools.includes('edit_file'), true)
        assert.equal(meta.tools.includes('write_file'), true)
      }
    }

    assert.equal(
      existsSync(join(tmpTarget, 'plugins', 'core-agents', 'agents', 'advisor.md')),
      false,
      'Claude-only advisor agent must not be synced to Antigravity',
    )

    const swarmSkill = readFileSync(
      join(tmpTarget, 'plugins', 'core-agents', 'skills', 'core-agents-swarm', 'SKILL.md'),
      'utf8',
    )
    const { meta: swarmMeta } = parseFrontmatter(swarmSkill, 'SKILL.md')
    assert.equal(swarmMeta.name, 'core-agents-swarm')
    for (const name of ANTIGRAVITY_SYNCED_AGENTS) {
      assert.ok(swarmSkill.includes(`\`${name}\``), `swarm skill missing ${name}`)
    }

    const skillsConfig = JSON.parse(readFileSync(existingSkillsPath, 'utf8'))
    assert.equal(skillsConfig.entries.length, 2)
    assert.equal(skillsConfig.entries[0].path, '/tmp/custom-skills')
    assert.ok(skillsConfig.entries[1].path.endsWith('/plugins/devopsoscar/skills'))
    assert.equal(
      skillsConfig.entries[1].path.includes('.worktrees'),
      false,
      'skills.json must resolve to permanent main checkout, not an ephemeral worktree',
    )

    // Second run must be idempotent.
    const run2 = syncAntigravity({ repo: REPO, target: tmpTarget, dryRun: false })
    assert.equal(run2.skillsJsonAction, 'unchanged')
    const skillsConfig2 = JSON.parse(readFileSync(existingSkillsPath, 'utf8'))
    assert.equal(skillsConfig2.entries.length, 2)

    // Verify Antigravity harness plugin generated cleanly with hooks.json, mcp_config.json, and 4 skills.
    assert.equal(run1.harnessSynced, true)
    const harnessPlugin = JSON.parse(readFileSync(join(tmpTarget, 'plugins', 'harness', 'plugin.json'), 'utf8'))
    assert.equal(harnessPlugin.name, 'harness')
    const harnessHooks = JSON.parse(readFileSync(join(tmpTarget, 'plugins', 'harness', 'hooks.json'), 'utf8'))
    assert.ok(harnessHooks['harness-governance'].PreToolUse.length >= 8)
    assert.ok(harnessHooks['harness-governance'].Stop.length >= 4)
    const harnessMcp = JSON.parse(readFileSync(join(tmpTarget, 'plugins', 'harness', 'mcp_config.json'), 'utf8'))
    assert.deepEqual(Object.keys(harnessMcp.mcpServers).sort(), [
      'harness-check',
      'harness-graph',
      'harness-lessons',
      'harness-state',
    ])
    assert.equal(
      harnessMcp.mcpServers['harness-state'].args[0].includes('.worktrees'),
      false,
      'harness MCP server must point to permanent main checkout, not ephemeral worktree',
    )
    for (const s of ['harness-receipt', 'harness-state', 'harness-check', 'harness-graph', 'harness-context']) {
      assert.ok(existsSync(join(tmpTarget, 'plugins', 'harness', 'skills', s, 'SKILL.md')))
    }

    // Escaped quotes in double-quoted frontmatter must round-trip cleanly.
    const { meta: quotedMeta } = parseFrontmatter(
      '---\nname: sample\ndescription: "Handles \\"quoted\\" values"\n---\nBody\n',
      'sample.md',
    )
    assert.equal(quotedMeta.description, 'Handles "quoted" values')

    // Non-object skills.json must fail cleanly with a clear error.
    writeFileSync(existingSkillsPath, 'null\n', 'utf8')
    assert.throws(
      () => syncAntigravity({ repo: REPO, target: tmpTarget, dryRun: true }),
      /Expected JSON object/,
    )
  } finally {
    rmSync(tmpTarget, { recursive: true, force: true })
  }
})
