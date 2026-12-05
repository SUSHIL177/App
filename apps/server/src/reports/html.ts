import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { maskValue } from '../logger.js';

export interface ExecutionReportInput {
  execution: {
    id: string;
    workflowId: string;
    workflowVersion: string;
    status: string;
    environment: string;
    correlationId: string | null;
    businessKey: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    createdAt: string;
    error: unknown;
    createdBy: string | null;
  };
  workflowName: string;
  steps: Array<{
    step_id: string;
    step_name: string;
    step_type: string;
    attempt: number;
    status: string;
    input_json: string | null;
    output_json: string | null;
    error_json: string | null;
    validation_json: string | null;
    started_at: string;
    finished_at: string | null;
    duration_ms: number | null;
  }>;
  audit?: unknown[];
}

/** Generate a consolidated JSON + HTML execution report (masked). */
export function generateReport(input: ExecutionReportInput): { jsonPath: string; htmlPath: string; json: unknown } {
  const masked = maskValue(input) as typeof input;
  const report = {
    generatedAt: new Date().toISOString(),
    platform: 'UAP — Universal Automation Platform',
    execution: masked.execution,
    workflow: { id: input.execution.workflowId, name: input.workflowName, version: input.execution.workflowVersion },
    summary: summarize(input),
    steps: masked.steps,
    audit: masked.audit ?? [],
  };

  const base = path.join(config.reportsDir, input.execution.id);
  fs.mkdirSync(config.reportsDir, { recursive: true });
  const jsonPath = `${base}.json`;
  const htmlPath = `${base}.html`;
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(htmlPath, renderHtml(report), 'utf8');
  return { jsonPath, htmlPath, json: report };
}

function summarize(input: ExecutionReportInput): Record<string, unknown> {
  const byStatus: Record<string, number> = {};
  let totalMs = 0;
  for (const s of input.steps) {
    byStatus[s.status] = (byStatus[s.status] ?? 0) + 1;
    totalMs += s.duration_ms ?? 0;
  }
  const start = input.execution.startedAt ? Date.parse(input.execution.startedAt) : null;
  const end = input.execution.finishedAt ? Date.parse(input.execution.finishedAt) : Date.now();
  return {
    totalSteps: input.steps.length,
    byStatus,
    totalStepDurationMs: totalMs,
    wallClockMs: start ? end - start : null,
    successRate:
      input.steps.length > 0
        ? Math.round(((byStatus['succeeded'] ?? 0) / input.steps.length) * 100)
        : 0,
  };
}

const STATUS_COLORS: Record<string, string> = {
  succeeded: '#16a34a',
  failed: '#dc2626',
  skipped: '#94a3b8',
  waiting: '#d97706',
  running: '#2563eb',
  cancelled: '#6b7280',
  running_steps: '#2563eb',
};

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderHtml(report: any): string {
  const summary = report.summary;
  const rows = report.steps
    .map((s: any) => {
      const color = STATUS_COLORS[s.status] ?? '#64748b';
      const err = s.error_json ? `<div class="err">${esc(JSON.parse(s.error_json).message ?? s.error_json)}</div>` : '';
      const validations = s.validation_json
        ? JSON.parse(s.validation_json)
            .map((v: any) => `<span class="val ${v.passed ? 'ok' : 'bad'}">${esc(v.id)}: ${v.passed ? 'PASS' : 'FAIL'}</span>`)
            .join(' ')
        : '';
      return `<tr>
        <td><code>${esc(s.step_id)}</code></td>
        <td>${esc(s.step_name)}</td>
        <td>${esc(s.step_type)}</td>
        <td><span class="badge" style="background:${color}">${esc(s.status)}</span></td>
        <td>${s.attempt}</td>
        <td>${s.duration_ms ?? '—'} ms</td>
        <td>${validations}${err}</td>
      </tr>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>Execution Report — ${esc(report.execution.id)}</title>
<style>
  :root { color-scheme: light; }
  body { font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; margin: 0; background:#f8fafc; color:#0f172a; }
  header { background:#0f172a; color:#fff; padding:20px 32px; }
  header h1 { margin:0; font-size:18px; font-weight:600; }
  header p { margin:6px 0 0; color:#94a3b8; font-size:13px; }
  main { padding:24px 32px; max-width:1200px; margin:0 auto; }
  .cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:12px; margin-bottom:24px; }
  .card { background:#fff; border:1px solid #e2e8f0; border-radius:10px; padding:14px 16px; }
  .card .label { font-size:12px; color:#64748b; text-transform:uppercase; letter-spacing:.04em; }
  .card .value { font-size:22px; font-weight:700; margin-top:4px; }
  table { width:100%; border-collapse:collapse; background:#fff; border:1px solid #e2e8f0; border-radius:10px; overflow:hidden; }
  th, td { text-align:left; padding:10px 12px; font-size:13px; border-bottom:1px solid #f1f5f9; vertical-align:top; }
  th { background:#f8fafc; font-weight:600; color:#334155; }
  .badge { color:#fff; padding:2px 8px; border-radius:99px; font-size:11px; font-weight:600; text-transform:uppercase; }
  .err { color:#b91c1c; font-size:12px; margin-top:4px; }
  .val { font-size:11px; padding:1px 6px; border-radius:4px; margin-right:4px; }
  .val.ok { background:#dcfce7; color:#166534; }
  .val.bad { background:#fee2e2; color:#991b1b; }
  footer { padding:16px 32px; color:#94a3b8; font-size:12px; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size:12px; }
</style>
</head>
<body>
<header>
  <h1>Execution Report — ${esc(report.workflow.name)}</h1>
  <p>Execution <strong>${esc(report.execution.id)}</strong> · Workflow ${esc(report.workflow.id)} v${esc(report.workflow.version)} · Env <strong>${esc(report.execution.environment)}</strong> · Status <strong>${esc(report.execution.status)}</strong></p>
</header>
<main>
  <div class="cards">
    <div class="card"><div class="label">Total steps</div><div class="value">${summary.totalSteps}</div></div>
    <div class="card"><div class="label">Succeeded</div><div class="value" style="color:#16a34a">${summary.byStatus?.succeeded ?? 0}</div></div>
    <div class="card"><div class="label">Failed</div><div class="value" style="color:#dc2626">${summary.byStatus?.failed ?? 0}</div></div>
    <div class="card"><div class="label">Skipped</div><div class="value" style="color:#94a3b8">${summary.byStatus?.skipped ?? 0}</div></div>
    <div class="card"><div class="label">Success rate</div><div class="value">${summary.successRate}%</div></div>
    <div class="card"><div class="label">Wall clock</div><div class="value">${summary.wallClockMs !== null ? Math.round(summary.wallClockMs / 100) / 10 + 's' : '—'}</div></div>
  </div>
  <h2 style="font-size:15px">Step results</h2>
  <table>
    <thead><tr><th>Step ID</th><th>Name</th><th>Type</th><th>Status</th><th>Attempt</th><th>Duration</th><th>Validations / Errors</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  ${report.execution.error ? `<h2 style="font-size:15px;color:#b91c1c">Execution error</h2><pre style="background:#fff;border:1px solid #e2e8f0;padding:12px;border-radius:8px;overflow:auto">${esc(JSON.stringify(report.execution.error, null, 2))}</pre>` : ''}
</main>
<footer>Generated ${esc(report.generatedAt)} · Confidential — sensitive values masked · No data leaves this server</footer>
</body>
</html>`;
}
