/** Shared types for the Browser Recorder module. */

export type RecorderStatus =
  | 'idle'
  | 'browser_opening'
  | 'ready'
  | 'recording'
  | 'paused'
  | 'stopped'
  | 'error';

export type RecorderAction =
  | 'navigate'
  | 'click'
  | 'fill'
  | 'select'
  | 'check'
  | 'press'
  | 'submit'
  | 'upload'
  | 'scroll'
  | 'back'
  | 'forward';

export type LocatorStrategy = 'role' | 'label' | 'placeholder' | 'text' | 'testid' | 'css' | 'xpath';

export interface LocatorSpec {
  strategy: LocatorStrategy;
  /** role name for strategy=role (e.g. button, link, textbox) */
  role?: string;
  /** accessible/visible name or label text */
  name?: string;
  /** raw value: placeholder text, testid value, css/xpath expression */
  value?: string;
  exact?: boolean;
  /** CSS selector of the containing iframe (same-origin only) */
  frame?: string;
}

export type LocatorStatus = 'unique' | 'ambiguous' | 'unverified';

export interface LocatorCandidate {
  strategy: LocatorStrategy;
  expression: string;
  /** number of elements matched at validation time; -1 = not validated */
  matches: number;
}

export interface RecordedStep {
  id: string;
  action: RecorderAction;
  /** Human-readable element label, e.g. "Login", "Email input" */
  element: string;
  locator: LocatorSpec;
  locatorStatus: LocatorStatus;
  locatorConfidence: 'high' | 'medium' | 'low';
  locatorCandidates?: LocatorCandidate[];
  /** fill/select value — always "" when sensitive */
  value?: string;
  sensitive?: boolean;
  /** press key, e.g. Enter, Tab */
  key?: string;
  url?: string;
  enabled: boolean;
  description?: string;
  /** assertions attached to this step (native workflow ValidationRule shape) */
  validation?: { id: string; expression: string; message?: string; severity?: 'error' | 'warning' }[];
  idempotency: 'idempotent' | 'non-idempotent';
  capturedAt: string;
  warnings?: string[];
  /** internal: capture target key used for duplicate merging */
  targetKey?: string;
}

export interface RecorderEvent {
  at: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface RecorderSessionPublic {
  id: string;
  status: RecorderStatus;
  url: string;
  pageTitle: string;
  startedAt: string;
  updatedAt: string;
  recordingStartedAt: string | null;
  createdBy: string;
  createdByUsername: string;
  headless: boolean;
  captureScroll: boolean;
  steps: RecordedStep[];
  events: RecorderEvent[];
  error: string | null;
  savedWorkflowId: string | null;
  stepCounter: number;
}

/** Raw event pushed from the page instrumentation script. */
export interface PageCaptureEvent {
  kind: 'click' | 'fill' | 'select' | 'check' | 'press' | 'submit' | 'scroll' | 'upload';
  at: number;
  /** element description for UI */
  label: string;
  tag: string;
  inputType?: string;
  /** candidate attributes collected live in the page */
  attrs: Record<string, string>;
  text?: string;
  value?: string;
  sensitive?: boolean;
  key?: string;
  /** css path computed while the element was live */
  cssPath: string;
  /** for same-origin iframes: selector of the iframe element */
  frame?: string;
  /** target key used for fill-merge duplicate prevention */
  targetKey: string;
}
