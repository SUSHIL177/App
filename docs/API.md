# UAP REST API Reference

Base URL: `http://localhost:4000/api` (development).  
Authentication: `Authorization: Bearer <token>` from `POST /auth/login`.  
Errors: `{ "error": "<message>" }` with 400/401/403/404/409/422/501/502 as appropriate.

## Core resources (existing)

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/auth/login` | public | `{ username, password }` → `{ token, expiresAt, user }` |
| GET | `/auth/me` | authenticated | current user |
| GET/POST | `/applications` | `app:read` / `app:write` | application registry |
| POST | `/applications/:id/credentials` | `vault:write` | seals secret into AES-256-GCM vault |
| GET/POST | `/workflows` | `workflow:read` / `workflow:write` | POST validates + versions |
| POST | `/workflows/validate` | `workflow:read` | dry validation |
| POST | `/executions` | `workflow:execute` | `{ workflowId, inputs, environment }` → 202 `{ executionId }` |
| GET | `/executions/:id` | `execution:read` | live step timeline |
| POST | `/executions/:id/cancel\|approve\|recover\|report` | per-route RBAC | recovery blocks non-idempotent re-runs |
| GET | `/executions/stats/overview` | `execution:read` | dashboard aggregates |
| GET | `/reports` · `/reports/:id/html` | `report:read` | masked HTML/JSON reports |
| GET | `/security/audit` | `audit:read` | append-only trail |
| POST | `/security/emergency-stop` | `security:write` | `{ engage: true\|false }` |

## Browser Recorder

All recorder routes live under `/browser-recorder`. Sessions are owned: non-admins only see/control their own (403 otherwise).

### Open a browser session

```http
POST /browser-recorder/sessions
{ "url": "https://example.com", "headless": false, "captureScroll": false }
```
→ `201 { session: RecorderSessionPublic }`

Errors: `400` invalid URL / non-http(s) / credentials-in-URL / blocked by policy or allowlist · `501` Playwright not installed · `502` browser launch/navigation failed.

`RecorderSessionPublic`:
```json
{
  "id": "rec_ses_…", "status": "ready|browser_opening|recording|paused|stopped|error",
  "url": "https://example.com/", "pageTitle": "…",
  "steps": [ RecordedStep ], "events": [ { "at", "level", "message" } ],
  "error": null, "savedWorkflowId": null, "createdBy": "usr_…", "headless": false
}
```

`RecordedStep`:
```json
{
  "id": "step_2", "action": "click", "element": "Login",
  "locator": { "strategy": "role", "role": "button", "name": "Login" },
  "locatorStatus": "unique|ambiguous|unverified",
  "locatorConfidence": "high|medium|low",
  "locatorCandidates": [ { "strategy", "expression", "matches" } ],
  "value": "", "sensitive": false, "enabled": true,
  "idempotency": "non-idempotent", "validation": [], "capturedAt": "ISO"
}
```

### Lifecycle & capture

| Method | Path | Body | Effect |
|---|---|---|---|
| GET | `/sessions/:id` | — | full session state (polled by UI, 2 s) |
| POST | `/sessions/:id/start` | — | `ready/stopped/paused → recording`; seeds Navigate step |
| POST | `/sessions/:id/pause` | — | `recording → paused` (events ignored while paused) |
| POST | `/sessions/:id/resume` | — | `paused → recording` |
| POST | `/sessions/:id/stop` | — | `recording/paused → stopped` |
| POST | `/sessions/:id/clear` | — | remove all steps |
| POST | `/sessions/:id/navigate` | `{ url }` | policy-checked goto; records Navigate while recording |
| POST | `/sessions/:id/history` | `{ direction: "back"\|"forward" }` | real history nav; records step |
| GET | `/sessions/:id/screenshot` | — | PNG live preview (rate-limited, 429 on burst) |
| DELETE | `/sessions/:id` | — | close browser + destroy session |

### Steps, locators, save

```http
PUT /browser-recorder/sessions/:id/steps
{ "steps": [ …full replacement list… ] }
```
Validates: array shape, unique ids, action presence, strips sensitive values.

```http
POST /browser-recorder/sessions/:id/test-locator
{ "locator": { "strategy": "css", "value": "#submit" } }
→ { "matches": 1, "status": "unique", "expression": "#submit" }
```
`status`: `unique` | `no_match` | `ambiguous`.

```http
POST /browser-recorder/sessions/:id/save-workflow
{ "workflowId": "my_recording", "name": "My recording", "environments": ["dev"] }
→ 201 { "workflowId": "my_recording", "version": "1.0.0", "definition": { … } }
```
Definition passes `validateWorkflowFull` before insert; same id auto-versions (`1.0.1`, …). `422` if the generated workflow fails validation; `400` for bad ids or no steps.

### Replay

No new endpoints — saved recordings are ordinary workflows:

```http
POST /executions  { "workflowId": "my_recording", "inputs": {}, "environment": "dev" }
→ 202 { "executionId": "exec_…" }
GET  /executions/:exec_…          # step timeline, errors, validations
POST /executions/:exec_…/report   # masked HTML + JSON
```

### Configuration

| Env | Default | Purpose |
|---|---|---|
| `UAP_RECORDER_ALLOW_PRIVATE` | `false` | allow localhost/private targets (dev) |
| `UAP_RECORDER_TTL_MINUTES` | `30` | idle session expiry |

### Security notes

- No external AI/LLM calls; events, DOM snapshots, screenshots stay inside the UAP server.
- Password field values are discarded at capture time (`sensitive: true`, `value: ""`).
- Navigation policy runs at open, at controlled goto, and on every main-frame document request (`context.route`) — SSRF/allowlist enforcement cannot be bypassed by in-page redirects.
- Playwright launches via pipe (no `--remote-debugging-port`); contexts are fresh and closed on session end/TTL/shutdown.
- Audit actions: `recorder_session_opened`, `recorder_started`, `recorder_stopped`, `recorder_steps_updated`, `recorder_workflow_saved`, `recorder_session_closed`.
