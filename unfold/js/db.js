/**
 * db.js — the only module that talks to IndexedDB directly.
 *
 * Everything above this layer goes through repo.js. If you find a raw
 * `indexedDB` call anywhere else in the app, that is a bug.
 *
 * Object stores
 * ─────────────
 *  settings        key: 'key'            one record, key = 'app'
 *  paymentMethods  key: 'id'
 *  categories      key: 'id'             idx: parentId, kind
 *  transactions    key: 'id'             idx: date, categoryId, paymentMethodId,
 *                                             transferGroupId, recurringRuleId,
 *                                             linkedTransactionId
 *  budgets         key: 'id'             idx: month (unique)
 *  recurringRules  key: 'id'
 *  merchants       key: 'nameLower'      autocomplete index (a deliberate cache,
 *                                        rebuildable from transactions)
 *
 * Migrations
 * ──────────
 * `DB_VERSION` drives the IndexedDB upgrade path (structure: stores/indexes).
 * `settings.schemaVersion` drives data migrations (shape of records), run by
 * `runDataMigrations` after open. Both are append-only: add a new step, never
 * edit an old one, and never silently drop fields.
 */

import { DB_NAME, DB_VERSION, SCHEMA_VERSION } from './constants.js';

export const STORES = {
  settings: 'settings',
  paymentMethods: 'paymentMethods',
  categories: 'categories',
  transactions: 'transactions',
  budgets: 'budgets',
  recurringRules: 'recurringRules',
  merchants: 'merchants',
};

/** Stores included in export/import, in write order. */
export const DATA_STORES = [
  STORES.paymentMethods,
  STORES.categories,
  STORES.transactions,
  STORES.budgets,
  STORES.recurringRules,
];

let dbPromise = null;

/** Wrap an IDBRequest as a promise. */
export function req(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Wrap an IDBTransaction completion as a promise. */
export function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

/* ------------------------------------------------------- schema upgrade */

function upgrade(db, oldVersion) {
  // v1 — initial schema.
  if (oldVersion < 1) {
    db.createObjectStore(STORES.settings, { keyPath: 'key' });

    db.createObjectStore(STORES.paymentMethods, { keyPath: 'id' });

    const cats = db.createObjectStore(STORES.categories, { keyPath: 'id' });
    cats.createIndex('parentId', 'parentId');
    cats.createIndex('kind', 'kind');

    const txns = db.createObjectStore(STORES.transactions, { keyPath: 'id' });
    txns.createIndex('date', 'date');
    txns.createIndex('categoryId', 'categoryId');
    txns.createIndex('paymentMethodId', 'paymentMethodId');
    txns.createIndex('transferGroupId', 'transferGroupId');
    txns.createIndex('recurringRuleId', 'recurringRuleId');
    txns.createIndex('linkedTransactionId', 'linkedTransactionId');

    const budgets = db.createObjectStore(STORES.budgets, { keyPath: 'id' });
    budgets.createIndex('month', 'month', { unique: true });

    db.createObjectStore(STORES.recurringRules, { keyPath: 'id' });

    const merchants = db.createObjectStore(STORES.merchants, { keyPath: 'nameLower' });
    merchants.createIndex('count', 'count');
  }

  // Future structural changes go here as `if (oldVersion < 2) { ... }`.
}

/** Open (and if needed create/upgrade) the database. Idempotent. */
export function openDB() {
  if (dbPromise) return dbPromise;

  if (typeof indexedDB === 'undefined') {
    dbPromise = Promise.reject(new Error('IndexedDB is not available in this browser.'));
    return dbPromise;
  }

  dbPromise = new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, DB_VERSION);
    open.onupgradeneeded = (e) => upgrade(open.result, e.oldVersion);
    open.onsuccess = () => {
      const db = open.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error('Database upgrade blocked — close other tabs of Unfold and retry.'));
  });

  return dbPromise;
}

/* ------------------------------------------------------------- helpers */

/**
 * Run `fn(tx)` inside one transaction and resolve with its return value once
 * the transaction commits. All multi-store writes use this so a failure
 * leaves nothing half-applied.
 */
export async function withTx(storeNames, mode, fn) {
  const db = await openDB();
  const names = Array.isArray(storeNames) ? storeNames : [storeNames];
  const tx = db.transaction(names, mode);
  let result;
  try {
    result = await fn(tx);
  } catch (err) {
    try { tx.abort(); } catch { /* already finished */ }
    throw err;
  }
  await txDone(tx);
  return result;
}

export async function get(store, key) {
  const db = await openDB();
  return req(db.transaction(store, 'readonly').objectStore(store).get(key));
}

export async function getAll(store) {
  const db = await openDB();
  return req(db.transaction(store, 'readonly').objectStore(store).getAll());
}

export async function count(store) {
  const db = await openDB();
  return req(db.transaction(store, 'readonly').objectStore(store).count());
}

export async function put(store, value) {
  await withTx(store, 'readwrite', (tx) => req(tx.objectStore(store).put(value)));
  return value;
}

export async function putMany(store, values) {
  await withTx(store, 'readwrite', async (tx) => {
    const os = tx.objectStore(store);
    for (const v of values) os.put(v);
  });
  return values.length;
}

export async function remove(store, key) {
  await withTx(store, 'readwrite', (tx) => req(tx.objectStore(store).delete(key)));
}

export async function clearStore(store) {
  await withTx(store, 'readwrite', (tx) => req(tx.objectStore(store).clear()));
}

/** Everything in an index range, e.g. all transactions in a month. */
export async function getAllByIndex(store, indexName, range) {
  const db = await openDB();
  const idx = db.transaction(store, 'readonly').objectStore(store).index(indexName);
  return req(idx.getAll(range));
}

/**
 * Walk an index with a cursor, calling `visit(value)` per record.
 * Return `false` from `visit` to stop early — this is what keeps the
 * transaction list fast at 10,000+ records: we never load them all.
 *
 * @param {string} store
 * @param {string|null} indexName  null to walk the primary key
 * @param {IDBKeyRange|null} range
 * @param {'next'|'prev'} direction
 * @param {(value:any, primaryKey:any)=>boolean|void} visit
 */
export async function walk(store, indexName, range, direction, visit) {
  const db = await openDB();
  const os = db.transaction(store, 'readonly').objectStore(store);
  const source = indexName ? os.index(indexName) : os;
  return new Promise((resolve, reject) => {
    const request = source.openCursor(range, direction);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return resolve();
      let keepGoing;
      try {
        keepGoing = visit(cursor.value, cursor.primaryKey);
      } catch (err) {
        return reject(err);
      }
      if (keepGoing === false) return resolve();
      cursor.continue();
    };
    request.onerror = () => reject(request.error);
  });
}

/* --------------------------------------------------- data migrations */

/**
 * Record-shape migrations, keyed by the schemaVersion they upgrade *to*.
 * Each receives a helper object and must be idempotent-safe.
 *
 * Example for a future change:
 *   2: async ({ allOf, saveAll }) => {
 *        const txns = await allOf(STORES.transactions);
 *        saveAll(STORES.transactions, txns.map(t => ({ tags: [], ...t })));
 *      }
 */
export const DATA_MIGRATIONS = {};

/**
 * Apply any outstanding data migrations and return the resulting version.
 * Never drops unknown fields: migrations spread the existing record.
 */
export async function runDataMigrations(settings) {
  let from = Number(settings.schemaVersion || 1);
  if (from >= SCHEMA_VERSION) return from;

  for (let v = from + 1; v <= SCHEMA_VERSION; v++) {
    const step = DATA_MIGRATIONS[v];
    if (!step) continue;
    const writes = [];
    await step({
      allOf: getAll,
      saveAll: (store, values) => writes.push([store, values]),
    });
    for (const [store, values] of writes) await putMany(store, values);
  }
  return SCHEMA_VERSION;
}

/** Close the connection and forget it — used by reset-all and import. */
export async function closeDB() {
  if (!dbPromise) return;
  try {
    const db = await dbPromise;
    db.close();
  } catch { /* already gone */ }
  dbPromise = null;
}

/** Delete the whole database. Caller must have confirmed with the user. */
export async function deleteDatabase() {
  await closeDB();
  return new Promise((resolve, reject) => {
    const r = indexedDB.deleteDatabase(DB_NAME);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
    r.onblocked = () => resolve(); // other tabs hold it; it will go on close
  });
}

/** Rough storage usage, where the browser exposes it. */
export async function storageEstimate() {
  if (!navigator.storage || !navigator.storage.estimate) return null;
  try {
    const { usage, quota } = await navigator.storage.estimate();
    return { usage, quota };
  } catch {
    return null;
  }
}

/** Ask the browser to make storage persistent (best effort; iOS may decline). */
export async function requestPersistence() {
  if (!navigator.storage || !navigator.storage.persist) return null;
  try {
    return await navigator.storage.persist();
  } catch {
    return null;
  }
}
