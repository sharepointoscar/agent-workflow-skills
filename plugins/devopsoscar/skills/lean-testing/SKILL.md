---
name: lean-testing
description: >-
  Design, write, run, and audit lean, industry-standard, feature-aligned tests in any
  repository. Enforces strict separation between Unit tests (exported pure logic only, zero
  mocks), Integration tests (real test database + real HTTP API, never mocking DB or API
  layers), and E2E tests (real vertical user journeys). Blocks filler tests and
  issue/phase-numbered test files so every test maps cleanly to an official app feature.
  Use when designing a test plan, writing tests for a feature or bug fix, refactoring bloated
  test suites, or auditing test quality before a PR.
---

# Lean Testing — feature-aligned, real-boundary QA

A project-agnostic testing workflow built to stop test bloat and mock theater. Every test earns its keep by verifying a real boundary and maps cleanly to an official product feature so you can test **Feature A** or **Feature B** on demand.

## STEP 0 — Adapt to THIS project (always first)

Read the repository's own testing authority before writing or running a single test:
- **`CLAUDE.md` / `AGENTS.md`** — mandatory test env file (e.g. `.env.test` vs `.env.local`), forbidden shortcuts, and cleanup rules.
- **Test configs & scripts** (`package.json`, `vitest*.config.*`, `jest.config.*`, `pytest.ini`, `Makefile`) — exact commands for unit, integration, and E2E runs.
- **Existing test directory layout** — honor the repo's folder roots while organizing new tests strictly by official feature/capability name.
- **Safety check:** Confirm the test command targets an isolated test database/environment. **Never** run destructive or integration tests against real developer or production data.

## STEP 1 — Enforce Feature Naming (Zero Issue-Numbered Files)

Every test folder, file, and top-level `describe` block must mirror an **official product feature or capability** (e.g., `time-based-scheduling`, `offline-action-queue`, `auth-otp`, `billing-webhooks`).

- **Forbidden:** `issue-197.test.ts`, `fix-186.test.ts`, `pr-42.test.ts`, `phase-4.2.test.ts`.
- **Goal:** Running tests for one capability is always one obvious command (e.g., `<runner> tests/integration/<feature>/`).
- If fixing a bug, add the regression case inside the existing `<feature>` suite where that capability lives—never spawn a one-off ticket-named test file.

## STEP 2 — Map the Feature Across the Three Strict Testing Types

Before writing code, classify each part of the change into **only** the tier(s) that actually prove it:

| Tier | Target Path | What Belongs Here | Hard Boundary Rule |
|---|---|---|---|
| **Unit** | `tests/unit/<feature>/` | **Exported pure logic functions only**: calculations, date/timezone math, state machines, parsers, schema validation, safety/format guards | **Zero DB mocks, zero HTTP mocks, zero duplicated production logic.** Extract pure helpers before testing so production and tests import the same function. |
| **Integration** | `tests/integration/<feature>/` | **Real database calls + real HTTP API calls** (+ queues/sockets): route → auth → validation → service → storage → DB | **Real test DB only (never mock ORM/SQL/storage). Real HTTP API calls only (never mock controllers).** Only third-party SaaS or browser automation edges outside your server may use explicit test modes (`MOCK_MODE=true`) or wire-level stubs. |
| **E2E / System** | `tests/e2e/<feature>/` | **Real vertical user journeys**: cross-service flows, real browser/desktop UI against the live test server, or real external portals | **No jsdom/mocked-fetch UI filler.** Verify real rendered state, real network calls, and real side effects. |

### Anti-Bloat Principle
Prefer **1 crisp vertical-slice integration test** (exercising HTTP → validation → SQL → Postgres → response + negative cases) over 10 fragmented unit tests that mock every layer between them.

## STEP 3 — Execute Red → Green → Verify

1. **Red:** Write the feature-named test(s) first and execute them against the isolated test environment. Confirm they fail for the expected missing behavior (not broken test setup).
2. **Green:** Implement the minimal production code to pass.
3. **Verify:** Run the targeted `<feature>` suites (unit + integration + E2E as applicable), plus the repo's typecheck and static contract checks (OpenAPI, lint, schema dry-run).
4. **Optional adversarial check:** Delegate authoring or final audit to the `test-engineer` (or read-only `reality-checker`) subagent to confirm real execution and zero mock theater.

## STEP 4 — Pre-PR Anti-Bloat & Seam Audit

Before declaring any feature ready for review, verify every box:
- [ ] Every new or modified test file is named after an official feature/capability (zero issue/PR/phase numbers).
- [ ] Every unit test imports an exported production function and has zero DB/HTTP mocks.
- [ ] Every database assertion ran against the real test database (`.env.test` or isolated test DB).
- [ ] Every API test called the real HTTP API endpoint (including auth, invalid input, and idempotency/dedup negative cases).
- [ ] Zero mocked-fetch / jsdom UI filler tests added where a real browser/app E2E belongs.
- [ ] All test fixtures, DB rows, and background jobs/processes were cleanly torn down.
