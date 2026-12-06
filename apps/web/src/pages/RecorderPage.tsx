import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Page } from '../App';
import type { LocatorSpec, RecorderSessionPublic, RecordedStep } from '../recorder-types';

type Dialog =
  | { kind: 'edit'; step: RecordedStep; index: number }
  | { kind: 'assert'; step: RecordedStep; index: number }
  | { kind: 'save' }
  | null;

const STATUS_STYLES: Record<string, string> = {
  idle: 'bg-slate-500/15 text-slate-400',
  browser_opening: 'bg-amber-500/15 text-amber-500 animate-pulse',
  ready: 'bg-emerald-500/15 text-emerald-500',
  recording: 'bg-red-500/15 text-red-500',
  paused: 'bg-orange-500/15 text-orange-500',
  stopped: 'bg-slate-500/15 text-slate-400',
  error: 'bg-red-500/15 text-red-500',
};

const ACTION_COLORS: Record<string, string> = {
  navigate: 'bg-blue-500/15 text-blue-500',
  click: 'bg-purple-500/15 text-purple-500',
  fill: 'bg-teal-500/15 text-teal-500',
  select: 'bg-cyan-500/15 text-cyan-500',
  check: 'bg-indigo-500/15 text-indigo-500',
  press: 'bg-slate-500/15 text-slate-400',
  submit: 'bg-rose-500/15 text-rose-500',
  upload: 'bg-amber-500/15 text-amber-500',
  scroll: 'bg-lime-500/15 text-lime-600',
  back: 'bg-orange-500/15 text-orange-500',
  forward: 'bg-orange-500/15 text-orange-500',
};

function locatorText(l: LocatorSpec): string {
  switch (l.strategy) {
    case 'role':
      return `role=${l.role}${l.name ? `[name="${l.name}"]` : ''}`;
    case 'label':
      return `getByLabel("${l.name ?? ''}")`;
    case 'placeholder':
      return `placeholder="${l.value ?? ''}"`;
    case 'text':
      return `text="${l.value ?? ''}"`;
    case 'testid':
      return `data-testid="${l.value ?? ''}"`;
    case 'xpath':
      return `xpath=${l.value}`;
    default:
      return String(l.value ?? '');
  }
}

export default function RecorderPage() {
  const [url, setUrl] = useState('https://example.com');
  const [session, setSession] = useState<RecorderSessionPublic | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [screenshot, setScreenshot] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [editDraft, setEditDraft] = useState<RecordedStep | null>(null);
  const [assertDraft, setAssertDraft] = useState({ id: '', expression: '', message: '' });
  const [saveDraft, setSaveDraft] = useState({ workflowId: '', name: '', environment: 'dev' });
  const [testResult, setTestResult] = useState<Record<string, string>>({});
  const [logs, setLogs] = useState<string[]>([]);
  const pollRef = useRef<number | null>(null);
  const shotRef = useRef<number | null>(null);

  const sessionId = session?.id ?? null;

  const refresh = useCallback(async () => {
    if (!sessionId) return;
    try {
      const r = await api.get<{ session: RecorderSessionPublic }>(`/browser-recorder/sessions/${sessionId}`);
      setSession(r.session);
      setError(null);
      setLogs(r.session.events.map((e) => `[${e.level}] ${e.message}`));
    } catch (e) {
      // session expired — reset
      setSession(null);
      setScreenshot(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [sessionId]);

  // Poll session state while a session exists
  useEffect(() => {
    if (!sessionId) return;
    void refresh();
    pollRef.current = window.setInterval(() => void refresh(), 2000);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [sessionId, refresh]);

  // Poll screenshot while browser is open (rate-limited server-side)
  useEffect(() => {
    if (!sessionId || !session || session.status === 'error') {
      setScreenshot(null);
      return;
    }
    const tick = async () => {
      try {
        const res = await fetch(`/api/browser-recorder/sessions/${sessionId}/screenshot`, {
          headers: { authorization: `Bearer ${localStorage.getItem('uap-token') ?? ''}` },
        });
        if (res.ok) {
          const blob = await res.blob();
          setScreenshot(URL.createObjectURL(blob));
        }
      } catch {
        /* preview optional */
      }
    };
    void tick();
    shotRef.current = window.setInterval(() => void tick(), 2500);
    return () => {
      if (shotRef.current) clearInterval(shotRef.current);
    };
  }, [sessionId, session?.status, session]);

  async function action(path: string, body?: unknown, method = 'POST') {
    setBusy(true);
    setError(null);
    try {
      const r =
        method === 'PUT'
          ? await api.put<{ session: RecorderSessionPublic }>(path, body)
          : await api.post<{ session: RecorderSessionPublic }>(path, body);
      setSession(r.session);
      setLogs(r.session.events.map((e) => `[${e.level}] ${e.message}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function openBrowser() {
    if (!/^https?:\/\/.+/i.test(url.trim())) {
      setError('Enter a valid http:// or https:// URL');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ session: RecorderSessionPublic }>('/browser-recorder/sessions', {
        url: url.trim(),
        headless: false,
        captureScroll: false,
      });
      setSession(r.session);
      setLogs(r.session.events.map((e) => `[${e.level}] ${e.message}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function closeBrowser() {
    if (!sessionId) return;
    setBusy(true);
    try {
      await api.del(`/browser-recorder/sessions/${sessionId}`);
      setSession(null);
      setScreenshot(null);
      setLogs([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveSteps(steps: RecordedStep[]) {
    if (!sessionId) return;
    await action(`/browser-recorder/sessions/${sessionId}/steps`, { steps }, 'PUT');
  }

  function moveStep(index: number, dir: -1 | 1) {
    if (!session) return;
    const steps = [...session.steps];
    const target = index + dir;
    if (target < 0 || target >= steps.length) return;
    [steps[index], steps[target]] = [steps[target]!, steps[index]!];
    void saveSteps(steps);
  }

  function deleteStep(index: number) {
    if (!session) return;
    const steps = session.steps.filter((_, i) => i !== index);
    void saveSteps(steps);
  }

  function duplicateStep(index: number) {
    if (!session) return;
    const src = session.steps[index]!;
    const copy: RecordedStep = {
      ...src,
      id: `${src.id}_copy_${Date.now().toString(36)}`,
      description: src.description ? `${src.description} (copy)` : undefined,
    };
    const steps = [...session.steps];
    steps.splice(index + 1, 0, copy);
    void saveSteps(steps);
  }

  function toggleStep(index: number) {
    if (!session) return;
    const steps = session.steps.map((s, i) => (i === index ? { ...s, enabled: !s.enabled } : s));
    void saveSteps(steps);
  }

  function openEdit(index: number) {
    if (!session) return;
    setEditDraft({ ...session.steps[index]! });
    setDialog({ kind: 'edit', step: session.steps[index]!, index });
  }

  async function testDraftLocator() {
    if (!editDraft || !sessionId) return;
    setTestResult((m) => ({ ...m, [editDraft.id]: 'testing…' }));
    try {
      const r = await api.post<{ matches: number; status: string }>(`/browser-recorder/sessions/${sessionId}/test-locator`, {
        locator: editDraft.locator,
      });
      setTestResult((m) => ({ ...m, [editDraft.id]: `${r.status} (${r.matches} match${r.matches === 1 ? '' : 'es'})` }));
    } catch (e) {
      setTestResult((m) => ({ ...m, [editDraft.id]: e instanceof Error ? e.message : 'error' }));
    }
  }

  function commitEdit() {
    if (!session || !editDraft || dialog?.kind !== 'edit') return;
    if (editDraft.sensitive) editDraft.value = '';
    const steps = session.steps.map((s, i) => (i === dialog.index ? editDraft : s));
    void saveSteps(steps);
    setDialog(null);
    setEditDraft(null);
  }

  function openAssert(index: number) {
    if (!session) return;
    const step = session.steps[index]!;
    setAssertDraft({ id: `assert_${step.id}`, expression: `exists(steps.${slugId(step)}.output)`, message: '' });
    setDialog({ kind: 'assert', step, index });
  }

  function commitAssert() {
    if (!session || dialog?.kind !== 'assert') return;
    if (!assertDraft.id || !assertDraft.expression) return;
    const steps = session.steps.map((s, i) => {
      if (i !== dialog.index) return s;
      const validation = [
        ...(s.validation ?? []),
        { id: assertDraft.id, expression: assertDraft.expression, message: assertDraft.message || undefined, severity: 'error' as const },
      ];
      return { ...s, validation };
    });
    void saveSteps(steps);
    setDialog(null);
  }

  function slugId(step: RecordedStep): string {
    // Step ids in the saved workflow are rec_<n>_<slug>; the expression editor
    // lets users type the real id, this is only a convenience default.
    return step.id;
  }

  async function testLocator(index: number) {
    if (!session) return;
    const step = session.steps[index]!;
    try {
      const r = await api.post<{ matches: number; status: string; expression: string }>(
        `/browser-recorder/sessions/${session.id}/test-locator`,
        { locator: step.locator },
      );
      setTestResult((m) => ({
        ...m,
        [step.id]: `${r.status} (${r.matches} match${r.matches === 1 ? '' : 'es'})`,
      }));
    } catch (e) {
      setTestResult((m) => ({ ...m, [step.id]: e instanceof Error ? e.message : 'error' }));
    }
  }

  async function saveWorkflow() {
    if (!sessionId) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ workflowId: string; version: string }>(
        `/browser-recorder/sessions/${sessionId}/save-workflow`,
        {
          workflowId: saveDraft.workflowId || undefined,
          name: saveDraft.name,
          environments: [saveDraft.environment],
        },
      );
      setDialog(null);
      setSession((s) => (s ? { ...s, savedWorkflowId: r.workflowId } : s));
      setLogs((l) => [...l, `[info] Saved workflow ${r.workflowId} v${r.version}`]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function runSavedWorkflow() {
    if (!session?.savedWorkflowId) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ executionId: string }>('/executions', {
        workflowId: session.savedWorkflowId,
        inputs: {},
        environment: 'dev',
      });
      setLogs((l) => [...l, `[info] Started execution ${r.executionId}`]);
      window.open(`/executions/${r.executionId}`, '_blank');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const st = session?.status ?? 'idle';
  const canRecord = st === 'ready' || st === 'paused' || st === 'stopped';
  const recording = st === 'recording';
  const browserOpen = !!session && st !== 'error' && st !== 'idle';

  return (
    <Page
      title="Browser Recorder"
      subtitle="Open a site in a controlled Chromium window, interact manually, and capture reusable workflow steps"
      actions={
        session && (
          <div className="flex gap-2">
            <button className="btn-ghost text-xs" onClick={refresh}>
              Refresh
            </button>
            <button className="btn-danger text-xs" onClick={closeBrowser} disabled={busy}>
              Close browser
            </button>
          </div>
        )
      }
    >
      {error && (
        <div className="mb-4 text-sm text-red-500 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{error}</div>
      )}

      <div className="grid xl:grid-cols-[300px_1fr_420px] gap-5" style={{ minHeight: '60vh' }}>
        {/* ---------------- LEFT: controls ---------------- */}
        <div className="space-y-4">
          <div className="card p-4">
            <h2 className="text-sm font-semibold mb-3">Application URL</h2>
            <input
              className="input font-mono text-xs"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com"
              disabled={browserOpen}
            />
            <div className="flex gap-2 mt-3">
              <button className="btn-primary flex-1 justify-center text-sm" onClick={openBrowser} disabled={busy || browserOpen}>
                {busy && !browserOpen ? 'Opening…' : 'Open browser'}
              </button>
              {browserOpen && (
                <button
                  className="btn-ghost text-xs"
                  onClick={() => void action(`/browser-recorder/sessions/${sessionId}/navigate`, { url: url.trim() })}
                  disabled={busy}
                >
                  Go
                </button>
              )}
            </div>

            <div className="mt-3 space-y-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-ink-muted">Status</span>
                <span className={`badge ${STATUS_STYLES[st] ?? ''}`}>{st.replace('_', ' ')}</span>
              </div>
              {session && (
                <>
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-ink-muted shrink-0">Page</span>
                    <span className="font-mono text-[10px] text-right break-all">{session.url || '—'}</span>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-ink-muted shrink-0">Title</span>
                    <span className="text-right truncate" title={session.pageTitle}>
                      {session.pageTitle || '—'}
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="card p-4">
            <h2 className="text-sm font-semibold mb-3">Browser controls</h2>
            <div className="grid grid-cols-2 gap-2">
              <button
                className={recording ? 'btn-danger justify-center' : 'btn-primary justify-center col-span-2'}
                disabled={busy || (!canRecord && !recording)}
                onClick={() => void action(`/browser-recorder/sessions/${sessionId}/${recording ? 'stop' : st === 'paused' ? 'resume' : 'start'}`)}
              >
                {recording ? 'Stop recording' : st === 'paused' ? 'Resume recording' : 'Start recording'}
              </button>
              {recording && (
                <button className="btn-ghost justify-center" disabled={busy} onClick={() => void action(`/browser-recorder/sessions/${sessionId}/pause`)}>
                  Pause
                </button>
              )}
              {recording && (
                <button className="btn-ghost justify-center" disabled={busy} onClick={() => void action(`/browser-recorder/sessions/${sessionId}/clear`)}>
                  Clear
                </button>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2 mt-3">
              <button
                className="btn-ghost justify-center text-xs"
                disabled={!browserOpen}
                onClick={() => void action(`/browser-recorder/sessions/${sessionId}/history`, { direction: 'back' })}
              >
                ← Back
              </button>
              <button
                className="btn-ghost justify-center text-xs"
                disabled={!browserOpen}
                onClick={() => void action(`/browser-recorder/sessions/${sessionId}/history`, { direction: 'forward' })}
              >
                Forward →
              </button>
              <button
                className="btn-ghost justify-center text-xs"
                disabled={!browserOpen}
                onClick={() => void refresh()}
              >
                ⟳
              </button>
            </div>

            <p className="text-[11px] text-ink-faint mt-3 leading-relaxed">
              The real Chromium window opens on the machine running the UAP server — interact with it directly. This panel
              shows a live preview of that window. Passwords are never recorded.
            </p>
          </div>

          <div className="card p-4">
            <h2 className="text-sm font-semibold mb-3">Session</h2>
            <div className="text-xs space-y-1.5 text-ink-muted">
              <div className="flex justify-between"><span>Steps</span><span className="text-ink font-semibold">{session?.steps.length ?? 0}</span></div>
              <div className="flex justify-between"><span>Recording since</span><span>{session?.recordingStartedAt ? new Date(session.recordingStartedAt).toLocaleTimeString() : '—'}</span></div>
              <div className="flex justify-between"><span>Saved workflow</span>
                {session?.savedWorkflowId ? (
                  <Link to={`/workflows/${session.savedWorkflowId}`} className="text-accent hover:underline">{session.savedWorkflowId}</Link>
                ) : ('—')}
              </div>
            </div>
            <div className="flex flex-col gap-2 mt-3">
              <button className="btn-primary justify-center text-sm" disabled={!session || (session.steps.length === 0)} onClick={() => setDialog({ kind: 'save' })}>
                Save as workflow
              </button>
              {session?.savedWorkflowId && (
                <button className="btn-ghost justify-center text-sm" disabled={busy} onClick={() => void runSavedWorkflow()}>
                  ▶ Run workflow
                </button>
              )}
            </div>
          </div>
        </div>

        {/* ---------------- CENTER: live view + logs ---------------- */}
        <div className="space-y-4">
          <div className="card overflow-hidden flex flex-col" style={{ minHeight: 380 }}>
            <div className="px-4 py-2.5 border-b border-line flex items-center justify-between">
              <h2 className="text-sm font-semibold">Live browser view</h2>
              <span className="text-[11px] text-ink-faint">{browserOpen ? 'controlled Chromium session' : 'no session'}</span>
            </div>
            <div className="flex-1 bg-black/40 flex items-center justify-center relative">
              {screenshot ? (
                <img src={screenshot} alt="Browser preview" className="max-h-[52vh] w-auto object-contain" />
              ) : (
                <div className="text-sm text-ink-faint text-center px-6">
                  {browserOpen
                    ? st === 'browser_opening'
                      ? 'Launching browser…'
                      : 'Waiting for preview…'
                    : 'Enter a URL and click “Open browser” to start.'}
                </div>
              )}
              {recording && (
                <div className="absolute top-3 left-3 flex items-center gap-2 bg-red-600 text-white text-[11px] font-bold px-2.5 py-1 rounded-full animate-pulse">
                  ● REC
                </div>
              )}
            </div>
          </div>

          <div className="card p-4">
            <h2 className="text-sm font-semibold mb-2">Session log</h2>
            <div className="bg-surface-overlay rounded-lg p-3 h-40 overflow-y-auto font-mono text-[11px] leading-relaxed space-y-0.5">
              {logs.length === 0 ? (
                <div className="text-ink-faint">No events yet.</div>
              ) : (
                logs.map((l, i) => (
                  <div key={i} className={l.startsWith('[error]') ? 'text-red-500' : l.startsWith('[warn]') ? 'text-amber-500' : 'text-ink-muted'}>
                    {l}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* ---------------- RIGHT: recorded steps ---------------- */}
        <div className="card flex flex-col" style={{ maxHeight: '78vh' }}>
          <div className="px-4 py-3 border-b border-line flex items-center justify-between">
            <h2 className="text-sm font-semibold">Recorded steps</h2>
            <span className="badge bg-surface-overlay text-ink-muted">{session?.steps.length ?? 0}</span>
          </div>
          <div className="flex-1 overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-surface-raised">
                <tr className="border-b border-line text-left text-[10px] uppercase tracking-wide text-ink-faint">
                  <th className="px-3 py-2 font-semibold">#</th>
                  <th className="px-2 py-2 font-semibold">Action</th>
                  <th className="px-2 py-2 font-semibold">Element / Locator</th>
                  <th className="px-2 py-2 font-semibold">Status</th>
                  <th className="px-2 py-2 font-semibold text-right">Ops</th>
                </tr>
              </thead>
              <tbody>
                {session?.steps.map((s, i) => (
                  <tr key={s.id} className={`border-b border-line hover:bg-surface-overlay/50 ${s.enabled === false ? 'opacity-40' : ''}`}>
                    <td className="px-3 py-2 font-mono text-ink-faint">{i + 1}</td>
                    <td className="px-2 py-2">
                      <span className={`badge ${ACTION_COLORS[s.action] ?? 'bg-surface-overlay text-ink-muted'}`}>{s.action}</span>
                    </td>
                    <td className="px-2 py-2 max-w-[180px]">
                      <div className="font-medium truncate" title={s.element}>{s.element || '—'}</div>
                      <div className="font-mono text-[10px] text-ink-faint truncate" title={locatorText(s.locator)}>
                        {s.sensitive ? '••• (value masked)' : locatorText(s.locator)}
                      </div>
                      {s.locatorStatus === 'ambiguous' && (
                        <div className="text-[10px] text-amber-500">⚠ ambiguous locator</div>
                      )}
                      {s.locatorConfidence === 'low' && s.locatorStatus !== 'ambiguous' && (
                        <div className="text-[10px] text-amber-500/80">⚠ low confidence</div>
                      )}
                      {testResult[s.id] && <div className="text-[10px] text-accent">{testResult[s.id]}</div>}
                    </td>
                    <td className="px-2 py-2">
                      <span className="text-[10px] text-ink-faint">{s.locatorStatus}</span>
                      {s.validation && s.validation.length > 0 && (
                        <div className="text-[10px] text-emerald-500">{s.validation.length} assert</div>
                      )}
                    </td>
                    <td className="px-2 py-2">
                      <div className="flex flex-wrap gap-1 justify-end">
                        <button className="btn-ghost !px-1.5 !py-0.5 text-[10px]" title="Edit" onClick={() => openEdit(i)}>✎</button>
                        <button className="btn-ghost !px-1.5 !py-0.5 text-[10px]" title="Test locator" onClick={() => void testLocator(i)}>⌕</button>
                        <button className="btn-ghost !px-1.5 !py-0.5 text-[10px]" title="Add assertion" onClick={() => openAssert(i)}>✓</button>
                        <button className="btn-ghost !px-1.5 !py-0.5 text-[10px]" title="Duplicate" onClick={() => duplicateStep(i)}>⧉</button>
                        <button className="btn-ghost !px-1.5 !py-0.5 text-[10px]" title="Move up" onClick={() => moveStep(i, -1)} disabled={i === 0}>↑</button>
                        <button className="btn-ghost !px-1.5 !py-0.5 text-[10px]" title="Move down" onClick={() => moveStep(i, 1)} disabled={i === session.steps.length - 1}>↓</button>
                        <button className="btn-ghost !px-1.5 !py-0.5 text-[10px]" title={s.enabled === false ? 'Enable' : 'Disable'} onClick={() => toggleStep(i)}>{s.enabled === false ? '○' : '●'}</button>
                        <button className="btn-ghost !px-1.5 !py-0.5 text-[10px] text-red-500" title="Delete" onClick={() => deleteStep(i)}>✕</button>
                      </div>
                    </td>
                  </tr>
                ))}
                {!session?.steps.length && (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-ink-faint">
                      {browserOpen && st === 'recording'
                        ? 'Recording… interact with the browser window and steps appear here.'
                        : 'No steps yet. Open a browser and start recording.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* ---------------- DIALOGS ---------------- */}
      {dialog?.kind === 'edit' && editDraft && (
        <Modal title={`Edit step ${dialog.index + 1}`} onClose={() => { setDialog(null); setEditDraft(null); }}>
          <div className="space-y-3">
            <div>
              <label className="label">Action</label>
              <select className="input" value={editDraft.action} onChange={(e) => setEditDraft({ ...editDraft, action: e.target.value as RecordedStep['action'] })}>
                {['navigate', 'click', 'fill', 'select', 'check', 'press', 'submit', 'upload', 'scroll', 'back', 'forward'].map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Element label</label>
              <input className="input" value={editDraft.element} onChange={(e) => setEditDraft({ ...editDraft, element: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label">Locator strategy</label>
                <select
                  className="input"
                  value={editDraft.locator.strategy}
                  onChange={(e) => setEditDraft({ ...editDraft, locator: { ...editDraft.locator, strategy: e.target.value as LocatorSpec['strategy'] } })}
                >
                  {['role', 'label', 'placeholder', 'text', 'testid', 'css', 'xpath'].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </div>
              {(editDraft.locator.strategy === 'role' || editDraft.locator.strategy === 'label') && (
                <div>
                  <label className="label">Name</label>
                  <input className="input" value={editDraft.locator.name ?? ''} onChange={(e) => setEditDraft({ ...editDraft, locator: { ...editDraft.locator, name: e.target.value } })} />
                </div>
              )}
              {editDraft.locator.strategy === 'role' && (
                <div>
                  <label className="label">Role</label>
                  <input className="input" value={editDraft.locator.role ?? ''} onChange={(e) => setEditDraft({ ...editDraft, locator: { ...editDraft.locator, role: e.target.value } })} placeholder="button, link, textbox…" />
                </div>
              )}
              {!['role', 'label'].includes(editDraft.locator.strategy) && (
                <div className={editDraft.locator.strategy === 'css' || editDraft.locator.strategy === 'xpath' ? 'col-span-2' : ''}>
                  <label className="label">Value</label>
                  <input className="input font-mono text-xs" value={editDraft.locator.value ?? ''} onChange={(e) => setEditDraft({ ...editDraft, locator: { ...editDraft.locator, value: e.target.value } })} />
                </div>
              )}
            </div>
            {(editDraft.action === 'fill' || editDraft.action === 'select' || editDraft.action === 'upload') && (
              <div>
                <label className="label">
                  Value {editDraft.sensitive && <span className="text-amber-500 normal-case font-normal">(sensitive — not recorded, type to set for replay)</span>}
                </label>
                <input
                  className="input"
                  type={editDraft.sensitive ? 'password' : 'text'}
                  value={editDraft.value ?? ''}
                  onChange={(e) => setEditDraft({ ...editDraft, value: e.target.value, sensitive: editDraft.sensitive && e.target.value === '' ? true : editDraft.sensitive })}
                />
              </div>
            )}
            {editDraft.action === 'press' && (
              <div>
                <label className="label">Key</label>
                <input className="input" value={editDraft.key ?? ''} onChange={(e) => setEditDraft({ ...editDraft, key: e.target.value })} placeholder="Enter, Tab…" />
              </div>
            )}
            <div>
              <label className="label">Description</label>
              <input className="input" value={editDraft.description ?? ''} onChange={(e) => setEditDraft({ ...editDraft, description: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label">Idempotency</label>
                <select
                  className="input"
                  value={editDraft.idempotency}
                  onChange={(e) => setEditDraft({ ...editDraft, idempotency: e.target.value as RecordedStep['idempotency'] })}
                >
                  <option value="idempotent">idempotent (safe to retry)</option>
                  <option value="non-idempotent">non-idempotent (no retry)</option>
                </select>
              </div>
              <div className="flex items-end pb-1">
                <button className="btn-ghost text-xs" onClick={() => void testDraftLocator()}>
                  Test locator
                </button>
              </div>
            </div>
            {testResult[editDraft.id] && <div className="text-xs text-accent">{testResult[editDraft.id]}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <button className="btn-ghost" onClick={() => { setDialog(null); setEditDraft(null); }}>Cancel</button>
              <button className="btn-primary" onClick={commitEdit}>Save step</button>
            </div>
          </div>
        </Modal>
      )}

      {dialog?.kind === 'assert' && (
        <Modal title={`Add assertion — ${dialog.step.element || dialog.step.action}`} onClose={() => setDialog(null)}>
          <div className="space-y-3">
            <div>
              <label className="label">Rule id</label>
              <input className="input font-mono text-xs" value={assertDraft.id} onChange={(e) => setAssertDraft({ ...assertDraft, id: e.target.value })} />
            </div>
            <div>
              <label className="label">Expression (evaluated after the step)</label>
              <input
                className="input font-mono text-xs"
                value={assertDraft.expression}
                onChange={(e) => setAssertDraft({ ...assertDraft, expression: e.target.value })}
                placeholder="exists(steps.step_1.output)"
              />
            </div>
            <div>
              <label className="label">Failure message</label>
              <input className="input" value={assertDraft.message} onChange={(e) => setAssertDraft({ ...assertDraft, message: e.target.value })} />
            </div>
            <p className="text-[11px] text-ink-faint">
              Expressions use the UAP expression language over the run context (<code className="font-mono">steps.*</code>,{' '}
              <code className="font-mono">inputs.*</code>, <code className="font-mono">vars.*</code>).
            </p>
            <div className="flex justify-end gap-2">
              <button className="btn-ghost" onClick={() => setDialog(null)}>Cancel</button>
              <button className="btn-primary" onClick={commitAssert}>Add assertion</button>
            </div>
          </div>
        </Modal>
      )}

      {dialog?.kind === 'save' && (
        <Modal title="Save recording as workflow" onClose={() => setDialog(null)}>
          <div className="space-y-3">
            <div>
              <label className="label">Workflow id *</label>
              <input
                className="input font-mono text-xs"
                value={saveDraft.workflowId}
                onChange={(e) => setSaveDraft({ ...saveDraft, workflowId: e.target.value })}
                placeholder="my_recorded_flow"
              />
            </div>
            <div>
              <label className="label">Display name *</label>
              <input className="input" value={saveDraft.name} onChange={(e) => setSaveDraft({ ...saveDraft, name: e.target.value })} placeholder="My recorded workflow" />
            </div>
            <div>
              <label className="label">Environment</label>
              <select className="input" value={saveDraft.environment} onChange={(e) => setSaveDraft({ ...saveDraft, environment: e.target.value })}>
                {['dev', 'qa', 'stage', 'uat', 'prod'].map((env) => (
                  <option key={env}>{env}</option>
                ))}
              </select>
            </div>
            <p className="text-[11px] text-ink-faint">
              {session?.steps.filter((s) => enabled(s)).length} enabled step(s) will be serialized into a schema-valid UAP
              workflow and versioned automatically.
            </p>
            <div className="flex justify-end gap-2">
              <button className="btn-ghost" onClick={() => setDialog(null)}>Cancel</button>
              <button className="btn-primary" disabled={busy || !saveDraft.name || !saveDraft.workflowId} onClick={() => void saveWorkflow()}>
                {busy ? 'Saving…' : 'Save workflow'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </Page>
  );
}

function enabled(s: RecordedStep): boolean {
  return s.enabled !== false;
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="bg-surface-raised border border-line rounded-xl shadow-2xl w-full max-w-lg max-h-[85vh] overflow-y-auto p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold">{title}</h3>
          <button className="btn-ghost !px-2 !py-1 text-xs" onClick={onClose}>✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}
