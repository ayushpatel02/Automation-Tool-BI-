/**
 * ui/dom.js — small DOM helpers, the icon set, toasts and dialogs.
 *
 * No templating library: `el()` builds real elements and everything that
 * comes from user data goes in as `textContent`, never as HTML, so a merchant
 * name containing `<` can never become markup.
 */

/* ------------------------------------------------------------- elements */

/**
 * Build an element.
 *   el('div', { class: 'card' }, [ el('h2', {}, 'Title') ])
 * Attributes: `class`, `text`, `html` (trusted markup only, e.g. icons),
 * `dataset`, `on` (event map), anything else becomes an attribute.
 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);

  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = String(value);
    else if (key === 'html') node.innerHTML = value;           // icons only
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'style') node.setAttribute('style', value);
    else if (key === 'on') for (const [ev, fn] of Object.entries(value)) node.addEventListener(ev, fn);
    else if (key in node && key !== 'list' && typeof value !== 'object') node[key] = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }

  for (const child of [].concat(children)) {
    if (child == null || child === false) continue;
    node.append(typeof child === 'string' || typeof child === 'number' ? String(child) : child);
  }
  return node;
}

export function frag(children = []) {
  const f = document.createDocumentFragment();
  for (const c of [].concat(children)) if (c != null && c !== false) f.append(c);
  return f;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/* ----------------------------------------------------------------- icons */

const ICON = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V20h13V9.5"/><path d="M9.5 20v-5.5h5V20"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1.2"/><circle cx="3.5" cy="12" r="1.2"/><circle cx="3.5" cy="18" r="1.2"/>',
  wallet: '<rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 10h18"/><circle cx="16.5" cy="14.5" r="1.3"/>',
  chart: '<path d="M4 20V10"/><path d="M10 20V4"/><path d="M16 20v-7"/><path d="M22 20H2"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.2 5.2 7.3 7.3M16.7 16.7l2.1 2.1M18.8 5.2 16.7 7.3M7.3 16.7 5.2 18.8"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  chevron: '<path d="M9 5l7 7-7 7"/>',
  chevronDown: '<path d="M5 9l7 7 7-7"/>',
  check: '<path d="M4 12.5l5 5L20 6.5"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  filter: '<path d="M3 6h18M6 12h12M10 18h4"/>',
  trash: '<path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6 7l1 13h10l1-13"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14.5 5.5 18.5 9.5"/>',
  transfer: '<path d="M4 8h12l-3-3M20 16H8l3 3"/>',
  download: '<path d="M12 4v11"/><path d="M7.5 11 12 15.5 16.5 11"/><path d="M4 19.5h16"/>',
  upload: '<path d="M12 16V5"/><path d="M7.5 9.5 12 5l4.5 4.5"/><path d="M4 19.5h16"/>',
  lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.2"/><path d="M3.5 10h17M8 3.5V7M16 3.5V7"/>',
  tag: '<path d="M12.5 3.5H20v7.5l-9 9L3.5 12.5z"/><circle cx="16.5" cy="7.5" r="1.3"/>',
  repeat: '<path d="M4 10V8.5A3.5 3.5 0 0 1 7.5 5H18l-3-3"/><path d="M20 14v1.5A3.5 3.5 0 0 1 16.5 19H6l3 3"/>',
  warning: '<path d="M12 4 2.5 20.5h19z"/><path d="M12 10v4.5"/><circle cx="12" cy="17.6" r=".9" fill="currentColor" stroke="none"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5"/><circle cx="12" cy="7.9" r=".95" fill="currentColor" stroke="none"/>',
  card: '<rect x="2.5" y="5.5" width="19" height="13" rx="2.5"/><path d="M2.5 10h19"/>',
  piggy: '<path d="M4 13a7 7 0 0 1 7-7h3a7 7 0 0 1 7 7v1.5a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z"/><path d="M7 18.5V21M17 18.5V21"/><circle cx="16.5" cy="11.5" r=".9" fill="currentColor" stroke="none"/>',
  sparkle: '<path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z"/>',
  folder: '<path d="M3.5 7.5h6l2 2.5h9v9.5h-17z"/><path d="M3.5 7.5V5.5h5l1.5 2"/>',
};

/** Inline SVG icon. Stroke-based, inherits currentColor. */
export function icon(name, { size = 24 } = {}) {
  const path = ICON[name] || ICON.info;
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor"
    stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${path}</svg>`;
}

export function iconEl(name, opts) {
  const span = document.createElement('span');
  span.innerHTML = icon(name, opts);
  span.setAttribute('aria-hidden', 'true');
  span.style.display = 'inline-flex';
  return span;
}

/** Soft-tinted swatch used for category/method icons. */
export function tintStyle(colour) {
  return `background:color-mix(in srgb, ${colour} 16%, var(--surface));border-color:color-mix(in srgb, ${colour} 32%, var(--border));color:${colour}`;
}

/* --------------------------------------------------- live region & toasts */

let liveRegion = null;

/** Announce an outcome to assistive tech. */
export function announce(message, { assertive = false } = {}) {
  if (!liveRegion) {
    liveRegion = el('div', { class: 'visually-hidden', id: 'live-region', 'aria-live': 'polite', 'aria-atomic': 'true' });
    document.body.append(liveRegion);
  }
  liveRegion.setAttribute('aria-live', assertive ? 'assertive' : 'polite');
  // Clearing first guarantees repeat messages are re-announced.
  liveRegion.textContent = '';
  window.setTimeout(() => { liveRegion.textContent = message; }, 40);
}

let toastHost = null;

/**
 * Show a toast and announce it. `action` adds an inline button (used for Undo).
 * @returns {{dismiss:()=>void}}
 */
export function toast(message, { type = 'info', timeout = 3600, action = null } = {}) {
  if (!toastHost) {
    toastHost = el('div', { class: 'toasts', id: 'toasts' });
    document.body.append(toastHost);
  }

  const node = el('div', { class: `toast toast--${type}`, role: 'status' }, [
    el('span', { class: 'grow', text: message }),
  ]);

  let timer;
  const dismiss = () => {
    window.clearTimeout(timer);
    node.remove();
  };

  if (action) {
    node.append(el('button', {
      type: 'button',
      text: action.label,
      on: { click: () => { dismiss(); action.onClick(); } },
    }));
  }

  toastHost.append(node);
  timer = window.setTimeout(dismiss, timeout);
  announce(message, { assertive: type === 'error' });
  return { dismiss };
}

/* --------------------------------------------------------------- dialogs */

let openScrims = [];

/**
 * Open a modal/sheet. Traps focus, closes on Escape and on backdrop click.
 * @returns {{close:(result?:any)=>void, done:Promise<any>}}
 */
export function openSheet({ title, body, footer, small = false, onClose, closeLabel = 'Close' }) {
  const previousFocus = document.activeElement;
  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });

  const sheet = el('div', {
    class: small ? 'sheet sheet--sm' : 'sheet',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': title,
  });

  const head = el('div', { class: 'sheet__head' }, [
    el('h2', { text: title }),
    el('button', {
      class: 'icon-btn', type: 'button', html: icon('close', { size: 22 }),
      'aria-label': closeLabel,
      on: { click: () => close(null) },
    }),
  ]);

  const bodyWrap = el('div', { class: 'sheet__body' }, [body]);
  sheet.append(head, bodyWrap);
  if (footer) sheet.append(el('div', { class: 'sheet__foot' }, footer));

  const scrim = el('div', { class: 'scrim' }, [sheet]);
  scrim.addEventListener('mousedown', (e) => { if (e.target === scrim) close(null); });

  function onKeydown(e) {
    if (e.key === 'Escape') { e.stopPropagation(); close(null); return; }
    if (e.key !== 'Tab') return;
    const focusables = $$(
      'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      sheet,
    ).filter((n) => n.offsetParent !== null || n === document.activeElement);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  function close(result) {
    if (!openScrims.includes(scrim)) return;
    openScrims = openScrims.filter((s) => s !== scrim);
    document.removeEventListener('keydown', onKeydown, true);
    scrim.remove();
    if (openScrims.length === 0) document.body.style.overflow = '';
    if (previousFocus && previousFocus.focus) previousFocus.focus();
    if (onClose) onClose(result);
    resolveDone(result);
  }

  document.addEventListener('keydown', onKeydown, true);
  document.body.append(scrim);
  document.body.style.overflow = 'hidden';
  openScrims.push(scrim);

  // Focus the first sensible control, or the heading.
  window.requestAnimationFrame(() => {
    const target = $('[data-autofocus]', sheet) || $('input, select, textarea, button.btn--primary', bodyWrap);
    (target || head.querySelector('button')).focus();
  });

  return { close, done, sheet, body: bodyWrap };
}

/**
 * Confirmation dialog. Nothing destructive happens without one of these.
 * @param {object} opts
 * @param {string} [opts.typeToConfirm] require the user to type this exact word
 * @returns {Promise<boolean>}
 */
export function confirmDialog({
  title,
  message,
  detail = null,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = true,
  typeToConfirm = null,
}) {
  return new Promise((resolve) => {
    const bodyChildren = [el('p', { class: 'mb-0', text: message })];
    if (detail) bodyChildren.push(el('p', { class: 'hint', style: 'margin-top:12px', text: detail }));

    let input = null;
    if (typeToConfirm) {
      input = el('input', {
        type: 'text', id: 'confirm-word', autocapitalize: 'none', autocomplete: 'off',
        spellcheck: 'false', 'data-autofocus': '',
      });
      bodyChildren.push(el('div', { class: 'field', style: 'margin-top:16px;margin-bottom:0' }, [
        el('label', { for: 'confirm-word' }, [`Type `, el('strong', { text: typeToConfirm }), ' to continue']),
        input,
      ]));
    }

    const confirmBtn = el('button', {
      class: danger ? 'btn btn--danger' : 'btn btn--primary',
      type: 'button',
      text: confirmLabel,
      disabled: Boolean(typeToConfirm),
      on: { click: () => { handle.close(true); } },
    });

    if (input) {
      input.addEventListener('input', () => {
        confirmBtn.disabled = input.value.trim().toLowerCase() !== typeToConfirm.toLowerCase();
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !confirmBtn.disabled) { e.preventDefault(); handle.close(true); }
      });
    }

    const handle = openSheet({
      title,
      small: true,
      body: el('div', {}, bodyChildren),
      footer: [
        el('button', { class: 'btn', type: 'button', text: cancelLabel, on: { click: () => handle.close(false) } }),
        confirmBtn,
      ],
      onClose: (result) => resolve(result === true),
    });
  });
}

/* ---------------------------------------------------------------- misc */

/** Debounce for search inputs and autocomplete. */
export function debounce(fn, ms = 180) {
  let timer;
  return (...args) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), ms);
  };
}

/**
 * A labelled form field.
 *
 * Any `aria-label` already on the control is removed: this helper gives it a
 * real <label>, and an aria-label would override that, leaving screen-reader
 * users with a different name from the one everyone else can see.
 */
export function field(labelText, control, { hint, error, id } = {}) {
  const controlId = id || control.id || `f-${Math.random().toString(36).slice(2, 8)}`;
  control.id = controlId;
  control.removeAttribute('aria-label');
  const children = [el('label', { for: controlId, text: labelText }), control];
  if (hint) children.push(el('span', { class: 'hint', style: 'display:block;margin-top:5px', text: hint }));
  if (error) children.push(el('span', { class: 'field__error', text: error, role: 'alert' }));
  return el('div', { class: 'field' }, children);
}

/** Empty-state block. Every list screen gets one of these, never a blank panel. */
export function emptyState({ iconName = 'sparkle', title, message, action = null }) {
  return el('div', { class: 'empty' }, [
    el('div', { class: 'empty__mark', html: icon(iconName, { size: 26 }) }),
    el('h3', { text: title }),
    message && el('p', { text: message }),
    action,
  ]);
}

/** A download, done entirely in the browser with a Blob — no server. */
export function downloadBlob(filename, contents, mime) {
  const blob = new Blob([contents], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename, style: 'display:none' });
  document.body.append(a);
  a.click();
  window.setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 2000);
}

/** Read a user-picked file as text. */
export function pickFile({ accept = '.json,application/json' } = {}) {
  return new Promise((resolve) => {
    const input = el('input', { type: 'file', accept, style: 'display:none' });
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      input.remove();
      if (!file) return resolve(null);
      resolve({ name: file.name, text: await file.text() });
    });
    document.body.append(input);
    input.click();
  });
}
