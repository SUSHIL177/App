# UAP User & Operator Guide

**Universal Secure Enterprise Workflow Automation & Orchestration Platform**  
Version 0.1 · Covers installation, daily operation, and administration.

---

## 1. What this platform does

UAP lets you automate any repetitive, rule-driven business process across your applications — e-commerce, supply chain, finance, HR, CRM, IT — using one central product:

- **Automate** — call APIs, drive browsers, query databases, process files/EDI.
- **Orchestrate** — chain steps with conditions, loops, parallel branches, sub-workflows, approvals.
- **Validate** — assert business outcomes and reconcile data across systems.
- **Monitor** — watch live execution timelines and async completion conditions.
- **Recover** — retry safely from checkpoints without duplicating critical operations.

Security is built in: credentials are encrypted, roles control access, every action is audited, and **no data ever leaves your servers for AI services** — there are none.

---

## 2. Installation

**Requirements:** Node.js 20+, npm 10+. No external database required.

```bash
# 1. Unpack the repository, then:
cd uap
npm install

# 2. Configure
cp .env.example .env
openssl rand -hex 32        # paste output into UAP_VAULT_KEY in .env

# 3. Start (development)
npm run dev:server           # terminal 1 — API on http://localhost:4000
npm run dev:web              # terminal 2 — dashboard on http://localhost:5173
```

**First login:** `admin` / `admin-dev-change-me`  
Change it immediately: Settings → create a new admin user, or set `UAP_ADMIN_PASSWORD` before first boot.

**Production checklist:** `NODE_ENV=production`, real `UAP_VAULT_KEY`, strong admin password, `UAP_EGRESS_ALLOWLIST` set, HTTPS in front of the API. The server refuses to start in production with the development vault key.

**Optional browser automation:**

```bash
npm install playwright --workspace @uap/server
npx playwright install chromium   # or firefox, webkit
```

Without Playwright the browser adapter runs in **mock mode** (deterministic dry-runs) so everything else still works.

---

## 3. Configuration reference

| Env var | Meaning | Default |
|---|---|---|
| `PORT` | API port | 4000 |
| `UAP_VAULT_KEY` | Credential encryption key (openssl rand -hex 32) | dev placeholder |
| `UAP_SESSION_TTL` | Login session length (seconds) | 28800 |
| `UAP_EGRESS_ALLOWLIST` | Hosts the API adapter may reach, comma-separated; empty = all | empty |
| `UAP_DATA_DIR` | Database, reports, file sandbox | ./data |
| `UAP_FILE_ROOT` | File adapter sandbox root | $UAP_DATA_DIR/files |
| `UAP_ADMIN_PASSWORD` | Seed admin password (first run only) | admin-dev-change-me |
| `UAP_LOG_LEVEL` | debug\|info\|warn\|error | info |
| `NODE_ENV` | development\|production | development |

---

## 4. Roles and permissions

| Role | Can do |
|---|---|
| **Admin** | Everything, including security settings, emergency stop, user management |
| **Architect** | Everything technical + production access + view security/vault metadata |
| **Engineer** | Build/run workflows, manage applications & credentials (non-prod), cancel runs |
| **Approver** | Run workflows, approve/reject approval steps |
| **Business user** | Run workflows, view executions/reports |
| **Viewer** | Read-only |

Production (`prod`) environments are restricted to **admin** and **architect**. High-risk production runs additionally require admin/architect to trigger.

---

## 5. Everyday workflows

### 5.1 Register an application

1. **Applications → + Register application**
2. Enter name, type (`api`, `browser`, `database`, `file`, `edi`, `connector`, `custom`), base URL, environment, auth type, security classification.
3. Click **Credentials**, enter the secret (API key / bearer token / `user:pass` for basic / DB password), **Seal into vault**.  
   Secrets are AES-256-GCM encrypted; they are never shown again and never logged.
4. Click **Test** to probe connectivity (HTTP apps).

Workflows reference the application by id — never by URL or secret — so changing endpoints or rotating keys never touches your workflow definitions.

### 5.2 Create a workflow

1. **Workflow Builder → New / edit workflow (JSON)**
2. Edit the sample (or paste your definition). Structure explained in `docs/WORKFLOW-SCHEMA.md`.
3. Click **Validate** — fix any listed issues.
4. Click **Save workflow** — saving an existing id creates the next version automatically.

Key authoring rules:
- Give every step a unique `id`; reference outputs as `steps.<id>.output.*`.
- Mark risky steps `idempotency: "non-idempotent"` (payments, refunds, creates) so the engine never blind-retries them.
- Use `when` guards for optional steps, `condition` for if/else, `parallel` for concurrency, `approval` for human sign-off, `wait.until` for async downstream processes.
- Attach `validation` rules to prove each step produced the right business outcome.

### 5.3 Execute a workflow

1. Open the workflow → fill inputs → choose environment → **Execute**.
2. Follow live progress in **Execution Center** (auto-refreshes).
3. Open the execution for the step timeline: status per step, attempts, durations, validation results, error details.

API-triggered runs:

```bash
curl -X POST http://localhost:4000/api/executions \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"workflowId":"return_management_v1","inputs":{"rmaId":"RMA-1","orderId":"O-9"},"environment":"dev"}'
```

### 5.4 Approvals

When a run hits an `approval` step (or a gated production run), its status becomes **waiting_approval**.  
An approver opens the execution and clicks **Approve** or **Reject**. Approval resumes from the checkpoint; rejection fails the run with the comment recorded.

### 5.5 Failure triage and recovery

1. Open the failed execution — the red error panel shows classification (`network`, `timeout`, `business_rule`, `auth`, …) and message.
2. Expand individual steps for inputs/outputs/validation details — you can see *exactly* which step failed and why.
3. Fix the underlying issue (endpoint, data, permission).
4. Click **Recover** — the engine re-runs only from the first incomplete step.  
   If a non-idempotent step already succeeded, recovery **refuses** until you verify business state and force it (`{"force":true}` via API).
5. **Cancel** is always available for running executions.

### 5.6 Reports

On any finished execution: **Generate report** → opens masked HTML (also saved as JSON) under `data/reports/`.  
**Reports & Analytics** lists all reports with workflow, status, success rate, and step counts.  
The dashboard shows totals, success/failure counts, active runs, and a 14-day trend.

---

## 6. Security operations

- **Audit trail** — Security & Audit page: append-only history of logins, creates, updates, executions, approvals, denials, emergency stops. Filter by time; details are JSON.
- **Emergency stop** — big red button (admin). Engaging it halts all running executions at the next step boundary and fails new ones until released. Test it during commissioning.
- **Egress allowlist** — set `UAP_EGRESS_ALLOWLIST=api.shopify.com,api.narvar.com` so the API adapter can only reach approved hosts.
- **Masking** — logs, persisted contexts, and reports automatically mask emails, card-like numbers, and keys named password/secret/token/authorization/api-key.
- **No external AI** — the platform makes no calls to OpenAI, Gemini, Claude, or any model API. All processing is local.

---

## 7. Monitoring and maintenance

| Task | How |
|---|---|
| Health check | `GET /api/health` |
| Live stats | `GET /api/executions/stats/overview` |
| Stuck runs | Filter Execution Center by `running` older than expected → Cancel or Recover |
| DB growth | `data/uap.db` (WAL). Archive old executions by deleting rows in a maintenance window |
| Reports cleanup | Delete old files in `data/reports/` |
| Backup | Stop server, copy `data/` directory |
| Upgrade | `git pull && npm install && npm run build`, restart |
| Dependency audit | `npm audit` (run in CI) |

---

## 8. Example: the 11-step Return Management workflow

`examples/return-management.workflow.json` demonstrates a realistic cross-system process:

1. **Narvar** — look up return status (API)  
2. **Branch** — if in transit → Watchtower browser check; else → open SFSC case  
3. **Shopify** — cancel fulfilment units (non-idempotent, no blind retry)  
4. **CGI** — update RMA record  
5. **D365** — validate warehouse receipt (read-only SQL + validation rule)  
6. **Parallel** — SFMC email + generate **EDI 943** for the 3PL  
7. **Wait** — poll until D365 posting completes (no fixed sleeps)  
8. **Reconcile** — refund vs approved amount assertion  
9. **Postman-managed API** — completion webhook  
10. **Approval** — required when refund ≥ 500  
11. **Finalize** — summary template + final validations  

**To adapt it to your systems:** register each system in Applications, store its credentials, then edit the step `path`/`url` fields to your endpoints. No platform code changes — that is the point of the product.

---

## 9. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `401 Missing bearer token` | Not logged in / expired session | Log in again (sessions last 8 h by default) |
| `Forbidden: requires X` | Role lacks permission | Ask admin to change role in Settings |
| `Egress blocked` | Host not allowlisted | Add host to `UAP_EGRESS_ALLOWLIST`, restart |
| `Path escapes sandbox` | File path outside `UAP_FILE_ROOT` | Use relative paths under the sandbox |
| `No adapter registered` | Step type not wired | Check `GET /api/meta` for registered adapters |
| `Emergency stop engaged` | Global stop active | Security page → Release |
| Browser steps say `mock: true` | Playwright not installed | `npm i playwright -w @uap/server && npx playwright install` |
| Workflow save: validation failed | Schema/semantic issues | Fix listed `path — message` entries |
| `UNIQUE constraint` on workflow save | Concurrent edit | Reload and re-save (auto-bump handles normal re-saves) |
| Execution stuck `waiting_approval` | No approver yet | Approve/reject in execution detail |

---

## 10. Getting help from the code

- Architecture: `docs/ARCHITECTURE.md`
- Schema: `docs/WORKFLOW-SCHEMA.md`
- Tests: `npm test` (43 tests) — use as executable documentation
- API surface: `apps/server/src/http/routes/*`
- Adding an adapter: implement `AutomationAdapter`, register in `adapters/registry.ts`

*End of guide.*
