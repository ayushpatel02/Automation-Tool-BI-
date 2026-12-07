/**
 * store.js — app-level state that the screens read.
 *
 * This is NOT a second source of truth for money. Balances, totals and
 * actuals are always recomputed from the transactions store via budget.js.
 * What lives here is only what would be wasteful to re-read on every render:
 * settings, the category list and the payment-method list — all small,
 * all invalidated whenever they change.
 */

import { settings as settingsRepo, categories as catRepo, methods as methodRepo, init as repoInit } from './repo.js';
import { currentMonthKey } from './dates.js';

const listeners = new Set();

export const store = {
  ready: false,
  firstRun: false,
  settings: null,
  categories: [],
  categoriesById: new Map(),
  categoryTree: [],
  methods: [],
  methodsById: new Map(),
  month: currentMonthKey(),
  unlocked: false,
};

/** Subscribe to store changes. Returns an unsubscribe function. */
export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emitChange(reason = 'data') {
  for (const fn of [...listeners]) {
    try { fn(reason); } catch (err) { console.error('store listener failed', err); }
  }
}

/** Re-read the small cached tables. Call after any write to them. */
export async function refreshCaches() {
  const [settings, categories, methods] = await Promise.all([
    settingsRepo.get(),
    catRepo.list({ includeArchived: true }),
    methodRepo.list({ includeInactive: true }),
  ]);

  store.settings = settings;
  store.categories = categories;
  store.categoriesById = new Map(categories.map((c) => [c.id, c]));
  store.categoryTree = await catRepo.tree({ includeArchived: false });
  store.methods = methods;
  store.methodsById = new Map(methods.map((m) => [m.id, m]));
  return store;
}

/** Open the database, seed if needed, and fill the caches. */
export async function loadStore() {
  const { firstRun } = await repoInit();
  store.firstRun = firstRun;
  await refreshCaches();
  store.ready = true;
  return store;
}

export function setMonth(monthKey) {
  if (store.month === monthKey) return;
  store.month = monthKey;
  emitChange('month');
}

/* ------------------------------------------------------------- lookups */

export function categoryName(id) {
  const c = store.categoriesById.get(id);
  return c ? c.name : 'Deleted category';
}

/** Full display name including the parent, e.g. "Food & Dining · Delivery". */
export function categoryPath(id) {
  const c = store.categoriesById.get(id);
  if (!c) return 'Deleted category';
  if (!c.parentId) return c.name;
  const parent = store.categoriesById.get(c.parentId);
  return parent ? `${parent.name} · ${c.name}` : c.name;
}

export function categoryIcon(id) {
  const c = store.categoriesById.get(id);
  return c ? c.icon : '•';
}

export function categoryColour(id) {
  const c = store.categoriesById.get(id);
  return c ? c.colour : '#6B6459';
}

export function methodName(id) {
  const m = store.methodsById.get(id);
  return m ? m.name : 'Deleted method';
}

export function methodIcon(id) {
  const m = store.methodsById.get(id);
  return m ? m.icon : '💳';
}

export function methodColour(id) {
  const m = store.methodsById.get(id);
  return m ? m.colour : '#6B6459';
}

export function activeMethods() {
  return store.methods.filter((m) => m.isActive !== false);
}

/** Expense or income categories that can be picked, alphabetically. */
export function pickableCategories(kind = 'expense') {
  return store.categories.filter((c) => c.kind === kind && !c.isArchived && !c.isSystem);
}

/**
 * The same set in "most likely to be useful" order — top-level categories
 * first, each followed by its own sub-categories, in the order they were
 * seeded. This is what the add form's category grid falls back to before
 * there is any usage history to rank by.
 */
export function pickableCategoriesByUsefulness(kind = 'expense') {
  return pickableCategories(kind).slice().sort((a, b) => {
    const ao = a.sortOrder ?? 100000;
    const bo = b.sortOrder ?? 100000;
    if (ao !== bo) return ao - bo;
    return a.name.localeCompare(b.name);
  });
}

/** The payment method the add form should default to. */
export function defaultMethodId() {
  const preferred = store.settings && store.settings.defaultPaymentMethodId;
  if (preferred && store.methodsById.has(preferred)) {
    const m = store.methodsById.get(preferred);
    if (m.isActive !== false) return preferred;
  }
  const active = activeMethods();
  return active.length ? active[0].id : null;
}

export function monthStartDay() {
  return (store.settings && store.settings.monthStartDay) || 1;
}

/* --------------------------------------------------------------- theme */

/**
 * Apply the theme. 'system' follows the OS; the explicit choices override it.
 * Stored in settings (IndexedDB) and mirrored into localStorage purely so the
 * very first paint of the next load has no flash — that is small UI state,
 * which is the only thing localStorage is used for in this app.
 */
export function applyTheme(theme) {
  const mode = theme || 'system';
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const effective = mode === 'system' ? (prefersDark ? 'dark' : 'light') : mode;

  document.documentElement.setAttribute('data-theme', effective);
  try { localStorage.setItem('unfold.theme', mode); } catch { /* private mode */ }

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', effective === 'dark' ? '#14130F' : '#F7F4EF');
  return effective;
}

export function storedThemePreference() {
  try { return localStorage.getItem('unfold.theme') || 'system'; } catch { return 'system'; }
}

/** Re-apply when the OS switches, but only while the preference is 'system'. */
export function watchSystemTheme() {
  if (!window.matchMedia) return;
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const handler = () => {
    const pref = (store.settings && store.settings.theme) || storedThemePreference();
    if (pref === 'system') applyTheme('system');
  };
  if (mq.addEventListener) mq.addEventListener('change', handler);
  else if (mq.addListener) mq.addListener(handler);
}
