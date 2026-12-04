# UAP Workflow Definition — Schema v1 Reference

Canonical JSON Schema: `packages/workflow-schema/src/workflow.schema.json`  
TypeScript types: `packages/workflow-schema/src/types.ts`  
Validation entry points: `validateWorkflow()` (structural), `validateWorkflowFull()` (structural + semantic)

---

## Top-level object

| Field | Type | Required | Notes |
|---|---|---|---|
| `schemaVersion` | integer `1` | ✅ | Bump only with a migration path |
| `id` | `^[a-z0-9][a-z0-9_-]{1,63}$` | ✅ | Stable key; re-saving same id creates a new version |
| `name` | string ≤ 200 | ✅ | Display name |
| `description` | string ≤ 4000 | | |
| `version` | `semver x.y.z` | ✅ | Auto-bumped patch on conflict |
| `owner` | string | | |
| `environments` | `dev|qa|stage|uat|prod[]` | | Where the workflow may run |
| `metadata` | object | | Free-form business tags |
| `inputs` | map of input specs | | `{ type: string\|number\|boolean\|object\|array, required?, default?, description? }` |
| `steps` | Step[] ≥ 1 | ✅ | Execution order (containers nest) |
| `execution` | object | | `maxParallelism` (1–64), `defaultTimeoutMs`, `defaultRetry`, `riskLevel` (`low\|medium\|high`), `requiresApproval` |
| `finalValidation` | ValidationRule[] | | Cross-step assertions after run |

---

## Step object (common fields)

| Field | Type | Notes |
|---|---|---|
| `id` | string | Unique across the whole tree |
| `name` | string | Display name |
| `type` | enum | See step types below |
| `description` | string | |
| `when` | expression | Skip step if falsy |
| `applicationId` | string | Registry id supplying base URL + vault secrets |
| `operation` | string | Adapter operation, e.g. `http.request` |
| `inputs` | object | Values may contain `{{ … }}` templates |
| `outputsTo` | path | Copies full step output to e.g. `vars.refund` |
| `timeout.timeoutMs` | 100–3600000 | Hard per-attempt timeout |
| `retry` | RetryPolicy | `maxAttempts` 1–10, `initialDelayMs`, `maxDelayMs`, `backoff: fixed\|exponential`, `retryOn: classification[]` |
| `validation` | ValidationRule[] | Post-step assertions |
| `onError` | `fail\|continue\|skip` | `continue` suppresses failure and moves on |
| `idempotency` | `idempotent\|non-idempotent` | Non-idempotent steps: no blind retries; recovery gate |
| `tags` | string[] | |

### ValidationRule

```json
{ "id": "refund_match", "expression": "abs(a - b) < 0.01", "message": "Refund must match approval", "severity": "error|warning" }
```

### RetryPolicy

```json
{ "maxAttempts": 3, "initialDelayMs": 500, "maxDelayMs": 8000, "backoff": "exponential", "retryOn": ["network", "timeout"] }
```

Classifications: `browser, application, api, auth, database, network, integration, file, edi, business_rule, data_mismatch, timeout, downstream, config, unknown`.  
`business_rule`, `config`, and most 4xx `auth/api` errors are non-retryable by design.

---

## Step types

| Type | Required extras | Behavior |
|---|---|---|
| `api` | `operation: http.request\|http.poll` | HTTP call; poll adds `untilPath/untilEquals/intervalMs/timeoutMs` |
| `browser` | `operation: browser.*` | Playwright or mock |
| `database` | `operation: db.query\|db.get\|db.execute\|db.count` | Read-only unless app `allowWrites` |
| `file` | `operation: file.*` | Sandboxed under `UAP_FILE_ROOT` |
| `edi` | `operation: edi.parse\|generate\|validate\|extract` | Generic envelopes |
| `connector` | `inputs.adapter` names adapter | Same as api by default |
| `transform` | `operation: transform.*` | Pure data manipulation |
| `validate` | `operation: transform.assert` | Inline assertion, non-retryable failure |
| `condition` | `inputs.expression`, `branches`, `elseBranch?` | If/else over step sequences |
| `loop` | `loop: { over, itemVariable, maxIterations? }`, `branches` | Iterates array from expression |
| `parallel` | `parallel: { branches: Step[][], mode: all\|any }` | Concurrent sequences |
| `subworkflow` | `subworkflow: { workflowId, inputMapping? }` | Runs another registered workflow |
| `approval` | `approval: { requiredRole, timeoutMs? }` | Pauses for human approval |
| `wait` | `wait: { until?, pollIntervalMs?, timeoutMs? }` | Poll condition or bounded delay |

---

## Expression language

Safe evaluator — **no eval/Function**.

- **Paths:** `steps.fetch.output.body.total`, `inputs.orderId`, `vars.flag`, `env.name`
- **Operators:** `+ - * / % == != < <= > >= && || !` and grouping
- **Functions:** `exists(x) len(x) lower(x) upper(x) trim(x) contains(a,b) startsWith(a,b) endsWith(a,b) default(x,fallback) abs(x) round(x[,p]) now()`
- **Literals:** numbers, `'strings'`, `true`, `false`, `null`
- **Templates:** `"… {{ expr }} …"` — whole-string `{{ expr }}` preserves type (objects/arrays/numbers)

Examples:

```
steps.ship.output.status == 'Shipped' && exists(steps.ship.output.tracking)
default(inputs.refund, 0) > 500
contains(vars.roles, 'approver')
```

---

## Context document

```jsonc
{
  "inputs":  { /* declared inputs + defaults */ },
  "steps":   { "<stepId>": { "output": { /* adapter output */ }, "metrics": {} } },
  "vars":    { /* outputsTo targets and loop scratch */ },
  "env":     { "name": "prod" },
  "execution": { "id": "exec_…", "correlationId": "…", "startedAt": "…" }
}
```

---

## Complete minimal example

```json
{
  "schemaVersion": 1,
  "id": "hello",
  "name": "Hello workflow",
  "version": "1.0.0",
  "environments": ["dev"],
  "inputs": { "name": { "type": "string", "required": true } },
  "steps": [
    { "id": "greet", "name": "Greet", "type": "transform",
      "operation": "transform.template",
      "inputs": { "template": "Hello {{ inputs.name }}" } },
    { "id": "check", "name": "Check", "type": "validate",
      "operation": "transform.assert",
      "inputs": { "expression": "len(steps.greet.output.text) > 5", "message": "Greeting too short" } }
  ],
  "finalValidation": [
    { "id": "done", "expression": "exists(steps.check.output.passed)", "message": "Not finished" }
  ]
}
```

Validate with `POST /api/workflows/validate` or the Workflow Builder’s **Validate** button.
