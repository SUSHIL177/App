/** Frontend mirrors of the recorder API types (kept in sync with apps/server/src/recorder/types.ts). */

export type LocatorStrategy = 'role' | 'label' | 'placeholder' | 'text' | 'testid' | 'css' | 'xpath';

export interface LocatorSpec {
  strategy: LocatorStrategy;
  role?: string;
  name?: string;
  value?: string;
  exact?: boolean;
  frame?: string;
}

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

export interface RecordedStep {
  id: string;
  action: RecorderAction;
  element: string;
  locator: LocatorSpec;
  locatorStatus: 'unique' | 'ambiguous' | 'unverified';
  locatorConfidence: 'high' | 'medium' | 'low';
  locatorCandidates?: { strategy: string; expression: string; matches: number }[];
  value?: string;
  sensitive?: boolean;
  key?: string;
  url?: string;
  enabled: boolean;
  description?: string;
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
  status: 'idle' | 'browser_opening' | 'ready' | 'recording' | 'paused' | 'stopped' | 'error';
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
