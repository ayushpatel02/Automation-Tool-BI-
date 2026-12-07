/**
 * repo.js — the data layer. The UI calls only these functions.
 *
 * Public API
 * ──────────
 *  init()                                  open db, seed on first run, run migrations
 *  settings.get() / patch(obj)
 *  methods.list({includeInactive}) / get(id) / create(d) / update(id,d) / remove(id)
 *  categories.list({includeArchived}) / byId() / tree() / create(d) / update(id,d)
 *            / remove(id, {reassignTo})
 *  txns.get(id) / create(d) / update(id,d) / remove(id,{wholeTransfer})
 *      / page({limit,offset,filters}) / inRange(from,to) / inMonth(key) / count()
 *      / createTransfer(d) / countByCategory(id) / countByMethod(id)
 *  merchants.suggest(prefix,limit) / rebuild()
 *  budgets.forMonth(key) / upsert(d) / copyFrom(srcKey,destKey) / months()
 *  recurring.list() / create(d) / update(id,d) / remove(id) / runDue(today)
 *  data.exportAll() / exportTransactionsCsv() / validateImport(obj)
 *      / applyImport(obj,mode) / resetAll()
 *
 * Invariants enforced here, not in the UI:
 *  - amounts are positive integers (paise)
 *  - splits sum exactly to the parent amount
 *  - transfers always exist as two linked legs on the system Transfer category
 *  - system categories cannot be deleted or have their kind changed
 *  - deleting a category never orphans transactions
 */

import {
  STORES, DATA_STORES, openDB, req, withTx, get, getAll, count, put, putMany,
  remove as dbRemove, clearStore, getAllByIndex, walk, runDataMigrations, deleteDatabase,
  closeDB
} from './db.js';
import {
  SCHEMA_VERSION, DEFAULT_SETTINGS, SEED_CATEGORIES, CAT_TRANSFER, CAT_UNCATEGORISED,
  SYSTEM_CATEGORY_IDS, APP_NAME
} from './constants.js';
import {
  monthBounds, todayISO, nowISOStamp, isValidISO, isValidMonthKey, addMonths, addDays,
  parseISO, daysInCalendarMonth
} from './dates.js';
import { sum } from './money.js';

/* ----------------------------------------------------------------- utils */

export function uid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  // Fallback for very old engines; still collision-safe enough for one device.
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function stamp(record, { isNew } = {}) {
  const now = nowISOStamp();
  if (isNew) record.createdAt = record.createdAt || now;
  record.updatedAt = now;
  return record;
}

function assert(condition, message) {
  if (!condition) throw new ValidationError(message);
}

export class ValidationError extends Error {}

function posInt(value, field) {
  const n = Math.trunc(Number(value));
  assert(Number.isSafeInteger(n) && n > 0, `${field} must be a positive whole number of paise`);
  return n;
}

function nonNegInt(value) {
  const n = Math.trunc(Number(value) || 0);
  return Number.isSafeInteger(n) ? n : 0;
}

/* -------------------------------------------------------------- settings */

let settingsCache = null;

export const settings = {
  async get() {
    if (settingsCache) return settingsCache;
    const stored = await get(STORES.settings, 'app');
    settingsCache = { ...DEFAULT_SETTINGS, ...(stored || {}) };
    return settingsCache;
  },
  async patch(partial) {
    const current = await settings.get();
    const next = stamp({ ...current, ...partial, key: 'app' });
    await put(STORES.settings, next);
    settingsCache = next;
    return next;
  },
  invalidate() { settingsCache = null; },
};

/* --------------------------------------------------------- payment methods */

export const methods = {
  async list({ includeInactive = false } = {}) {
    const all = await getAll(STORES.paymentMethods);
    const filtered = includeInactive ? all : all.filter((m) => m.isActive !== false);
    return filtered.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name));
  },

  get(id) { return get(STORES.paymentMethods, id); },

  async create(data) {
    assert(data && String(data.name || '').trim(), 'Payment method needs a name');
    const record = stamp({
      id: data.id || uid(),
      name: String(data.name).trim(),
      type: data.type || 'bank',
      last4: data.last4 ? String(data.last4).replace(/\D/g, '').slice(-4) : null,
      colour: data.colour || '#1F6F54',
      icon: data.icon || '💳',
      isActive: data.isActive !== false,
      openingBalance: nonNegInt(data.openingBalance),
      creditLimit: data.creditLimit != null ? nonNegInt(data.creditLimit) : null,
      billingCycleDay: data.billingCycleDay != null ? clampDay(data.billingCycleDay) : null,
      dueDay: data.dueDay != null ? clampDay(data.dueDay) : null,
      sortOrder: data.sortOrder ?? Date.now(),
    }, { isNew: true });
    await put(STORES.paymentMethods, record);
    return record;
  },

  async update(id, patch) {
    const existing = await methods.get(id);
    assert(existing, 'Payment method not found');
    const merged = { ...existing, ...patch, id };
    if (patch.name != null) {
      assert(String(patch.name).trim(), 'Payment method needs a name');
      merged.name = String(patch.name).trim();
    }
    if (patch.openingBalance != null) merged.openingBalance = nonNegInt(patch.openingBalance);
    if (patch.creditLimit != null) merged.creditLimit = nonNegInt(patch.creditLimit);
    if (patch.billingCycleDay != null) merged.billingCycleDay = clampDay(patch.billingCycleDay);
    if (patch.dueDay != null) merged.dueDay = clampDay(patch.dueDay);
    if (patch.last4 != null) merged.last4 = String(patch.last4).replace(/\D/g, '').slice(-4) || null;
    await put(STORES.paymentMethods, stamp(merged));
    return merged;
  },

  /**
   * Remove a payment method. Blocked while transactions reference it — the
   * caller is expected to offer "deactivate instead", which hides it from the
   * add form without touching history.
   */
  async remove(id) {
    const used = await txns.countByMethod(id);
    assert(used === 0, `This method is used by ${used} transaction${used === 1 ? '' : 's'}. Deactivate it instead, or move those transactions first.`);
    await dbRemove(STORES.paymentMethods, id);
    const s = await settings.get();
    if (s.defaultPaymentMethodId === id) await settings.patch({ defaultPaymentMethodId: null });
  },
};

function clampDay(d) {
  const n = Math.trunc(Number(d) || 1);
  return Math.max(1, Math.min(28, n));
}

/* -------------------------------------------------------------- categories */

export const categories = {
  async list({ includeArchived = false } = {}) {
    const all = await getAll(STORES.categories);
    const filtered = includeArchived ? all : all.filter((c) => !c.isArchived);
    return filtered.sort((a, b) =>
      (a.kind === b.kind ? 0 : a.kind === 'expense' ? -1 : 1) || a.name.localeCompare(b.name));
  },

  async byId({ includeArchived = true } = {}) {
    const all = await categories.list({ includeArchived });
    return new Map(all.map((c) => [c.id, c]));
  },

  get(id) { return get(STORES.categories, id); },

  /** Parents, each with a `children` array. Archived excluded by default. */
  async tree({ kind = null, includeArchived = false, includeSystem = true } = {}) {
    let all = await categories.list({ includeArchived });
    if (kind) all = all.filter((c) => c.kind === kind);
    if (!includeSystem) all = all.filter((c) => !c.isSystem);
    const parents = all.filter((c) => !c.parentId);
    const kids = all.filter((c) => c.parentId);
    return parents.map((p) => ({
      ...p,
      children: kids.filter((k) => k.parentId === p.id).sort((a, b) => a.name.localeCompare(b.name)),
    }));
  },

  async create(data) {
    assert(data && String(data.name || '').trim(), 'Category needs a name');
    if (data.parentId) {
      const parent = await categories.get(data.parentId);
      assert(parent, 'Parent category not found');
      assert(!parent.parentId, 'Only one level of sub-categories is supported');
    }
    const record = stamp({
      id: data.id || uid(),
      name: String(data.name).trim(),
      parentId: data.parentId || null,
      icon: data.icon || '•',
      colour: data.colour || '#6B6459',
      kind: data.kind === 'income' ? 'income' : 'expense',
      isArchived: Boolean(data.isArchived),
      isSystem: Boolean(data.isSystem),
      // Drives the order of the add-form's category grid before there is any
      // usage history to order it by. New categories go to the end.
      sortOrder: data.sortOrder ?? 100000,
    }, { isNew: true });
    await put(STORES.categories, record);
    return record;
  },

  async update(id, patch) {
    const existing = await categories.get(id);
    assert(existing, 'Category not found');
    if (existing.isSystem) {
      assert(patch.kind == null || patch.kind === existing.kind, 'A system category cannot change kind');
      assert(patch.parentId == null, 'A system category cannot be nested');
    }
    const merged = { ...existing, ...patch, id, isSystem: existing.isSystem };
    if (patch.name != null) {
      assert(String(patch.name).trim(), 'Category needs a name');
      merged.name = String(patch.name).trim();
    }
    if (patch.parentId) {
      assert(patch.parentId !== id, 'A category cannot be its own parent');
      const parent = await categories.get(patch.parentId);
      assert(parent, 'Parent category not found');
      assert(!parent.parentId, 'Only one level of sub-categories is supported');
      const kids = await getAllByIndex(STORES.categories, 'parentId', IDBKeyRange.only(id));
      assert(kids.length === 0, 'Move or remove this category’s sub-categories first');
    }
    await put(STORES.categories, stamp(merged));
    return merged;
  },

  /**
   * Delete a category. Never orphans data:
   *  - system categories are refused
   *  - sub-categories are reassigned to `reassignTo` as well
   *  - attached transactions (including split legs) move to `reassignTo`
   *    (default: Uncategorised)
   *  - budget allocations referencing it are dropped
   * @returns {{movedTransactions:number, movedChildren:number}}
   */
  async remove(id, { reassignTo = CAT_UNCATEGORISED } = {}) {
    assert(!SYSTEM_CATEGORY_IDS.includes(id), 'Transfer and Uncategorised are system categories and cannot be deleted');
    const existing = await categories.get(id);
    assert(existing, 'Category not found');
    assert(reassignTo !== id, 'Pick a different category to move transactions to');
    const target = await categories.get(reassignTo);
    assert(target, 'Replacement category not found');

    const children = await getAllByIndex(STORES.categories, 'parentId', IDBKeyRange.only(id));
    const affectedIds = new Set([id, ...children.map((c) => c.id)]);

    // Collect every transaction touched, in or out of splits.
    const all = await getAll(STORES.transactions);
    const toRewrite = all.filter((t) =>
      affectedIds.has(t.categoryId) || (t.splits || []).some((s) => affectedIds.has(s.categoryId)));

    const budgets_ = await getAll(STORES.budgets);
    const budgetsToRewrite = budgets_.filter((b) =>
      (b.allocations || []).some((a) => affectedIds.has(a.categoryId)));

    await withTx(
      [STORES.transactions, STORES.categories, STORES.budgets],
      'readwrite',
      async (tx) => {
        const txnStore = tx.objectStore(STORES.transactions);
        for (const t of toRewrite) {
          const next = { ...t };
          if (affectedIds.has(next.categoryId)) next.categoryId = reassignTo;
          if (next.splits && next.splits.length) {
            next.splits = mergeSplits(next.splits.map((s) =>
              affectedIds.has(s.categoryId) ? { ...s, categoryId: reassignTo } : s));
          }
          txnStore.put(stamp(next));
        }

        const budgetStore = tx.objectStore(STORES.budgets);
        for (const b of budgetsToRewrite) {
          budgetStore.put(stamp({
            ...b,
            allocations: (b.allocations || []).filter((a) => !affectedIds.has(a.categoryId)),
          }));
        }

        const catStore = tx.objectStore(STORES.categories);
        for (const cid of affectedIds) catStore.delete(cid);
      },
    );

    return { movedTransactions: toRewrite.length, movedChildren: children.length };
  },
};

/** Collapse duplicate split categories so a reassign cannot create two rows for one category. */
function mergeSplits(splits) {
  const map = new Map();
  for (const s of splits) {
    map.set(s.categoryId, (map.get(s.categoryId) || 0) + Math.trunc(s.amount));
  }
  return [...map.entries()].map(([categoryId, amount]) => ({ categoryId, amount }));
}

/* ------------------------------------------------------------ transactions */

function normaliseTransaction(data, { isNew }) {
  assert(isValidISO(data.date), 'Pick a valid date');
  assert(data.direction === 'debit' || data.direction === 'credit', 'Direction must be debit or credit');
  assert(data.paymentMethodId, 'Choose a payment method');
  assert(data.categoryId, 'Choose a category');

  const amount = posInt(data.amount, 'Amount');

  let splits = null;
  if (data.splits && data.splits.length > 0) {
    splits = mergeSplits(data.splits
      .filter((s) => s && s.categoryId && Math.trunc(s.amount) > 0)
      .map((s) => ({ categoryId: s.categoryId, amount: Math.trunc(s.amount) })));
    assert(splits.length > 0, 'A split needs at least one part with an amount');
    assert(sum(splits.map((s) => s.amount)) === amount,
      `Split parts must add up to exactly ${amount / 100}`);
    if (splits.length === 1) splits = null; // a one-part split is just a plain category
  }

  const tags = Array.isArray(data.tags)
    ? [...new Set(data.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))]
    : [];

  return stamp({
    id: data.id || uid(),
    date: data.date,
    amount,
    direction: data.direction,
    paymentMethodId: data.paymentMethodId,
    categoryId: data.categoryId,
    merchant: data.merchant ? String(data.merchant).trim().slice(0, 120) : null,
    note: data.note ? String(data.note).trim().slice(0, 500) : null,
    tags,
    splits,
    excludeFromBudget: Boolean(data.excludeFromBudget),
    transferGroupId: data.transferGroupId || null,
    linkedTransactionId: data.linkedTransactionId || null,
    recurringRuleId: data.recurringRuleId || null,
    createdAt: data.createdAt,
  }, { isNew });
}

/** Merchant autocomplete record upsert, inside the caller's transaction. */
function touchMerchant(store, record) {
  const name = (record.merchant || '').trim();
  if (!name) return;
  const key = name.toLowerCase();
  const r = store.get(key);
  r.onsuccess = () => {
    const prev = r.result;
    store.put({
      nameLower: key,
      name,
      count: (prev ? prev.count : 0) + 1,
      lastCategoryId: record.categoryId,
      lastPaymentMethodId: record.paymentMethodId,
      lastDirection: record.direction,
      lastAmount: record.amount,
      lastUsedAt: nowISOStamp(),
    });
  };
}

export const txns = {
  get(id) { return get(STORES.transactions, id); },

  count() { return count(STORES.transactions); },

  async create(data) {
    const record = normaliseTransaction(data, { isNew: true });
    await withTx([STORES.transactions, STORES.merchants], 'readwrite', (tx) => {
      tx.objectStore(STORES.transactions).put(record);
      touchMerchant(tx.objectStore(STORES.merchants), record);
    });
    return record;
  },

  /** Bulk insert used by seeding and import. Skips merchant bookkeeping. */
  async createMany(list) {
    const records = list.map((d) => normaliseTransaction(d, { isNew: true }));
    await putMany(STORES.transactions, records);
    return records;
  },

  async update(id, patch) {
    const existing = await txns.get(id);
    assert(existing, 'Transaction not found');
    const record = normaliseTransaction({ ...existing, ...patch, id }, { isNew: false });
    await withTx([STORES.transactions, STORES.merchants], 'readwrite', (tx) => {
      tx.objectStore(STORES.transactions).put(record);
      if ((record.merchant || '') !== (existing.merchant || '')) {
        touchMerchant(tx.objectStore(STORES.merchants), record);
      }
    });
    return record;
  },

  /**
   * Delete a transaction. A transfer leg deletes its partner too by default,
   * because a half-transfer would silently become an expense.
   * @returns {number} how many records were deleted
   */
  async remove(id, { wholeTransfer = true } = {}) {
    const existing = await txns.get(id);
    if (!existing) return 0;

    const ids = [id];
    if (wholeTransfer && existing.transferGroupId) {
      const legs = await getAllByIndex(STORES.transactions, 'transferGroupId',
        IDBKeyRange.only(existing.transferGroupId));
      for (const leg of legs) if (leg.id !== id) ids.push(leg.id);
    }

    // Unlink any reimbursement that pointed at this transaction.
    const linked = await getAllByIndex(STORES.transactions, 'linkedTransactionId', IDBKeyRange.only(id));

    await withTx(STORES.transactions, 'readwrite', (tx) => {
      const store = tx.objectStore(STORES.transactions);
      for (const d of ids) store.delete(d);
      for (const l of linked) {
        if (ids.includes(l.id)) continue;
        store.put(stamp({ ...l, linkedTransactionId: null }));
      }
    });

    return ids.length;
  },

  /**
   * A transfer between two of the user's own payment methods.
   * Two legs, one transferGroupId, system Transfer category, excluded from
   * every budget and spending figure by construction (see budget.isTransfer).
   */
  async createTransfer({ date, amount, fromMethodId, toMethodId, note, merchant }) {
    assert(fromMethodId && toMethodId, 'Pick both a source and a destination');
    assert(fromMethodId !== toMethodId, 'Source and destination must be different');
    const groupId = uid();
    const common = {
      date, amount, categoryId: CAT_TRANSFER, note, merchant,
      transferGroupId: groupId, excludeFromBudget: false, tags: [],
    };
    const out = normaliseTransaction({ ...common, direction: 'debit', paymentMethodId: fromMethodId }, { isNew: true });
    const inn = normaliseTransaction({ ...common, direction: 'credit', paymentMethodId: toMethodId }, { isNew: true });
    await putMany(STORES.transactions, [out, inn]);
    return { groupId, legs: [out, inn] };
  },

  async transferLegs(groupId) {
    return getAllByIndex(STORES.transactions, 'transferGroupId', IDBKeyRange.only(groupId));
  },

  /** All transactions with date in [from, to] inclusive. */
  inRange(from, to) {
    return getAllByIndex(STORES.transactions, 'date', IDBKeyRange.bound(from, to));
  },

  async inMonth(monthKey, monthStartDay = 1) {
    const { from, to } = monthBounds(monthKey, monthStartDay);
    return txns.inRange(from, to);
  },

  /**
   * One page of the transaction list, newest first.
   *
   * Paging is by *records examined*, not by records returned, so filters do
   * not shift the cursor. We walk the `date` index backwards and stop as soon
   * as the page is full — nothing beyond one page is ever read into memory,
   * which is what keeps this smooth at 10,000+ transactions.
   *
   * @param {object} args
   * @param {number} [args.limit=50]
   * @param {number} [args.offset=0]   pass back `nextOffset` for the next page
   * @param {object} [args.filters]
   * @returns {Promise<{items:object[], nextOffset:number, done:boolean}>}
   */
  async page({ limit = 50, offset = 0, filters = {} } = {}) {
    const match = buildMatcher(filters);
    const range = dateRange(filters);
    const db = await openDB();
    const index = db.transaction(STORES.transactions, 'readonly')
      .objectStore(STORES.transactions).index('date');

    return new Promise((resolve, reject) => {
      const items = [];
      let examined = 0;
      let advanced = offset === 0;
      const request = index.openCursor(range, 'prev');

      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return resolve({ items, nextOffset: offset + examined, done: true });
        if (!advanced) { advanced = true; cursor.advance(offset); return; }

        examined += 1;
        if (match(cursor.value)) items.push(cursor.value);

        if (items.length >= limit) {
          return resolve({ items, nextOffset: offset + examined, done: false });
        }
        cursor.continue();
      };
      request.onerror = () => reject(request.error);
    });
  },

  /**
   * Totals over the whole filtered set, accumulated with a cursor so nothing
   * is materialised. Used for the list's summary line, which must not change
   * as the user scrolls.
   *
   * @returns {Promise<{spent:number, income:number, spentCount:number,
   *   incomeCount:number, transferLegs:number, total:number}>}
   */
  async aggregate(filters = {}) {
    const match = buildMatcher(filters);
    const out = { spent: 0, income: 0, spentCount: 0, incomeCount: 0, transferLegs: 0, total: 0 };

    await walk(STORES.transactions, 'date', dateRange(filters), 'next', (t) => {
      if (!match(t)) return;
      out.total += 1;
      const transfer = Boolean(t.transferGroupId) || t.categoryId === CAT_TRANSFER;
      if (transfer) { out.transferLegs += 1; return; }
      if (t.excludeFromBudget) return;
      if (t.direction === 'debit') {
        out.spent += Math.trunc(t.amount);
        out.spentCount += 1;
      } else if (!t.linkedTransactionId) {
        out.income += Math.trunc(t.amount);
        out.incomeCount += 1;
      }
    });

    return out;
  },

  async countByCategory(categoryId) {
    let n = 0;
    await walk(STORES.transactions, null, null, 'next', (t) => {
      if (t.categoryId === categoryId || (t.splits || []).some((s) => s.categoryId === categoryId)) n += 1;
    });
    return n;
  },

  async countByMethod(paymentMethodId) {
    const db = await openDB();
    const idx = db.transaction(STORES.transactions, 'readonly')
      .objectStore(STORES.transactions).index('paymentMethodId');
    return req(idx.count(IDBKeyRange.only(paymentMethodId)));
  },

  /** Distinct tags across all transactions, for the filter bar. */
  async allTags() {
    const set = new Set();
    await walk(STORES.transactions, null, null, 'next', (t) => {
      for (const tag of t.tags || []) set.add(tag);
    });
    return [...set].sort();
  },
};

function dateRange(filters) {
  const { dateFrom, dateTo } = filters;
  if (dateFrom && dateTo) return IDBKeyRange.bound(dateFrom, dateTo);
  if (dateFrom) return IDBKeyRange.lowerBound(dateFrom);
  if (dateTo) return IDBKeyRange.upperBound(dateTo);
  return null;
}

/** Compile a filter object into a predicate run per examined record. */
function buildMatcher(filters) {
  const catSet = filters.categoryIds && filters.categoryIds.length ? new Set(filters.categoryIds) : null;
  const methodSet = filters.paymentMethodIds && filters.paymentMethodIds.length ? new Set(filters.paymentMethodIds) : null;
  const tag = filters.tag ? String(filters.tag).toLowerCase() : null;
  const text = filters.text ? String(filters.text).trim().toLowerCase() : null;
  const direction = filters.direction || null;
  const hideTransfers = filters.hideTransfers === true;
  const minAmount = filters.minAmount != null ? Math.trunc(filters.minAmount) : null;
  const maxAmount = filters.maxAmount != null ? Math.trunc(filters.maxAmount) : null;

  return (t) => {
    if (direction && t.direction !== direction) return false;
    if (hideTransfers && (t.transferGroupId || t.categoryId === CAT_TRANSFER)) return false;
    if (catSet) {
      const inSplits = (t.splits || []).some((s) => catSet.has(s.categoryId));
      if (!catSet.has(t.categoryId) && !inSplits) return false;
    }
    if (methodSet && !methodSet.has(t.paymentMethodId)) return false;
    if (tag && !(t.tags || []).includes(tag)) return false;
    if (minAmount != null && t.amount < minAmount) return false;
    if (maxAmount != null && t.amount > maxAmount) return false;
    if (text) {
      const hay = `${t.merchant || ''} ${t.note || ''} ${(t.tags || []).join(' ')}`.toLowerCase();
      if (!hay.includes(text)) return false;
    }
    return true;
  };
}

/* --------------------------------------------------------------- merchants */

export const merchants = {
  /**
   * Autocomplete suggestions for the merchant field, most-used first.
   * Returns the usual category and payment method for each so selecting a
   * known merchant can prefill the rest of the form.
   */
  async suggest(prefix, limit = 6) {
    const q = String(prefix || '').trim().toLowerCase();
    const all = await getAll(STORES.merchants);
    const pool = q ? all.filter((m) => m.nameLower.includes(q)) : all;
    return pool
      .sort((a, b) => {
        if (q) {
          const aStarts = a.nameLower.startsWith(q) ? 0 : 1;
          const bStarts = b.nameLower.startsWith(q) ? 0 : 1;
          if (aStarts !== bStarts) return aStarts - bStarts;
        }
        return (b.count || 0) - (a.count || 0) || String(b.lastUsedAt).localeCompare(String(a.lastUsedAt));
      })
      .slice(0, limit);
  },

  /**
   * Rebuild the merchant index from the transactions store.
   * The merchant table is the one deliberate cache in this app; this makes it
   * recoverable, and import always calls it.
   */
  async rebuild() {
    const map = new Map();
    await walk(STORES.transactions, 'date', null, 'next', (t) => {
      const name = (t.merchant || '').trim();
      if (!name) return;
      const key = name.toLowerCase();
      const prev = map.get(key);
      map.set(key, {
        nameLower: key,
        name,
        count: (prev ? prev.count : 0) + 1,
        lastCategoryId: t.categoryId,
        lastPaymentMethodId: t.paymentMethodId,
        lastDirection: t.direction,
        lastAmount: t.amount,
        lastUsedAt: t.createdAt || nowISOStamp(),
      });
    });
    await clearStore(STORES.merchants);
    await putMany(STORES.merchants, [...map.values()]);
    return map.size;
  },
};

/* ----------------------------------------------------------------- budgets */

export const budgets = {
  async forMonth(monthKey) {
    assert(isValidMonthKey(monthKey), 'Invalid month');
    const found = await getAllByIndex(STORES.budgets, 'month', IDBKeyRange.only(monthKey));
    return found[0] || null;
  },

  async upsert(data) {
    assert(isValidMonthKey(data.month), 'Invalid month');
    const existing = await budgets.forMonth(data.month);
    const allocations = (data.allocations || [])
      .filter((a) => a && a.categoryId)
      .map((a) => ({
        categoryId: a.categoryId,
        amount: nonNegInt(a.amount),
        carryOver: Boolean(a.carryOver),
      }))
      .filter((a) => a.amount > 0 || a.carryOver);

    const record = stamp({
      id: (existing && existing.id) || data.id || uid(),
      month: data.month,
      expectedIncome: nonNegInt(data.expectedIncome),
      allocations,
      savingsTarget: data.savingsTarget != null ? nonNegInt(data.savingsTarget) : 0,
      notes: data.notes ? String(data.notes).slice(0, 1000) : null,
      createdAt: existing && existing.createdAt,
    }, { isNew: !existing });

    await put(STORES.budgets, record);
    return record;
  },

  /** Copy expected income, allocations and savings target into another month. */
  async copyFrom(sourceMonth, destMonth) {
    const src = await budgets.forMonth(sourceMonth);
    assert(src, `No budget saved for ${sourceMonth}`);
    return budgets.upsert({
      month: destMonth,
      expectedIncome: src.expectedIncome,
      allocations: src.allocations,
      savingsTarget: src.savingsTarget,
      notes: src.notes,
    });
  },

  /** Month keys that have a saved budget, newest first. */
  async months() {
    const all = await getAll(STORES.budgets);
    return all.map((b) => b.month).sort().reverse();
  },

  /** The most recent month before `monthKey` that has a saved budget. */
  async previousWithBudget(monthKey) {
    const all = await budgets.months();
    return all.find((m) => m < monthKey) || null;
  },

  async remove(monthKey) {
    const existing = await budgets.forMonth(monthKey);
    if (existing) await dbRemove(STORES.budgets, existing.id);
  },
};

/* ------------------------------------------------------- recurring rules */

export const recurring = {
  async list({ includeInactive = true } = {}) {
    const all = await getAll(STORES.recurringRules);
    return (includeInactive ? all : all.filter((r) => r.isActive !== false))
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  },

  get(id) { return get(STORES.recurringRules, id); },

  async create(data) {
    const t = data.template || {};
    assert(Math.trunc(t.amount) > 0, 'Recurring amount must be greater than zero');
    assert(t.paymentMethodId, 'Choose a payment method');
    assert(t.categoryId, 'Choose a category');
    assert(['monthly', 'weekly', 'yearly'].includes(data.frequency), 'Frequency must be monthly, weekly or yearly');
    assert(isValidISO(data.startDate), 'Pick a valid start date');

    const record = stamp({
      id: data.id || uid(),
      name: data.name ? String(data.name).trim() : (t.merchant || 'Recurring'),
      template: {
        amount: posInt(t.amount, 'Amount'),
        direction: t.direction === 'credit' ? 'credit' : 'debit',
        paymentMethodId: t.paymentMethodId,
        categoryId: t.categoryId,
        merchant: t.merchant ? String(t.merchant).trim() : null,
        note: t.note ? String(t.note).trim() : null,
        excludeFromBudget: Boolean(t.excludeFromBudget),
      },
      frequency: data.frequency,
      dayOfMonth: data.frequency === 'monthly' || data.frequency === 'yearly'
        ? Math.max(1, Math.min(31, Math.trunc(data.dayOfMonth || Number(data.startDate.slice(8, 10)))))
        : null,
      monthOfYear: data.frequency === 'yearly'
        ? Math.max(1, Math.min(12, Math.trunc(data.monthOfYear || Number(data.startDate.slice(5, 7)))))
        : null,
      dayOfWeek: data.frequency === 'weekly'
        ? Math.max(0, Math.min(6, Math.trunc(data.dayOfWeek ?? parseISO(data.startDate).getDay())))
        : null,
      startDate: data.startDate,
      endDate: data.endDate && isValidISO(data.endDate) ? data.endDate : null,
      lastGeneratedOn: data.lastGeneratedOn || null,
      isActive: data.isActive !== false,
    }, { isNew: true });

    await put(STORES.recurringRules, record);
    return record;
  },

  async update(id, patch) {
    const existing = await recurring.get(id);
    assert(existing, 'Rule not found');
    const merged = { ...existing, ...patch, id, template: { ...existing.template, ...(patch.template || {}) } };
    await put(STORES.recurringRules, stamp(merged));
    return merged;
  },

  remove(id) { return dbRemove(STORES.recurringRules, id); },

  /**
   * Generate every transaction due on or before `today` for all active rules.
   * Idempotent: a rule only ever generates dates after its `lastGeneratedOn`.
   * @returns {Promise<{created:number, rules:number}>}
   */
  async runDue(today = todayISO()) {
    const rules = await recurring.list({ includeInactive: false });
    const toCreate = [];
    const ruleUpdates = [];

    for (const rule of rules) {
      const dates = dueDatesFor(rule, today);
      if (dates.length === 0) continue;
      for (const date of dates) {
        toCreate.push({
          ...rule.template,
          date,
          tags: ['recurring'],
          recurringRuleId: rule.id,
        });
      }
      ruleUpdates.push({ ...rule, lastGeneratedOn: dates[dates.length - 1], updatedAt: nowISOStamp() });
    }

    if (toCreate.length) {
      await txns.createMany(toCreate);
      await merchants.rebuild();
    }
    if (ruleUpdates.length) await putMany(STORES.recurringRules, ruleUpdates);

    return { created: toCreate.length, rules: ruleUpdates.length };
  },
};

/**
 * Occurrence dates for a rule that are due but not yet generated.
 * Exported for testing. Caps at 120 occurrences per run so a rule with an old
 * start date cannot flood the database on first open.
 */
export function dueDatesFor(rule, today) {
  const out = [];
  const begin = rule.lastGeneratedOn ? addDays(rule.lastGeneratedOn, 1) : rule.startDate;
  const stop = rule.endDate && rule.endDate < today ? rule.endDate : today;
  if (begin > stop) return out;

  if (rule.frequency === 'weekly') {
    let cursor = begin;
    // Walk forward to the first matching weekday.
    for (let i = 0; i < 7 && parseISO(cursor).getDay() !== rule.dayOfWeek; i++) cursor = addDays(cursor, 1);
    while (cursor <= stop && out.length < 120) {
      if (cursor >= rule.startDate) out.push(cursor);
      cursor = addDays(cursor, 7);
    }
    return out;
  }

  // monthly / yearly: step month by month from the month of `begin`.
  let monthKey = begin.slice(0, 7);
  const stopMonth = stop.slice(0, 7);
  while (monthKey <= stopMonth && out.length < 120) {
    const monthNum = Number(monthKey.slice(5, 7));
    const matchesMonth = rule.frequency === 'yearly' ? monthNum === rule.monthOfYear : true;
    if (matchesMonth) {
      const day = Math.min(rule.dayOfMonth, daysInCalendarMonth(monthKey));
      const date = `${monthKey}-${String(day).padStart(2, '0')}`;
      if (date >= begin && date >= rule.startDate && date <= stop) out.push(date);
    }
    monthKey = addMonths(monthKey, 1);
  }
  return out;
}

/* --------------------------------------------------------- export / import */

export const data = {
  /**
   * The whole database as one plain object, ready to be written to a file.
   * PIN fields are deliberately excluded: a backup must never be able to
   * lock you out of your own restored data.
   */
  async exportAll() {
    const s = await settings.get();
    const out = {
      app: APP_NAME.toLowerCase(),
      schemaVersion: SCHEMA_VERSION,
      exportedAt: nowISOStamp(),
      settings: stripPin(s),
      data: {},
    };
    for (const store of DATA_STORES) out.data[store] = await getAll(store);
    out.counts = Object.fromEntries(DATA_STORES.map((k) => [k, out.data[k].length]));
    return out;
  },

  /** CSV of transactions, flattened — secondary export option. */
  async exportTransactionsCsv() {
    const [all, cats, meths] = await Promise.all([
      getAll(STORES.transactions), categories.byId(), methods.list({ includeInactive: true }),
    ]);
    const methodById = new Map(meths.map((m) => [m.id, m]));
    const esc = (v) => {
      const s = v == null ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = ['Date', 'Amount (INR)', 'Direction', 'Category', 'Payment method',
      'Merchant', 'Note', 'Tags', 'Is transfer', 'Excluded from budget', 'Splits'];
    const rows = all
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((t) => [
        t.date,
        `${Math.trunc(t.amount / 100)}.${String(Math.abs(t.amount) % 100).padStart(2, '0')}`,
        t.direction,
        (cats.get(t.categoryId) || {}).name || t.categoryId,
        (methodById.get(t.paymentMethodId) || {}).name || t.paymentMethodId,
        t.merchant || '',
        t.note || '',
        (t.tags || []).join(' '),
        t.transferGroupId ? 'yes' : 'no',
        t.excludeFromBudget ? 'yes' : 'no',
        (t.splits || []).map((s) => `${(cats.get(s.categoryId) || {}).name || s.categoryId}:${s.amount / 100}`).join(' | '),
      ].map(esc).join(','));
    return [head.join(','), ...rows].join('\n');
  },

  /**
   * Validate an import payload completely before anything is written.
   * @returns {{ok:boolean, errors:string[], warnings:string[], counts:object}}
   */
  validateImport(payload) {
    const errors = [];
    const warnings = [];
    const counts = {};

    if (!payload || typeof payload !== 'object') {
      return { ok: false, errors: ['That file is not a JSON object.'], warnings, counts };
    }
    if (payload.app && String(payload.app).toLowerCase() !== APP_NAME.toLowerCase()) {
      warnings.push(`This backup says it came from "${payload.app}", not ${APP_NAME}.`);
    }
    const version = Number(payload.schemaVersion);
    if (!Number.isFinite(version)) errors.push('Missing schemaVersion — this does not look like an Unfold backup.');
    else if (version > SCHEMA_VERSION) {
      errors.push(`This backup is from a newer version of the app (schema ${version}; this build understands ${SCHEMA_VERSION}). Update the app first.`);
    }

    const d = payload.data;
    if (!d || typeof d !== 'object') {
      errors.push('Missing the "data" section.');
      return { ok: false, errors, warnings, counts };
    }

    for (const store of DATA_STORES) {
      if (d[store] == null) { d[store] = []; warnings.push(`No ${store} in this backup — that table will be left empty.`); }
      if (!Array.isArray(d[store])) errors.push(`"${store}" should be a list.`);
      else counts[store] = d[store].length;
    }
    if (errors.length) return { ok: false, errors, warnings, counts };

    const catIds = new Set((d.categories || []).map((c) => c && c.id));
    const methodIds = new Set((d.paymentMethods || []).map((m) => m && m.id));

    (d.paymentMethods || []).forEach((m, i) => {
      if (!m || !m.id) errors.push(`paymentMethods[${i}] has no id.`);
      else if (!String(m.name || '').trim()) errors.push(`paymentMethods[${i}] ("${m.id}") has no name.`);
    });

    (d.categories || []).forEach((c, i) => {
      if (!c || !c.id) { errors.push(`categories[${i}] has no id.`); return; }
      if (!String(c.name || '').trim()) errors.push(`categories[${i}] ("${c.id}") has no name.`);
      if (c.kind !== 'expense' && c.kind !== 'income') errors.push(`categories[${i}] ("${c.name}") has an unknown kind "${c.kind}".`);
      if (c.parentId && !catIds.has(c.parentId)) warnings.push(`Category "${c.name}" points at a missing parent; it will become a top-level category.`);
    });

    const seen = new Set();
    (d.transactions || []).forEach((t, i) => {
      const where = `transactions[${i}]`;
      if (!t || !t.id) { errors.push(`${where} has no id.`); return; }
      if (seen.has(t.id)) errors.push(`${where} repeats id ${t.id}.`);
      seen.add(t.id);
      if (!isValidISO(t.date)) errors.push(`${where} has an invalid date "${t.date}".`);
      if (!Number.isSafeInteger(t.amount) || t.amount <= 0) errors.push(`${where} amount must be a positive whole number of paise (got ${t.amount}).`);
      if (t.direction !== 'debit' && t.direction !== 'credit') errors.push(`${where} direction must be debit or credit.`);
      if (t.splits && t.splits.length) {
        const total = sum(t.splits.map((s) => (s ? s.amount : 0)));
        if (total !== Math.trunc(t.amount)) errors.push(`${where} splits add up to ${total} but the transaction is ${t.amount}.`);
        for (const s of t.splits) if (s && s.categoryId && !catIds.has(s.categoryId)) warnings.push(`${where} has a split in a missing category; it will move to Uncategorised.`);
      }
      if (t.categoryId && !catIds.has(t.categoryId) && !SYSTEM_CATEGORY_IDS.includes(t.categoryId)) {
        warnings.push(`${where} is in a missing category; it will move to Uncategorised.`);
      }
      if (t.paymentMethodId && !methodIds.has(t.paymentMethodId)) {
        warnings.push(`${where} uses a missing payment method; a placeholder will be created.`);
      }
    });

    (d.budgets || []).forEach((b, i) => {
      if (!b || !b.id) { errors.push(`budgets[${i}] has no id.`); return; }
      if (!isValidMonthKey(b.month)) errors.push(`budgets[${i}] has an invalid month "${b.month}".`);
      if (b.allocations && !Array.isArray(b.allocations)) errors.push(`budgets[${i}] allocations should be a list.`);
      for (const a of b.allocations || []) {
        if (!Number.isSafeInteger(Math.trunc(a.amount))) errors.push(`budgets[${i}] has a non-integer allocation.`);
      }
    });

    return { ok: errors.length === 0, errors, warnings, counts, version };
  },

  /**
   * Write a validated payload. Validation runs again here, so a failed import
   * never partially applies.
   *
   * @param {object} payload
   * @param {'replace'|'merge'} mode
   *   replace — wipe the five data tables, then write the backup
   *   merge   — write the backup over the top; same ids are overwritten,
   *             ids not in the backup are kept
   */
  async applyImport(payload, mode = 'merge') {
    const check = data.validateImport(payload);
    if (!check.ok) throw new ValidationError(check.errors.join('\n'));

    const d = payload.data;

    // The system categories (Transfer, Uncategorised) must exist after any
    // import, because transfer semantics are keyed on their fixed ids. A
    // backup normally carries them already: keep those records exactly as
    // they are so a round trip changes nothing, and mint only the ones the
    // backup is missing.
    const systemFromPayload = (d.categories || [])
      .filter((c) => SYSTEM_CATEGORY_IDS.includes(c.id))
      .map((c) => ({ ...c, isSystem: true, parentId: null, isArchived: false }));
    const presentSystemIds = new Set(systemFromPayload.map((c) => c.id));
    const ensureSystemCats = SEED_CATEGORIES
      .filter((c) => c.isSystem && !presentSystemIds.has(c.id))
      .map((c) => stamp({ ...c, parentId: null, isArchived: false }, { isNew: true }));

    // Repair references flagged as warnings so no record is orphaned.
    const catIds = new Set([...(d.categories || []).map((c) => c.id), ...SYSTEM_CATEGORY_IDS]);
    const methodIds = new Set((d.paymentMethods || []).map((m) => m.id));
    const extraMethods = [];
    const placeholderId = 'imported-unknown-method';

    const transactions = (d.transactions || []).map((t) => {
      const next = { ...t };
      if (!catIds.has(next.categoryId)) next.categoryId = CAT_UNCATEGORISED;
      if (next.splits && next.splits.length) {
        next.splits = next.splits.map((s) => (catIds.has(s.categoryId) ? s : { ...s, categoryId: CAT_UNCATEGORISED }));
      }
      if (!methodIds.has(next.paymentMethodId)) {
        next.paymentMethodId = placeholderId;
        if (!extraMethods.length) {
          extraMethods.push(stamp({
            id: placeholderId, name: 'Imported (unknown)', type: 'bank', last4: null,
            colour: '#6B6459', icon: '❓', isActive: false, openingBalance: 0,
            creditLimit: null, billingCycleDay: null, dueDay: null, sortOrder: 9e12,
          }, { isNew: true }));
        }
      }
      return next;
    });

    const categoriesIn = (d.categories || [])
      .filter((c) => !SYSTEM_CATEGORY_IDS.includes(c.id))
      .map((c) => (c.parentId && !catIds.has(c.parentId) ? { ...c, parentId: null } : c));

    await withTx(DATA_STORES, 'readwrite', async (tx) => {
      if (mode === 'replace') {
        for (const store of DATA_STORES) tx.objectStore(store).clear();
      }
      const write = (store, rows) => {
        const os = tx.objectStore(store);
        for (const row of rows) os.put(row);
      };
      write(STORES.categories, [...ensureSystemCats, ...systemFromPayload, ...categoriesIn]);
      write(STORES.paymentMethods, [...(d.paymentMethods || []), ...extraMethods]);
      write(STORES.transactions, transactions);
      write(STORES.budgets, d.budgets || []);
      write(STORES.recurringRules, d.recurringRules || []);
    });

    // Settings: take the safe, user-facing preferences only. Never the PIN.
    if (payload.settings) {
      const incoming = stripPin(payload.settings);
      await settings.patch({
        monthStartDay: incoming.monthStartDay ?? DEFAULT_SETTINGS.monthStartDay,
        theme: incoming.theme || DEFAULT_SETTINGS.theme,
        defaultPaymentMethodId: incoming.defaultPaymentMethodId ?? null,
        onboardingDone: true,
        schemaVersion: SCHEMA_VERSION,
      });
    } else {
      await settings.patch({ onboardingDone: true, schemaVersion: SCHEMA_VERSION });
    }

    await merchants.rebuild();
    return { ...check, mode };
  },

  /** Delete everything and reseed a blank app. Caller must have confirmed. */
  async resetAll() {
    await deleteDatabase();
    settings.invalidate();
    await init({ force: true });
  },
};

function stripPin(s) {
  const { pinHash, pinSalt, pinEnabled, pinIterations, key, ...rest } = s || {};
  return rest;
}

/* -------------------------------------------------------------------- init */

/** Seed the categories (and nothing else) on a fresh database. */
async function seedCategories() {
  const records = [];
  const idFor = new Map();

  // SEED_CATEGORIES is written in the order a person is most likely to need
  // them (Rent, Groceries, Food, Transport, Bills, ...). That order is kept
  // as `sortOrder` so the add form opens on useful tiles from the very first
  // transaction, before there is any history to rank them by. A sub-category
  // sorts just after its parent, never ahead of another top-level one.
  SEED_CATEGORIES.forEach((c, index) => {
    const id = c.id || uid();
    if (c.key) idFor.set(c.key, id);
    const base = (index + 1) * 100;

    records.push(stamp({
      id,
      name: c.name,
      parentId: null,
      icon: c.icon || '•',
      colour: c.colour || '#6B6459',
      kind: c.kind || 'expense',
      isArchived: false,
      isSystem: Boolean(c.isSystem),
      sortOrder: c.isSystem ? 99000 + index : base,
    }, { isNew: true }));

    (c.children || []).forEach((child, childIndex) => {
      records.push(stamp({
        id: uid(),
        name: child.name,
        parentId: id,
        icon: child.icon || '•',
        colour: c.colour || '#6B6459',
        kind: c.kind || 'expense',
        isArchived: false,
        isSystem: false,
        sortOrder: base + childIndex + 1,
      }, { isNew: true }));
    });
  });

  await putMany(STORES.categories, records);
  return records.length;
}

/**
 * Open the database, seed on first run, apply data migrations.
 * Safe to call more than once.
 * @returns {Promise<{settings:object, firstRun:boolean}>}
 */
export async function init({ force = false } = {}) {
  await openDB();

  const existingCats = await count(STORES.categories);
  const firstRun = existingCats === 0;
  if (firstRun || force) await seedCategories();

  // Guarantee the system categories exist even on an older database.
  for (const sys of SEED_CATEGORIES.filter((c) => c.isSystem)) {
    if (!(await get(STORES.categories, sys.id))) {
      await put(STORES.categories, stamp({
        id: sys.id, name: sys.name, parentId: null, icon: sys.icon,
        colour: sys.colour, kind: sys.kind, isArchived: false, isSystem: true,
      }, { isNew: true }));
    }
  }

  const s = await settings.get();
  const version = await runDataMigrations(s);
  const next = version !== s.schemaVersion ? await settings.patch({ schemaVersion: version }) : s;

  return { settings: next, firstRun };
}

export { closeDB };
