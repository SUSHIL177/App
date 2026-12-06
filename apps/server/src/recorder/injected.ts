/**
 * Page instrumentation injected into every frame of the recorder's browser
 * context (via context.addInitScript + context.exposeBinding).
 *
 * Captures *meaningful* interactions only, coalesces typing into one fill
 * per field, and computes a CSS path while the element is still live.
 * Runs entirely inside the page — nothing is sent anywhere except the
 * exposeBinding callback to the local UAP server. No external services.
 */

export const INJECTED_SOURCE = String.raw`(() => {
  if (window.__uapRecInstalled) return;
  window.__uapRecInstalled = true;

  const send = (evt) => {
    try {
      window.__uapRecCapture(evt);
    } catch (e) { /* binding not ready */ }
  };

  const cssPath = (el) => {
    if (!el || el.nodeType !== 1) return '';
    const parts = [];
    let node = el;
    let depth = 0;
    while (node && node.nodeType === 1 && depth < 6) {
      let part = node.tagName.toLowerCase();
      if (node.id && !/[:\s]/.test(node.id)) {
        parts.unshift(part + '#' + CSS.escape(node.id));
        break;
      }
      const cls = (typeof node.className === 'string' ? node.className : '')
        .split(/\s+/)
        .filter((c) => c && !/[:\s]/.test(c))
        .slice(0, 2);
      if (cls.length) part += '.' + cls.map((c) => CSS.escape(c)).join('.');
      const parent = node.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter((c) => c.tagName === node.tagName);
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
      }
      parts.unshift(part);
      node = parent;
      depth++;
    }
    return parts.join(' > ');
  };

  const frameSelector = () => {
    try {
      if (window === window.top) return undefined;
      const fe = window.frameElement;
      if (!fe) return undefined; // cross-origin: cannot reference the iframe element
      if (fe.id) return 'iframe#' + CSS.escape(fe.id);
      const src = fe.getAttribute('src');
      if (src) return 'iframe[src="' + src.replace(/"/g, '\\"') + '"]';
      return 'iframe';
    } catch (e) {
      return undefined;
    }
  };

  const accessibleName = (el) => {
    const aria = el.getAttribute && el.getAttribute('aria-label');
    if (aria) return aria.trim();
    const labelledBy = el.getAttribute && el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const texts = labelledBy
        .split(/\s+/)
        .map((id) => { const t = document.getElementById(id); return t ? t.textContent : ''; })
        .join(' ')
        .trim();
      if (texts) return texts;
    }
    if (el.labels && el.labels.length) {
      const t = el.labels[0].textContent;
      if (t) return t.trim();
    }
    const text = (el.innerText || el.textContent || '').trim();
    if (text) return text.slice(0, 80);
    const title = el.getAttribute && el.getAttribute('title');
    if (title) return title.trim();
    return '';
  };

  const describe = (el) => {
    const tag = (el.tagName || '').toLowerCase();
    const name = accessibleName(el);
    const placeholder = el.getAttribute ? el.getAttribute('placeholder') : null;
    let label = name;
    if (!label && placeholder) label = placeholder;
    if (!label && tag === 'input') label = (el.getAttribute('type') || 'input') + ' input';
    if (!label) label = tag;
    return { label: label.slice(0, 80), tag };
  };

  const collectAttrs = (el) => {
    const out = {};
    const keys = ['id', 'name', 'placeholder', 'type', 'aria-label', 'role', 'title', 'href',
      'data-testid', 'data-test', 'data-qa', 'data-cy', 'for', 'autocomplete'];
    for (const k of keys) {
      const v = k === 'href' ? el.getAttribute && el.getAttribute('href') : el.getAttribute && el.getAttribute(k);
      if (v) out[k] = String(v).slice(0, 200);
    }
    // native role
    const native = { A: 'link', BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox' };
    if (el.tagName === 'INPUT') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      out.role = t === 'checkbox' ? 'checkbox'
        : t === 'radio' ? 'radio'
        : t === 'submit' || t === 'button' || t === 'image' ? 'button'
        : t === 'range' ? 'slider'
        : t === 'search' ? 'searchbox'
        : 'textbox';
    } else if (native[el.tagName]) {
      out.role = native[el.tagName];
    }
    return out;
  };

  const interactiveAncestor = (el) => {
    let node = el;
    while (node && node.nodeType === 1) {
      const tag = node.tagName;
      if (tag === 'A' && node.hasAttribute('href')) return node;
      if (tag === 'BUTTON') return node;
      if (tag === 'SUMMARY') return node;
      const role = node.getAttribute && node.getAttribute('role');
      if (role && ['button', 'link', 'menuitem', 'tab', 'option', 'checkbox', 'radio', 'switch'].includes(role)) return node;
      if (node.getAttribute && node.getAttribute('onclick')) return node;
      node = node.parentElement;
    }
    return el;
  };

  // ---- click ---------------------------------------------------------------
  document.addEventListener('click', (e) => {
    const path = e.composedPath();
    let el = null;
    for (const n of path) {
      if (n && n.nodeType === 1) { el = n; break; }
    }
    if (!el) el = e.target;
    if (!el || !el.tagName) return;

    const tag = el.tagName;
    const type = (el.getAttribute('type') || '').toLowerCase();

    // Text inputs / selects / textareas / checkbox / radio are captured via
    // input/change instead — prevents duplicate steps for one interaction.
    if (tag === 'INPUT' && !['submit', 'button', 'image', 'reset'].includes(type)) return;
    if (tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (tag === 'LABEL') return; // label click forwards to its control
    if (el.isContentEditable) return;

    const target = interactiveAncestor(el);
    const d = describe(target);
    const isField = tag === 'INPUT' || tag === 'TEXTAREA';

    send({
      kind: 'click',
      at: Date.now(),
      label: d.label,
      tag: d.tag,
      inputType: type || undefined,
      attrs: collectAttrs(target),
      text: (target.innerText || '').trim().slice(0, 120),
      cssPath: cssPath(target),
      frame: frameSelector(),
      targetKey: 'c:' + (frameSelector() || '') + cssPath(target),
    });
  }, { capture: true });

  // ---- fill (text inputs, coalesced) --------------------------------------
  const pendingFills = new Map(); // targetKey -> timer+latest
  const FLUSH_MS = 700;

  const queueFill = (el) => {
    const key = 'f:' + (frameSelector() || '') + cssPath(el);
    const sensitive = (el.getAttribute('type') || '').toLowerCase() === 'password';
    const snapshot = {
      kind: 'fill',
      at: Date.now(),
      label: describe(el).label,
      tag: el.tagName.toLowerCase(),
      inputType: el.getAttribute('type') || undefined,
      attrs: collectAttrs(el),
      // Never persist password values — record empty + sensitive flag.
      value: sensitive ? '' : String(el.value || ''),
      sensitive,
      cssPath: cssPath(el),
      frame: frameSelector(),
      targetKey: key,
    };
    const existing = pendingFills.get(key);
    if (existing) clearTimeout(existing.timer);
    pendingFills.set(key, {
      timer: setTimeout(() => {
        pendingFills.delete(key);
        send(snapshot);
      }, FLUSH_MS),
      snapshot,
    });
  };

  const flushFillFor = (el) => {
    const key = 'f:' + (frameSelector() || '') + cssPath(el);
    const existing = pendingFills.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      pendingFills.delete(key);
      send(existing.snapshot);
    }
  };

  document.addEventListener('input', (e) => {
    const el = e.target;
    if (!el || !el.tagName) return;
    const tag = el.tagName;
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (tag === 'TEXTAREA' || (tag === 'INPUT' && ['text','email','search','tel','url','number','password',''].includes(type))) {
      queueFill(el);
    }
  }, { capture: true });

  document.addEventListener('change', (e) => {
    const el = e.target;
    if (!el || !el.tagName) return;
    const tag = el.tagName;
    const type = (el.getAttribute('type') || '').toLowerCase();

    if (tag === 'SELECT') {
      const opt = el.options[el.selectedIndex];
      send({
        kind: 'select',
        at: Date.now(),
        label: describe(el).label,
        tag: 'select',
        attrs: collectAttrs(el),
        value: String(el.value),
        text: opt ? String(opt.textContent || '').trim().slice(0, 80) : '',
        cssPath: cssPath(el),
        frame: frameSelector(),
        targetKey: 's:' + (frameSelector() || '') + cssPath(el),
      });
      return;
    }
    if (tag === 'INPUT' && (type === 'checkbox' || type === 'radio')) {
      send({
        kind: 'check',
        at: Date.now(),
        label: describe(el).label,
        tag: 'input',
        inputType: type,
        attrs: collectAttrs(el),
        value: String(el.checked),
        cssPath: cssPath(el),
        frame: frameSelector(),
        targetKey: 'k:' + (frameSelector() || '') + cssPath(el) + ':' + (el.value || ''),
      });
    }
  }, { capture: true });

  // Flush pending fills when focus leaves the field or page hides
  document.addEventListener('focusout', (e) => {
    const el = e.target;
    if (el && el.tagName) flushFillFor(el);
  }, { capture: true });

  // ---- keyboard (special keys only; typing is handled by fill) ------------
  document.addEventListener('keydown', (e) => {
    const SPECIAL = ['Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!SPECIAL.includes(e.key)) return;
    const el = e.target;
    if (!el || !el.tagName) return;
    send({
      kind: 'press',
      at: Date.now(),
      label: 'Key ' + e.key,
      tag: (el.tagName || '').toLowerCase(),
      attrs: collectAttrs(el),
      key: e.key,
      cssPath: cssPath(el),
      frame: frameSelector(),
      targetKey: 'p:' + e.key,
    });
  }, { capture: true });

  // ---- form submission ----------------------------------------------------
  document.addEventListener('submit', (e) => {
    const form = e.target;
    if (!form || !form.tagName) return;
    const submitter = e.submitter || form.querySelector('[type="submit"], button');
    const target = submitter || form;
    const d = describe(target);
    send({
      kind: 'submit',
      at: Date.now(),
      label: d.label,
      tag: d.tag,
      attrs: collectAttrs(target),
      cssPath: cssPath(target),
      frame: frameSelector(),
      targetKey: 'sub:' + (frameSelector() || '') + cssPath(target),
    });
    // flush any pending fill for fields in this form
    try {
      form.querySelectorAll('input, textarea').forEach((f) => flushFillFor(f));
    } catch (err) { /* ignore */ }
  }, { capture: true });

  // ---- scroll (disabled unless enabled server-side) ------------------------
  let scrollTimer = null;
  window.addEventListener('scroll', () => {
    if (!window.__uapRecCaptureScroll) return;
    if (scrollTimer) return;
    scrollTimer = setTimeout(() => {
      scrollTimer = null;
      send({
        kind: 'scroll',
        at: Date.now(),
        label: 'Page scroll',
        tag: 'window',
        attrs: {},
        cssPath: '',
        frame: frameSelector(),
        targetKey: 'scroll',
      });
    }, 1200);
  }, { capture: true, passive: true });
})();
`;
