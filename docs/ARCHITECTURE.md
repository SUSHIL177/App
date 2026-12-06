# UAP — System Architecture Document

**Universal Secure Enterprise Workflow Automation & Orchestration Platform**  
Version 0.1 · Status: Phase 1–2 foundation implemented

---

## 1. Understanding of the product

UAP is a *platform*, not a script collection. Organizations register **applications** (Shopify, D365, Narvar, internal services, databases, EDI partners…), compose **versioned JSON workflows** from generic step types, and let a deterministic **orchestration engine** execute, validate, monitor, and recover them across technologies. The Return Management process is the first reference implementation — built from the same primitives as every future process. Nothing industry-specific is hardcoded.

Five core capabilities map directly onto subsystems:

| Capability | Subsystem |
|---|---|
| Automate | Adapter layer (API, browser, DB, file, EDI, transform) |
| Orchestrate | Execution engine (state machine, parallelism, sub-workflows) |
| Validate | Rules engine (expressions, assertions, reconciliation) |
| Monitor | Execution center (live step timeline, async wait/poll) |
| Recover | Checkpoints, retry policies, idempotency guards, approvals |

---

## 2. Recommended system architecture

**Modular monolith** with clean internal boundaries so execution workers can be extracted later:

```
┌────────────────────────────── Frontend (React SPA) ──────────────────────────────┐
│ Dashboard · Applications · Workflows · Execution Center · Reports · Security     │
└────────────────────────────────────┬─────────────────────────────────────────────┘
                                     │ HTTP/JSON (+ bearer token)
┌────────────────────────────────────▼─────────────────────────────────────────────┐
│ API Layer (Express)                                                              │
│  auth · applications · workflows · executions · rules · reports · security       │
│  RBAC middleware · audit middleware · error handler · egress policy              │
└──────┬───────────────────────────────┬──────────────────────────┬────────────────┘
       │                               │                          │
┌──────▼──────────┐  ┌─────────────────▼──────────────┐  ┌────────▼─────────────┐
│ Security module │  │ Orchestration engine           │  │ Reporting engine     │
│ vault AES-GCM   │  │ · state machine + checkpoints  │  │ HTML + JSON (masked) │
│ RBAC matrix     │  │ · retry/backoff · cancellation │  │ aggregates / trends  │
│ sessions        │  │ · approvals · emergency stop   │  └──────────────────────┘
│ audit (append)  │  │ · resume/recovery · timeouts   │
│ masking        │  │ · expression engine (no eval)  │
└──────┬──────────┘  └─────────────────┬──────────────┘
       │                               │ AdapterRegistry (plugin boundary)
       │                 ┌─────────────┼─────────────┬───────────┬──────────┐
       │                 ▼             ▼             ▼           ▼          ▼
       │            API adapter    Browser       Database      File       EDI
       │            (fetch+poll)   (Playwright/  (read-only    (sandbox)  (generic
       │                          mock)         default)                 parser)
       └───────────────┬──────────────────────────────────────────────────────┘
                       ▼
              SQLite (WAL) · vault ciphertext · reports dir · file sandbox
```

Rationale: the engine never imports Playwright or SQL drivers directly — it only knows `AdapterRegistry`. That keeps the core testable, technology-independent, and ready for distributed workers.

---

## 3. Technology stack and justification

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript (strict) | One language across stack; strong typing for workflow schemas |
| Backend | Node.js 20 + Express 4 | Mature, simple, great fetch/streaming; easy to secure |
| Database | SQLite via better-sqlite3 (WAL) | Zero-ops embedded DB for MVP; same SQL shapes port to PostgreSQL |
| Browser automation | Playwright (optional dep) | Chromium/Chrome/Edge/Firefox/WebKit; auto-falls back to mock mode |
| Frontend | React 18 + Vite 6 | Fast DX, standard SPA tooling |
| Styling | Tailwind CSS 3 | Consistent design system, dark/light via CSS variables |
| Validation | Ajv (JSON Schema draft-07) | Standard workflow schema validation |
| Tests | Vitest | Fast TS-native unit + integration tests |
| Sessions | Opaque bearer tokens, SHA-256 hashed at rest | Simple, revocable, no JWT secret sprawl |
| Credential crypto | AES-256-GCM + scrypt KDF | Authenticated encryption; scrypt for passwords |
| Packaging | npm workspaces monorepo | Shared schema package; extractable services later |

Deliberate omissions for MVP: message queue (in-process async is sufficient ≤ hundreds of concurrent runs), microservices (premature), external AI (forbidden by requirements).

---

## 4. Architecture diagram

See §2 (deployment/logical diagram). Data-flow view:

```
User → GUI/API → create execution (pending)
                → engine picks it up (running)
                → per step: interpolate inputs → adapter call → persist step_run
                → validations & rules evaluated → context updated
                → approval steps pause (waiting_approval) → resume from checkpoint
                → finish: succeeded/failed/cancelled → report generated on demand
```

---

## 5. Project folder structure

Documented in README.md §Repository layout. Key contracts:

- `packages/workflow-schema` — the *only* place workflow shape is defined; server and future tools import it.
- `apps/server/src/adapters/*` — one file per technology; register in `adapters/registry.ts`.
- `apps/server/src/engine/*` — pure orchestration; no HTTP, no framework types.
- `apps/web/src/pages/*` — one page per product surface.

---

## 6. Frontend and backend design

**Backend** follows a thin-route / fat-domain split:
- Routes: auth, validation, RBAC checks, audit, status codes.
- Domain: engine, rules, adapters, vault — independently unit-tested.
- Cross-cutting: masked structured logging, consistent error envelope `{ error }`, error classification on every failure.

**Frontend** is a token-authenticated SPA:
- `api.ts` centralizes fetch, token attach, 401 redirect.
- `auth.tsx` exposes `{ user, login, logout }` context.
- Pages poll (4–5 s) for live execution status — no websocket dependency in MVP; SSE can be added at `/api/executions/:id/events` later.
- Theme: `dark` class + CSS variables (`--surface`, `--ink`, …) with localStorage persistence.

---

## 7. Universal workflow engine architecture

State machine per execution: `pending → running → (waiting_approval | waiting_async) → succeeded | failed | cancelled | stopped`.

- **Sequential driver** walks `steps[]`; container steps (`condition`, `loop`, `parallel`, `subworkflow`) recurse.
- **Context** is a single JSON document: `{ inputs, steps, vars, env, execution }`; every step output lands at `steps.<id>.output`.
- **Expression engine** (`engine/expression.ts`): hand-written tokenizer + recursive-descent parser + evaluator. No `eval`, no `Function`. Supports literals, paths, comparisons, boolean logic, and a whitelist of pure functions. `{{ … }}` templates interpolate with type preservation for whole-template expressions.
- **Retries**: per-step or workflow-default policy — `maxAttempts`, `initialDelayMs`, `fixed|exponential` backoff, `maxDelayMs`, optional `retryOn` classification filter. Non-retryable errors (business rules, config, 4xx auth) fail fast.
- **Idempotency guard**: steps marked `idempotency: "non-idempotent"` are never blind-retried; recovery refuses to re-run them if they already succeeded unless forced after manual state verification.
- **Checkpoints**: every attempt writes a `step_runs` row; recovery re-executes with `resume: true`, skipping steps that already have a succeeded row.
- **Cancellation**: one `AbortController` per execution, checked between steps and passed into adapters/fetch.
- **Emergency stop**: settings flag checked at every step boundary; new runs fail immediately with `EmergencyStopError`.
- **Approvals**: `approval` step inserts a row, sets `waiting_approval`, returns; GUI/API decision resumes with checkpoint semantics.
- **Async wait**: `wait.until` polls an expression on the context with interval/timeout — never arbitrary fixed sleeps as the primary sync mechanism.
- **Parallelism**: `Promise.allSettled` over branches with shared context and per-branch completed-step sets; `mode: all|any`.

---

## 8. Connector / plugin architecture

1. **Application registry** (`applications` table): identity, type, base URL, environment, connector type, config JSON, security class, status. Workflows reference `applicationId`, never URLs or secrets.
2. **Credential vault** (`credentials` table): AES-256-GCM ciphertext; decrypted only in-memory inside the engine when building `AdapterAppContext.secrets`.
3. **Adapter contract** (`adapters/types.ts`):

```ts
interface AutomationAdapter {
  type: string;
  operations(): string[];
  execute(req, ctx): Promise<AdapterResult>;
}
```

New technologies (SFTP, queues, desktop, webhooks) = new adapter file + `registry.register(...)`. The engine, GUI, schema, and reports are untouched.

4. **Auth injection**: adapter reads `app.config.authType` and attaches bearer/api-key/basic headers from vault secrets — workflows never see them.

---

## 9. Automation engine architectures

**API** — global `fetch` with: method/path/body templating, expected-status validation, dot-path extraction, header/secret auth, per-request timeout, egress allowlist enforcement (`assertEgressAllowed`), and `http.poll` (interval + until-condition + timeout).

**Browser** — structural Playwright wrapper: navigate/click/fill/select/check/getText/attribute/press/wait/screenshot/upload/extract; per-execution session reuse; headed/headless; browser type selectable (chromium/firefox/webkit). If Playwright isn’t installed → **mock mode** with in-memory page model (deterministic dry-runs, CI-safe).

**Database** — per-call connections; default **read-only** (regex guard blocks write statements unless application config `allowWrites: true`); parameter binding; enterprise drivers (PG/MySQL/SQL Server/Oracle) plug into the same class later.

**File** — all paths jailed to `UAP_FILE_ROOT` (traversal blocked); read/write/list/exists/compare + CSV/JSON parsers.

**EDI** — generic envelope parser/generator (ISA/GS/ST…SE/GE/IEA) with configurable separators; validation (ST/SE counts, control numbers); element extraction. No partner or guide hardcoded — segments come from the workflow/connector config.

**Transform/Validate** — pure in-memory map/filter/template/assert/coalesce for field mapping and inline business assertions.

---

## 10. Business rules and validation engine

Independent module (`rules/engine.ts`):

- **Step validation**: `validation[]` on any step — expressions over `steps.<id>.output`; failures classified `business_rule` (non-retryable) with user message.
- **Final validation**: workflow-level `finalValidation` runs after all steps; `severity: error` fails the run, `warning` records only.
- **Cross-system reconciliation**: `reconcile(source, target, mappings)` with per-field paths, numeric tolerance, required flags → structured mismatch report (`missing_source | missing_target | value_mismatch`).
- Rules are data (JSON), so business users define them without touching code.

Examples supported out of the box:
- `IF status == 'Shipped' THEN exists(tracking)` → `steps.s.output.status != 'Shipped' || exists(steps.s.output.tracking)`
- refund amount match → `abs(steps.r.output.amount - steps.r.output.approved) < 0.01`

---

## 11. Workflow JSON schema

Canonical draft-07 schema at `packages/workflow-schema/src/workflow.schema.json`, TypeScript types alongside, structural (Ajv) + semantic validation (unique ids, known sub-workflows) in `validate.ts`.

Top-level: `schemaVersion, id, name, version, owner?, environments?, metadata?, inputs?, steps[], execution?, finalValidation?`.  
Per step: `id, name, type, when?, applicationId?, operation?, inputs?, outputsTo?, timeout?, retry?, validation?, onError?,` plus type-specific blocks (`branches/elseBranch`, `loop`, `parallel`, `subworkflow`, `approval`, `wait`, `idempotency?, tags?`).  
Full field reference: `docs/WORKFLOW-SCHEMA.md`.

---

## 12. Execution state management

- `executions` row: status, environment, correlation/business keys, inputs, masked context snapshot, error, timestamps.
- `step_runs` rows: one per attempt — inputs, output, error, validations, duration → the live timeline and recovery source of truth.
- Context persisted (masked) at state transitions; never contains raw credentials (scrubber strips `password|secret|token|authorization|api-key` keys).
- Correlation IDs combine business keys with random suffix for traceability across systems.
- Uniqueness: workflow versions via `UNIQUE(id, version)`; executions are immutable history.

---

## 13. Security and data flow

**Boundary model** — everything is inside your perimeter:

| Zone | Controls |
|---|---|
| Frontend | No secrets stored; token in localStorage; all output from API already masked |
| API | Bearer auth, RBAC per route, env restrictions (prod = admin/architect), audit on every mutation, 401/403 handling |
| Engine | Emergency stop, cancellation, idempotency guards, approval gates, no eval |
| Adapters | Egress allowlist, file sandbox, DB read-only default, mock-safe browser |
| Vault | AES-256-GCM; key only from env; plaintext exists only in adapter memory per run |
| Logs | JSON lines; `maskValue` redacts sensitive keys, masks emails/PANs |
| Reports | Generated through `maskValue` before write |
| Database | WAL, FK on, service-account file permissions, no credentials in SQL |
| Network | Optional `UAP_EGRESS_ALLOWLIST`; production startup refuses dev vault key |

**Threat notes**: local ≠ secure — hence allowlisting, least-privilege RBAC, encrypted vault, append-only audit, approval gates for high-risk/prod, and explicit non-AI processing guarantee (no outbound calls except configured business endpoints).

---

## 14. Database schema (SQLite, portable to PostgreSQL)

Tables: `users, sessions, applications, credentials, workflows, executions, step_runs, approvals, rules, audit_log, settings`.  
Key relationships: `step_runs → executions` (CASCADE), `credentials → applications` (CASCADE), `approvals → executions`. Indexes on execution status/workflow/created_at and audit time. Schema lives in `db/database.ts` (idempotent `CREATE TABLE IF NOT EXISTS`) — a migration framework (numbered SQL files) is the first Phase 7 item.

---

## 15. Reporting engine

On demand per execution: `generateReport()` → `data/reports/<execId>.json` + `.html`.  
Contents: workflow metadata, summary (counts by status, success %, wall clock, step durations), full step table with attempts/validations/errors, audit slice — all masked.  
Aggregate analytics: `/api/executions/stats/overview` powers dashboard cards + 14-day trend; Reports page lists generated artifacts with filters available on executions endpoint (date/status/workflow/env).

---

## 16. MVP feature breakdown (what’s implemented)

**Done in this drop (Phase 1 + core Phase 2/4/5):**
- Monorepo, strict TS, tests (43), docs, PDF guide
- SQLite schema, seed, config, masked logger
- Auth (login/logout/users), RBAC (6 roles), sessions, audit log
- Credential vault (AES-256-GCM), application registry + test endpoint
- Workflow schema v1 + validation + versioning
- Engine: sequential/condition/loop/parallel/subworkflow/wait/approval, retry/backoff, timeouts, cancellation, checkpoint resume, emergency stop, non-idempotent guard
- Expression language + interpolation (safe)
- Adapters: API (incl. poll), browser (Playwright or mock), DB (read-only), file (sandbox), EDI (generic), transform/validate
- Rules + reconciliation engine
- Reports HTML/JSON, dashboard stats, full REST API
- React GUI: Dashboard, Applications, Workflows (+JSON editor), Workflow detail/execute, Execution center (live), Execution detail (approve/cancel/recover/report), Reports, Security (audit + e-stop), Settings (users/roles/adapters)
- Example 11-step Return Management workflow (config-only)

**Browser Recorder (Phase 3 increment, implemented):**
- `recorder/` service owns headed-Chromium sessions (Playwright pipe — no debug port), context-level `exposeBinding` + init-script instrumentation captures meaningful DOM events (click/fill/select/check/press/submit/scroll/upload) with duplicate coalescing
- Locator engine builds role→label→placeholder→text→testid→stable-attr→CSS candidates from live element snapshots and **validates match counts against the live page** before claiming uniqueness
- Serializer emits native schema-v1 workflows (`type: browser`, structured `inputs.locator`) that run on the unmodified engine via the extended browser adapter
- URL policy blocks non-http(s), embedded credentials, private/metadata addresses (DNS-resolved) and honors the egress allowlist; navigation attempts are re-checked via `context.route`
- Sessions: ownership checks, TTL sweeper, shutdown cleanup, audit events; password values never persisted

**Explicitly deferred (identified, not pretended):**
- Visual drag-and-drop canvas (JSON editor is the MVP authoring surface; React Flow canvas is Phase 3)
- ~~Browser recorder~~ → **implemented** (see above); still deferred: Firefox/WebKit recording, cross-origin iframes, CDP codegen export
- Scheduler UI + cron runner (API-triggered and manual exist; scheduler is Phase 4)
- Postman collection importer (API adapter already covers the request shapes)
- SSO, distributed agents, connector marketplace (Phase 7)
- PostgreSQL/MySQL drivers, desktop adapter, message queues (interfaces exist)

---

## 17. Development roadmap

| Phase | Scope | Status |
|---|---|---|
| 1 Architecture & foundation | repo, backend, DB, security, registry, dashboard | ✅ |
| 2 Automation engines | Playwright (optional), API, file, DB, EDI | ✅ (mock browser fallback) |
| 3 Workflow platform | schema ✅, **visual builder**, action library, recorder | 🟡 |
| 4 Orchestration | engine ✅, async events, scheduler, distributed workers | 🟡 |
| 5 Validation & reporting | rules ✅, reconciliation ✅, HTML reports ✅, trends ✅ | ✅ |
| 6 First real workflow | Return Management reference (config, not code) | ✅ example |
| 7 Enterprise expansion | multi-user ✅, SSO, advanced RBAC, agents, marketplace | ⬜ |

---

## 18. Technical risks and mitigations

| Risk | Mitigation |
|---|---|
| Non-idempotent double-execution (payments, refunds) | `idempotency` flag, no blind retry, recovery verification gate, force flag required |
| Credential leakage via logs/reports/context | Central `maskValue`, context scrubber, vault-only secrets, tests |
| Browser flakiness | Retries with backoff, mock mode for CI, per-execution sessions, timeouts everywhere |
| Expression injection / unsafe eval | Hand-written parser; whitelist functions; no dynamic code execution |
| Egress abuse (SSRF) | Allowlist with subdomain-suffix matching, URL validation |
| Long-running / stuck executions | Timeouts per step and per wait, cancellation, emergency stop |
| Schema drift | Single schema package, versioned `schemaVersion`, auto version-bump on save |
| SQLite write contention | WAL mode; extract PostgreSQL when multi-node |
| Playwright install weight | Optional dependency; graceful mock fallback |
| Approval deadlocks | Approval timeout field; cancel path always available |
| Scale (1000s concurrent) | Engine is stateless-per-run → move to worker processes/queue in Phase 7 |

---

## 19. Estimated development complexity

| Area | Person-weeks (experienced team) |
|---|---|
| Foundation + security + registry | 3–4 |
| Engine + expression language + recovery | 4–5 |
| Adapters (API/browser/DB/file/EDI) | 3–4 |
| Rules + reporting | 2 |
| GUI (7 surfaces) | 4–5 |
| Visual builder + recorder (Phase 3) | 4–6 |
| Scheduler + async events (Phase 4) | 2–3 |
| Enterprise (SSO, agents, marketplace) | 6–8 |
| **MVP delivered here** | **≈ 16–20 person-weeks equivalent** |

Complexity drivers: cross-system variance, security review burden, and recovery correctness — not raw code volume.

---

## 20. Recommended initial scope

Ship exactly what’s in this repository: the platform core (registry → workflow → execute → validate → recover → report) with mock/demo applications, plus the Return Management workflow as a **configuration artifact** proving the acceptance criteria. Next increments in order: (1) visual builder, (2) scheduler, (3) real endpoint bring-up for the return process, (4) PostgreSQL + migrations, (5) SSO/RBAC hardening.

**Acceptance criteria coverage:** new app registration ✅ · new connector (adapter) ✅ · workflow without core changes ✅ · mixed browser/API/DB/file/EDI steps ✅ · conditional + parallel ✅ · data passing between steps/apps ✅ · async monitoring (`wait`, `http.poll`) ✅ · outcome validation ✅ · precise failure location (step timeline + classification) ✅ · safe recovery ✅ · consolidated report ✅ · history + audit ✅ · no external AI ✅ · new workflows without redesign ✅.
