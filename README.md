# UAP — Universal Secure Enterprise Workflow Automation & Orchestration Platform

A commercial-grade, extensible business-process automation platform. It combines enterprise RPA-style browser automation, API orchestration, database operations, file/EDI processing, business-rule validation, and cross-system reconciliation into **one deterministic, rule-based product** — with **zero external AI/LLM dependencies**.

> **Security first:** no OpenAI/Gemini/Claude calls, no external screenshot/DOM processing, no credential exfiltration. All execution is local (or inside your private infrastructure).

---

## Repository layout

```
uap/
├── package.json                  # npm workspaces root
├── tsconfig.base.json            # shared strict TS config
├── .env.example                  # configuration template
├── docs/
│   ├── ARCHITECTURE.md           # full 20-point architecture document
│   ├── USER-GUIDE.md             # step-by-step operating guide (source of the PDF)
│   └── WORKFLOW-SCHEMA.md        # workflow JSON schema reference
├── packages/
│   └── workflow-schema/          # shared types + JSON Schema + validators
├── apps/
│   ├── server/                   # Express API, engine, adapters, security
│   │   ├── src/
│   │   │   ├── index.ts          # entrypoint
│   │   │   ├── app.ts            # route assembly
│   │   │   ├── config.ts         # env configuration
│   │   │   ├── logger.ts         # masked structured logging
│   │   │   ├── db/               # SQLite schema + seed
│   │   │   ├── security/         # vault (AES-256-GCM), RBAC, audit
│   │   │   ├── engine/           # orchestration engine + expression language
│   │   │   ├── adapters/         # api, browser, database, file, edi, transform
│   │   │   ├── rules/            # business-rule + reconciliation engine
│   │   │   ├── reports/          # HTML/JSON report generator
│   │   │   └── http/routes/      # REST endpoints
│   │   └── tests/                # 43 vitest unit/integration tests
│   └── web/                      # React + Vite + Tailwind dashboard
├── examples/
│   └── return-management.workflow.json   # 11-step reference workflow
└── scripts/
    └── push-to-remote.sh         # push this repo to any Git remote
```

---

## Quick start

### Prerequisites

- **Node.js ≥ 20** and npm 10+
- No database server needed (SQLite embedded)
- Optional: Playwright for real browser automation (`npx playwright install`)

### Install

```bash
cd uap
npm install
cp .env.example .env
# Generate a real vault key:
#   openssl rand -hex 32   → paste into UAP_VAULT_KEY
```

### Configure

| Variable | Purpose | Default |
|---|---|---|
| `PORT` | API server port | `4000` |
| `UAP_VAULT_KEY` | AES-256-GCM master key for credential vault | dev placeholder |
| `UAP_SESSION_TTL` | Session lifetime (seconds) | `28800` |
| `UAP_EGRESS_ALLOWLIST` | Comma-separated hosts the API adapter may call (empty = all) | empty |
| `UAP_DATA_DIR` | SQLite + reports + file sandbox directory | `./data` |
| `UAP_ADMIN_PASSWORD` | Initial admin password (seeded on first run) | `admin-dev-change-me` |

> ⚠️ In production: set a real `UAP_VAULT_KEY`, a strong `UAP_ADMIN_PASSWORD`, and an egress allowlist. The server refuses to start with the dev vault key when `NODE_ENV=production`.

### Run (development — two terminals)

```bash
# Terminal 1 — API + engine
npm run dev:server

# Terminal 2 — dashboard
npm run dev:web
```

- API: http://localhost:4000/api/health  
- Dashboard: http://localhost:5173 (proxies `/api` to the server)  
- Login: `admin` / `admin-dev-change-me` (or your `UAP_ADMIN_PASSWORD`)

### Run (production build)

```bash
npm run build          # builds schema, server, web
npm run start --workspace @uap/server   # serves API on :4000
# serve apps/web/dist with any static host, proxy /api → :4000
```

### Test

```bash
npm test               # 43 tests: engine, expressions, rules, vault, RBAC, adapters
npm run typecheck      # strict TypeScript across all workspaces
```

---

## Using the platform (summary — full guide in docs/USER-GUIDE.md)

1. **Register an application** → *Applications* page: name, type (`api`/`browser`/`database`/`file`/`edi`), base URL, environment, auth type. Store credentials with the **Credentials** button (encrypted in the vault; never displayed again).
2. **Author a workflow** → *Workflow Builder*: paste/edit the JSON definition (schema below), click **Validate**, then **Save**. Saving the same id auto-versions it (`1.0.0 → 1.0.1`).
3. **Execute** → open the workflow, fill inputs, pick an environment, **Execute**. Watch live progress in *Execution Center*.
4. **Approve** high-risk/production runs when prompted (Approver role).
5. **Inspect failures** → execution detail shows step timeline, attempts, error classification, and validation results. **Recover** re-runs from the last successful checkpoint and refuses to blindly re-run non-idempotent steps.
6. **Report** → *Generate report* produces masked HTML + JSON under `data/reports/`.
7. **Govern** → *Security & Audit* has the append-only audit trail and the global **Emergency Stop**.

---

## Workflow definition (schema v1)

Minimal example:

```json
{
  "schemaVersion": 1,
  "id": "hello_world",
  "name": "Hello",
  "version": "1.0.0",
  "environments": ["dev"],
  "steps": [
    {
      "id": "greet",
      "name": "Greet",
      "type": "transform",
      "operation": "transform.template",
      "inputs": { "template": "Hello {{ inputs.name }}!" }
    }
  ]
}
```

Step types: `api`, `browser`, `database`, `file`, `edi`, `connector`, `transform`, `validate`, `condition`, `loop`, `parallel`, `subworkflow`, `approval`, `wait`.

Expression language (safe — no `eval`): paths (`steps.x.output.y`), comparisons, `&& || !`, and functions like `exists()`, `len()`, `default()`, `contains()`, `now()`. Templates use `{{ ... }}`.

Full reference: **docs/WORKFLOW-SCHEMA.md**.

---

## Architecture at a glance

```
┌──────────────┐     REST/SSE      ┌─────────────────────────────┐
│  React GUI   │ ◄───────────────► │  Express API (RBAC, audit)  │
└──────────────┘                   └──────────────┬──────────────┘
                                                  │
                                     ┌────────────▼────────────┐
                                     │  Orchestration Engine   │
                                     │  (state, retry, checkpoints,
                                     │   approvals, cancel, recovery)
                                     └────────────┬────────────┘
                                                  │ AdapterRegistry
              ┌──────────┬──────────┬─────────────┼──────────┬──────────┐
              ▼          ▼          ▼             ▼          ▼          ▼
           APIAdapter  Browser   Database        File       EDI     Transform
           (fetch +    (Playwright Adapter      (sandboxed) (generic) (pure)
            allowlist)  or mock)  (read-only)
                                                  │
                                     ┌────────────▼────────────┐
                                     │ SQLite (WAL) + AES vault│
                                     └─────────────────────────┘
```

Design principles: **modular monolith**, technology-independent engine, adapters as plugins, deterministic rules (never probabilistic AI), least-privilege RBAC, encrypted credentials, masked logs/reports, egress allowlisting, checkpointed recovery with duplicate-transaction protection.

See **docs/ARCHITECTURE.md** for the complete 20-point architecture document.

---

## Browser Recorder

Record real browser interactions and save them as native UAP workflows:

1. Navigate to **Browser Recorder** in the dashboard.
2. Enter a URL (http/https) → **Open Browser** — a controlled Chromium window opens on the server machine.
3. **Start Recording**, interact with the site (clicks, typing, dropdowns, checkboxes, navigation, iframe actions).
4. Watch steps appear live with generated locators (role → label → placeholder → text → testid → stable attrs → CSS), each validated for uniqueness against the live page.
5. Edit / reorder / disable / duplicate steps, test locators, attach assertions.
6. **Save as workflow** → schema-valid, versioned UAP workflow.
7. **Run workflow** → executes through the existing engine; monitor in Execution Center; generate HTML/JSON reports.

Security: no external AI; password values are never recorded; navigation is SSRF-guarded and honors `UAP_EGRESS_ALLOWLIST`; sessions expire and are cleaned up; every lifecycle action is audited; browsers launch via Playwright pipe (no exposed debug port).

Setup (real browser required):

```bash
npm install playwright --workspace @uap/server
npx playwright install chromium
# optional: allow recording against localhost during development
export UAP_RECORDER_ALLOW_PRIVATE=true
```

Without Playwright the recorder returns a clear 501 error; regular workflow *replay* still falls back to the browser adapter's mock mode as before.

API reference: **docs/API.md** § Browser Recorder.

## First real workflow: Return Management

`examples/return-management.workflow.json` implements the 11-step return process (Narvar → branch → Shopify → CGI → D365 → parallel SFMC/EDI-943 → async wait → reconciliation → webhook → approval → summary) **entirely from generic steps**. It is a configuration, not a code change — exactly how every other business process should be built.

To run it for real: register each system as an application, store credentials in the vault, and repoint the step paths at your endpoints.

---

## Pushing to a Git remote

```bash
# From the repository root:
./scripts/push-to-remote.sh https://github.com/<you>/<repo>.git
# or for GitLab/SSH:
./scripts/push-to-remote.sh git@github.com:<you>/<repo>.git
```

The script commits everything (respecting `.gitignore`) and pushes to the remote you specify. If the remote needs authentication, configure it first (`git config credential.helper`, SSH keys, or a token in the URL).

---

## Security checklist for production

- [ ] `UAP_VAULT_KEY` = `openssl rand -hex 32`, stored in your secret manager
- [ ] `UAP_ADMIN_PASSWORD` set before first boot; change admin password immediately
- [ ] `UAP_EGRESS_ALLOWLIST` limits outbound hosts
- [ ] `NODE_ENV=production`
- [ ] HTTPS termination in front of the API
- [ ] Playwright installed only on dedicated execution workers if browser steps are used
- [ ] Database file permissions restricted to the service account
- [ ] Review audit log regularly; test Emergency Stop

## License

UNLICENSED — proprietary. © your organization.
