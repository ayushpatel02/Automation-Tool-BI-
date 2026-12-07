/**
 * app.js — the shell: boot, routing, header, bottom nav, the lock screen and
 * the service-worker lifecycle.
 *
 * Routing is hash-based so the whole app is one static file served from any
 * path, with no server rewrite rules. Each route maps to a render function
 * that returns an element; the router swaps it into <main>.
 */

import {
  el, icon, clear, toast, announce, confirmDialog, openSheet, field
} from './ui/dom.js';
import {
  loadStore, store, onChange, refreshCaches, setMonth, applyTheme, storedThemePreference,
  watchSystemTheme
} from './store.js';
import { settings as settingsRepo, recurring, txns } from './repo.js';
import {
  currentMonthKey, formatMonthLong, addMonths, isValidMonthKey, todayISO
} from './dates.js';
import { verifyPin } from './pin.js';
import { APP_NAME } from './constants.js';
import { logoMarkSvg } from './ui/logo.js';

import { renderHome } from './ui/screen-home.js';
import { renderTransactions, resetTransactionFilters } from './ui/screen-transactions.js';
import { renderBudget } from './ui/screen-budget.js';
import { renderInsights } from './ui/screen-insights.js';
import {
  renderSettings, renderMethods, renderCategories, renderRecurring, renderData,
  renderSecurity
} from './ui/screen-settings.js';
import { renderOnboarding } from './ui/onboarding.js';
import { openAddTransaction } from './ui/add-transaction.js';

/* ----------------------------------------------------------------- routes */

const ROUTES = {
  '#/': {
    title: APP_NAME, render: renderHome, nav: 'home', months: true,
  },
  '#/transactions': {
    title: 'Transactions', render: renderTransactions, nav: 'transactions', months: true,
  },
  '#/budget': {
    title: 'Budget', render: renderBudget, nav: 'budget', months: true,
  },
  '#/insights': {
    title: 'Insights', render: renderInsights, nav: 'insights', months: true,
  },
  '#/settings': {
    title: 'Settings', render: renderSettings, nav: 'settings',
  },
  '#/settings/methods': {
    title: 'Payment methods', render: renderMethods, nav: 'settings', back: '#/settings',
  },
  '#/settings/categories': {
    title: 'Categories', render: renderCategories, nav: 'settings', back: '#/settings',
  },
  '#/settings/recurring': {
    title: 'Recurring', render: renderRecurring, nav: 'settings', back: '#/settings',
  },
  '#/settings/data': {
    title: 'Data & backup', render: renderData, nav: 'settings', back: '#/settings',
  },
  '#/settings/security': {
    title: 'App lock', render: renderSecurity, nav: 'settings', back: '#/settings',
  },
};

const NAV_ITEMS = [
  { key: 'home', href: '#/', label: 'Home', icon: 'home' },
  { key: 'transactions', href: '#/transactions', label: 'Activity', icon: 'list' },
  { key: 'budget', href: '#/budget', label: 'Budget', icon: 'piggy' },
  { key: 'insights', href: '#/insights', label: 'Insights', icon: 'chart' },
  { key: 'settings', href: '#/settings', label: 'Settings', icon: 'gear' },
];

/* -------------------------------------------------------------- elements */

let appRoot;
let headerInner;
let mainEl;
let navInner;
let fabEl;
let currentScreen = null;
let rendering = false;
let pendingRender = false;

/**
 * True while the first-run wizard owns <main>. Onboarding writes to the
 * store as it goes (adding methods, saving a budget), and those writes emit
 * change events — without this flag the router would answer them by
 * replacing the wizard with the dashboard mid-flow.
 */
let onboardingActive = false;

function parseHash() {
  const raw = window.location.hash || '#/';
  const [path, qs] = raw.split('?');
  const route = ROUTES[path] ? path : '#/';
  return { path: route, query: new URLSearchParams(qs || ''), unknown: !ROUTES[path] && raw !== '#/' };
}

export function navigate(hash) {
  if (window.location.hash === hash) {
    render();
    return;
  }
  window.location.hash = hash;
}

/* ---------------------------------------------------------------- header */

function renderHeader(route) {
  clear(headerInner);
  const def = ROUTES[route.path];

  if (def.back) {
    headerInner.append(el('button', {
      class: 'icon-btn', type: 'button', html: icon('back', { size: 22 }),
      'aria-label': 'Back to settings',
      on: { click: () => navigate(def.back) },
    }));
  } else {
    headerInner.append(el('span', {
      style: 'color:var(--accent);display:inline-flex;flex:0 0 auto',
      html: logoMarkSvg(26),
      'aria-hidden': 'true',
    }));
  }

  headerInner.append(el('div', { class: 'app-header__title' }, [
    el('h1', { text: def.title }),
    def.months
      ? el('div', { class: 'app-header__sub', text: formatMonthLong(store.month) })
      : null,
  ]));

  if (def.months) {
    const isCurrent = store.month === currentMonthKey();
    headerInner.append(
      el('button', {
        class: 'icon-btn', type: 'button', html: icon('back', { size: 20 }),
        'aria-label': `Previous month, ${formatMonthLong(addMonths(store.month, -1))}`,
        on: { click: () => setMonth(addMonths(store.month, -1)) },
      }),
      el('button', {
        class: 'icon-btn', type: 'button', html: icon('calendar', { size: 20 }),
        'aria-label': 'Choose a month',
        on: { click: () => openMonthPicker() },
      }),
      el('button', {
        class: 'icon-btn', type: 'button', html: icon('chevron', { size: 20 }),
        'aria-label': `Next month, ${formatMonthLong(addMonths(store.month, 1))}`,
        on: { click: () => setMonth(addMonths(store.month, 1)) },
      }),
    );
    if (!isCurrent) {
      headerInner.append(el('button', {
        class: 'btn btn--sm', type: 'button', text: 'Today',
        on: { click: () => setMonth(currentMonthKey()) },
      }));
    }
  }
}

function openMonthPicker() {
  const input = el('input', {
    type: 'month', value: store.month, 'data-autofocus': '',
    'aria-label': 'Month',
  });

  const quick = el('div', { class: 'chips', style: 'margin-top:14px' },
    [0, -1, -2, -3, -6, -12].map((n) => {
      const key = addMonths(currentMonthKey(), n);
      return el('button', {
        class: 'chip', type: 'button', text: n === 0 ? 'This month' : formatMonthLong(key),
        'aria-pressed': String(store.month === key),
        on: { click: () => { setMonth(key); handle.close(true); } },
      });
    }));

  const handle = openSheet({
    title: 'Jump to a month',
    small: true,
    body: el('div', {}, [field('Month', input), quick]),
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Cancel', on: { click: () => handle.close(false) } }),
      el('button', {
        class: 'btn btn--primary', type: 'button', text: 'Go',
        on: {
          click: () => {
            if (isValidMonthKey(input.value)) setMonth(input.value);
            handle.close(true);
          },
        },
      }),
    ],
  });
}

/* ------------------------------------------------------------------- nav */

function renderNav(route) {
  clear(navInner);
  const activeKey = ROUTES[route.path].nav;

  for (const item of NAV_ITEMS) {
    const isActive = item.key === activeKey;
    navInner.append(el('a', {
      class: 'navlink',
      href: item.href,
      'aria-current': isActive ? 'page' : null,
      on: {
        click: () => {
          // Tapping the current tab resets its filters rather than doing nothing.
          if (isActive && item.key === 'transactions') {
            resetTransactionFilters();
            render();
          }
        },
      },
    }, [
      el('span', { html: icon(item.icon, { size: 22 }), 'aria-hidden': 'true' }),
      el('span', { text: item.label }),
    ]));
  }
}

/* ---------------------------------------------------------------- render */

async function render() {
  if (onboardingActive) return;
  if (rendering) { pendingRender = true; return; }
  rendering = true;

  try {
    const route = parseHash();
    if (route.unknown) { window.location.replace('#/'); return; }

    const def = ROUTES[route.path];

    renderHeader(route);
    renderNav(route);
    document.title = route.path === '#/' ? `${APP_NAME} — budget & spending` : `${def.title} · ${APP_NAME}`;

    if (currentScreen) currentScreen.dispatchEvent(new CustomEvent('screen:teardown'));

    clear(mainEl);
    mainEl.append(el('div', { class: 'center-pad' }, [el('span', { class: 'spinner', style: 'display:inline-block' })]));

    const screen = await def.render({ navigate, query: route.query });

    clear(mainEl);
    mainEl.append(screen);
    currentScreen = screen;

    // Only offer Add where it makes sense.
    fabEl.hidden = route.path.startsWith('#/settings');
  } catch (err) {
    console.error('Failed to render', err);
    clear(mainEl);
    mainEl.append(el('div', { class: 'card' }, [
      el('h2', { class: 'mb-2', text: 'Something went wrong on this screen' }),
      el('p', { class: 'text-sm text-muted', text: 'Your data is untouched. Reloading usually clears it.' }),
      el('pre', {
        style: 'white-space:pre-wrap;font-size:0.76rem;color:var(--text-muted);background:var(--surface-2);padding:12px;border-radius:10px;overflow:auto',
        text: String((err && err.message) || err),
      }),
      el('button', {
        class: 'btn btn--primary', type: 'button', text: 'Reload',
        on: { click: () => window.location.reload() },
      }),
    ]));
  } finally {
    rendering = false;
    if (pendingRender) { pendingRender = false; render(); }
  }
}

/* ------------------------------------------------------------ lock screen */

function showLockScreen() {
  return new Promise((resolve) => {
    let entered = '';
    const dots = el('div', { class: 'pin-dots', 'aria-hidden': 'true' });
    const message = el('p', { class: 'text-sm text-muted', role: 'status', text: 'Enter your PIN' });

    function paint() {
      clear(dots);
      for (let i = 0; i < 6; i++) {
        dots.append(el('span', { class: i < entered.length ? 'pin-dot pin-dot--on' : 'pin-dot' }));
      }
    }

    async function submit() {
      const ok = await verifyPin(entered, store.settings);
      if (ok) {
        store.unlocked = true;
        lock.remove();
        document.removeEventListener('keydown', onKey);
        announce('Unlocked.');
        resolve(true);
        return;
      }
      message.textContent = 'That PIN is not right. Try again.';
      message.style.color = 'var(--danger)';
      entered = '';
      paint();
      if (navigator.vibrate) navigator.vibrate(60);
    }

    function press(digit) {
      if (entered.length >= 6) return;
      entered += digit;
      message.textContent = 'Enter your PIN';
      message.style.color = '';
      paint();
      if (entered.length >= 4) {
        // Auto-submit at 4, 5 and 6 digits so a 4-digit PIN needs no extra tap.
        window.setTimeout(() => { if (entered.length >= 4) submit(); }, 120);
      }
    }

    function backspace() {
      entered = entered.slice(0, -1);
      paint();
    }

    function onKey(e) {
      if (/^\d$/.test(e.key)) { e.preventDefault(); press(e.key); }
      else if (e.key === 'Backspace') { e.preventDefault(); backspace(); }
      else if (e.key === 'Enter' && entered.length >= 4) { e.preventDefault(); submit(); }
    }

    const keypad = el('div', { class: 'keypad' });
    for (const label of ['1', '2', '3', '4', '5', '6', '7', '8', '9']) {
      keypad.append(el('button', { type: 'button', text: label, on: { click: () => press(label) } }));
    }
    keypad.append(
      el('button', {
        type: 'button', text: 'Forgot', style: 'font-size:0.78rem;font-weight:650',
        on: {
          click: async () => {
            const ok = await confirmDialog({
              title: 'Remove the PIN?',
              message: 'The app lock will be turned off and you will go straight to your data.',
              detail: 'All of your transactions, budgets and settings are kept — the lock is only a privacy screen, not encryption. You can set a new PIN afterwards.',
              confirmLabel: 'Remove the PIN',
            });
            if (!ok) return;
            await settingsRepo.patch({ pinEnabled: false, pinHash: null, pinSalt: null });
            await refreshCaches();
            store.unlocked = true;
            lock.remove();
            document.removeEventListener('keydown', onKey);
            toast('App lock removed');
            resolve(true);
          },
        },
      }),
      el('button', { type: 'button', text: '0', on: { click: () => press('0') } }),
      el('button', {
        type: 'button', html: icon('back', { size: 20 }), 'aria-label': 'Delete last digit',
        on: { click: backspace },
      }),
    );

    const lock = el('div', { class: 'lock' }, [
      el('div', { class: 'lock__inner' }, [
        el('div', { style: 'color:var(--accent);margin-bottom:14px', html: logoMarkSvg(44) }),
        el('h1', { class: 'mb-2', text: APP_NAME }),
        message,
        dots,
        keypad,
      ]),
    ]);

    paint();
    document.body.append(lock);
    document.addEventListener('keydown', onKey);
    window.requestAnimationFrame(() => keypad.querySelector('button').focus());
  });
}

/* ----------------------------------------------------- service worker */

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  // file:// has no service-worker support; the app still works, just without
  // offline precaching, so this is a silent no-op rather than an error.
  if (window.location.protocol === 'file:') return;

  const register = async () => {
    try {
      const reg = await navigator.serviceWorker.register('sw.js', { scope: './' });

      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            toast('A new version is ready.', {
              timeout: 12000,
              action: {
                label: 'Reload',
                onClick: () => {
                  installing.postMessage({ type: 'SKIP_WAITING' });
                  window.location.reload();
                },
              },
            });
          }
        });
      });
    } catch (err) {
      console.warn('Service worker registration failed', err);
    }
  };

  // Registration is deferred past `load` so it never competes with the first
  // paint — but boot awaits IndexedDB, so `load` may already have fired by the
  // time we get here. Waiting for an event that is in the past would mean the
  // worker was never registered and the app was never actually offline-capable,
  // precisely on the slow first boot that needs it most.
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

/* ------------------------------------------------------------------ boot */

async function boot() {
  appRoot = document.getElementById('app');
  headerInner = document.getElementById('header-inner');
  mainEl = document.getElementById('main');
  navInner = document.getElementById('nav-inner');
  fabEl = document.getElementById('fab');

  // Theme before anything renders, so there is no flash.
  applyTheme(storedThemePreference());
  watchSystemTheme();

  try {
    await loadStore();
  } catch (err) {
    console.error(err);
    document.getElementById('boot-error').hidden = false;
    document.getElementById('boot-error-detail').textContent = String((err && err.message) || err);
    document.getElementById('app').hidden = true;
    return;
  }

  applyTheme(store.settings.theme);

  // The lock, if it is on.
  if (store.settings.pinEnabled && store.settings.pinHash) {
    appRoot.hidden = true;
    await showLockScreen();
    appRoot.hidden = false;
  }

  // Generate anything the recurring rules owe us, before the first render.
  try {
    const { created } = await recurring.runDue(todayISO());
    if (created > 0) {
      toast(`${created} recurring transaction${created === 1 ? '' : 's'} added`, { type: 'ok', timeout: 5000 });
    }
  } catch (err) {
    console.warn('Recurring rules failed to run', err);
  }

  fabEl.addEventListener('click', () => openAddTransaction());

  window.addEventListener('hashchange', render);
  onChange(() => render());

  // First run: walk the user through setup instead of showing empty screens.
  const needsOnboarding = !store.settings.onboardingDone
    && store.methods.length === 0
    && (await txns.count()) === 0;

  if (needsOnboarding) {
    onboardingActive = true;
    document.querySelector('.app-header').hidden = true;
    document.querySelector('.app-nav').hidden = true;
    fabEl.hidden = true;
    clear(mainEl);
    mainEl.append(await renderOnboarding({
      navigate,
      finish: async () => {
        onboardingActive = false;
        document.querySelector('.app-header').hidden = false;
        document.querySelector('.app-nav').hidden = false;
        fabEl.hidden = false;
        await refreshCaches();
        if (window.location.hash && window.location.hash !== '#/') window.location.hash = '#/';
        await render();
      },
    }));
    registerServiceWorker();
    return;
  }

  await render();
  registerServiceWorker();
}

/* A global net, so an unexpected failure explains itself rather than
   leaving a blank screen. */
window.addEventListener('error', (e) => {
  console.error('Uncaught error', e.error || e.message);
});
window.addEventListener('unhandledrejection', (e) => {
  console.error('Unhandled rejection', e.reason);
});

boot();
