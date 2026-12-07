/**
 * budget.js — all money and budget arithmetic, as pure functions.
 *
 * Nothing in here touches the DOM or IndexedDB. Everything takes plain data
 * and returns numbers, so it can be unit-tested in node (see tests/run.mjs).
 *
 * ── What counts against a budget ───────────────────────────────────────────
 * A transaction contributes to a category's "actual" when ALL of:
 *   1. direction === 'debit'
 *   2. excludeFromBudget !== true
 *   3. it is not a transfer leg (no transferGroupId, category !== Transfer)
 *   4. its date falls inside the budget month's bounds
 * When `splits` is present, each split lands in its own category instead of
 * the parent category.
 *
 * A credit (income) never reduces a category actual EXCEPT when it carries
 * `linkedTransactionId` pointing at a debit — a reimbursement netted off the
 * original expense. Such a credit is not counted as income either, so the
 * money is never counted twice.
 */

import { sum, percentOf, dividePaise } from './money.js';
import { CAT_TRANSFER } from './constants.js';
import { monthBounds, monthProgress, lastNMonths } from './dates.js';

/* ---------------------------------------------------------- predicates */

/** Is this transaction one leg of a transfer between the user's own methods? */
export function isTransfer(t) {
  return Boolean(t.transferGroupId) || t.categoryId === CAT_TRANSFER;
}

/** Does this debit count towards spending and budgets? */
export function countsAsSpending(t) {
  return t.direction === 'debit' && t.excludeFromBudget !== true && !isTransfer(t);
}

/** Does this credit count towards income? (linked reimbursements do not) */
export function countsAsIncome(t) {
  return t.direction === 'credit'
    && t.excludeFromBudget !== true
    && !isTransfer(t)
    && !t.linkedTransactionId;
}

/** A credit that nets off a specific expense rather than being income. */
export function isNettingCredit(t) {
  return t.direction === 'credit' && !isTransfer(t) && Boolean(t.linkedTransactionId);
}

/** Validate that splits, if present, sum exactly to the parent amount. */
export function splitsAreValid(t) {
  if (!t.splits || t.splits.length === 0) return true;
  return sum(t.splits.map((s) => s.amount)) === Math.trunc(t.amount);
}

/**
 * Expand a transaction into [{categoryId, amount}] contributions.
 * Splits win over the parent category. Returns [] for anything that is not
 * budget-relevant spending.
 */
export function spendingContributions(t) {
  if (!countsAsSpending(t)) return [];
  if (t.splits && t.splits.length > 0) {
    return t.splits.map((s) => ({ categoryId: s.categoryId, amount: Math.trunc(s.amount) }));
  }
  return [{ categoryId: t.categoryId, amount: Math.trunc(t.amount) }];
}

/* ------------------------------------------------------------- actuals */

/**
 * Sum spending per category for a list of transactions already narrowed to
 * the period of interest.
 *
 * Linked reimbursement credits are subtracted from the category of the
 * expense they point at, so a ₹2,000 expense with a ₹2,000 reimbursement
 * nets to ₹0 rather than showing ₹2,000 spent and ₹2,000 earned.
 *
 * @param {object[]} transactions
 * @returns {Map<string, number>} categoryId -> paise
 */
export function categoryActuals(transactions) {
  const byId = new Map();
  const add = (categoryId, amount) => {
    byId.set(categoryId, (byId.get(categoryId) || 0) + amount);
  };

  const spendingById = new Map();
  for (const t of transactions) {
    if (countsAsSpending(t)) spendingById.set(t.id, t);
    for (const c of spendingContributions(t)) add(c.categoryId, c.amount);
  }

  // Net off linked reimbursements against the expense they refer to.
  for (const t of transactions) {
    if (!isNettingCredit(t)) continue;
    const target = spendingById.get(t.linkedTransactionId);
    if (!target) continue; // expense is outside this period — leave it alone
    const contributions = spendingContributions(target);
    let remaining = Math.trunc(t.amount);
    // Apply against the target's own category/splits, largest first, never
    // pushing any single category below zero.
    for (const c of [...contributions].sort((a, b) => b.amount - a.amount)) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, c.amount);
      add(c.categoryId, -take);
      remaining -= take;
    }
  }

  return byId;
}

/** Total spending (all categories) for a narrowed transaction list. */
export function totalSpending(transactions) {
  let total = 0;
  for (const [, v] of categoryActuals(transactions)) total += v;
  return total;
}

/** Total income for a narrowed transaction list. */
export function totalIncome(transactions) {
  return sum(transactions.filter(countsAsIncome).map((t) => t.amount));
}

/* ----------------------------------------------------- budget roll-up */

/**
 * Build the full month view: overall figures plus one row per allocated
 * category (and one row per category that was spent on without an allocation).
 *
 * @param {object} args
 * @param {object[]} args.transactions  transactions inside the month bounds
 * @param {object|null} args.budget     the budgets record for this month
 * @param {Map<string,object>} args.categoriesById
 * @param {Map<string,number>} [args.carryIn]  categoryId -> paise carried in
 * @returns {object}
 */
export function monthSummary({ transactions, budget, categoriesById, carryIn = new Map() }) {
  const actuals = categoryActuals(transactions);
  const allocations = (budget && budget.allocations) || [];

  const expectedIncome = Math.trunc((budget && budget.expectedIncome) || 0);
  const savingsTarget = Math.trunc((budget && budget.savingsTarget) || 0);

  const allocById = new Map();
  for (const a of allocations) {
    if (!a || !a.categoryId) continue;
    allocById.set(a.categoryId, {
      amount: Math.trunc(a.amount || 0),
      carryOver: Boolean(a.carryOver),
    });
  }

  // Every category that has either an allocation or spending gets a row.
  const ids = new Set([...allocById.keys(), ...actuals.keys()]);

  const rows = [];
  for (const categoryId of ids) {
    const cat = categoriesById.get(categoryId);
    if (cat && cat.kind === 'income') continue; // income categories are not envelopes

    const alloc = allocById.get(categoryId);
    const base = alloc ? alloc.amount : 0;
    const carry = alloc && alloc.carryOver ? Math.max(0, Math.trunc(carryIn.get(categoryId) || 0)) : 0;
    const budgeted = base + carry;
    const actual = Math.trunc(actuals.get(categoryId) || 0);
    const difference = budgeted - actual;

    rows.push({
      categoryId,
      name: cat ? cat.name : 'Deleted category',
      icon: cat ? cat.icon : '•',
      colour: cat ? cat.colour : '#6B6459',
      parentId: cat ? cat.parentId : null,
      allocated: base,
      carryIn: carry,
      budgeted,
      actual,
      difference,
      pctUsed: percentOf(actual, budgeted),
      hasBudget: Boolean(alloc),
      carryOver: Boolean(alloc && alloc.carryOver),
      state: envelopeState(budgeted, actual, Boolean(alloc)),
    });
  }

  rows.sort((a, b) => {
    if (a.hasBudget !== b.hasBudget) return a.hasBudget ? -1 : 1;
    if (b.actual !== a.actual) return b.actual - a.actual;
    return a.name.localeCompare(b.name);
  });

  const totalAllocated = sum(allocations.map((a) => Math.trunc((a && a.amount) || 0))) + savingsTarget;
  const totalCarryIn = sum(rows.map((r) => r.carryIn));
  const totalBudgeted = sum(rows.map((r) => r.budgeted));
  const totalActual = sum(rows.map((r) => r.actual));
  const incomeActual = totalIncome(transactions);

  return {
    expectedIncome,
    savingsTarget,
    totalAllocated,
    unallocated: expectedIncome - totalAllocated,
    totalCarryIn,
    totalBudgeted,
    totalActual,
    difference: totalBudgeted - totalActual,
    pctUsed: percentOf(totalActual, totalBudgeted),
    incomeActual,
    incomeDifference: incomeActual - expectedIncome,
    netSaved: incomeActual - totalActual,
    rows,
    hasBudget: Boolean(budget) && (allocations.length > 0 || expectedIncome > 0),
  };
}

/**
 * Envelope state. Never conveyed by colour alone — the UI pairs each state
 * with the label returned by `envelopeStateLabel`.
 * @returns {'none'|'ok'|'watch'|'warn'|'over'}
 */
export function envelopeState(budgeted, actual, hasBudget = true) {
  if (!hasBudget || budgeted <= 0) return actual > 0 ? 'none' : 'none';
  const pct = (actual * 100) / budgeted;
  if (pct > 100) return 'over';
  if (pct >= 90) return 'warn';
  if (pct >= 70) return 'watch';
  return 'ok';
}

export function envelopeStateLabel(state) {
  switch (state) {
    case 'over': return 'Over budget';
    case 'warn': return 'Almost used up';
    case 'watch': return 'On track';
    case 'ok': return 'Comfortable';
    default: return 'No budget set';
  }
}

/**
 * Unspent remainder per category for a month — the input to next month's
 * carry-over. Only positive remainders carry; an overspend does not create a
 * debt against next month.
 *
 * @returns {Map<string, number>} categoryId -> paise remaining (>= 0)
 */
export function carryOverFrom({ transactions, budget, categoriesById }) {
  const out = new Map();
  if (!budget) return out;
  const summary = monthSummary({ transactions, budget, categoriesById });
  for (const row of summary.rows) {
    if (!row.hasBudget) continue;
    if (row.difference > 0) out.set(row.categoryId, row.difference);
  }
  return out;
}

/* ---------------------------------------------------------- burn rate */

/**
 * Daily burn rate vs safe-to-spend.
 *
 * avgPerDay  = spent so far / days elapsed
 * safePerDay = remaining budget / days left
 * If safePerDay < avgPerDay the user is on course to overspend.
 *
 * @returns {object}
 */
export function burnRate({ monthKey, monthStartDay = 1, today, totalBudgeted, totalActual }) {
  const { daysTotal, daysElapsed, daysLeft, inProgress } = monthProgress(monthKey, monthStartDay, today);
  const remaining = Math.trunc(totalBudgeted) - Math.trunc(totalActual);

  const avgPerDay = daysElapsed > 0 ? dividePaise(totalActual, daysElapsed) : 0;
  const safePerDay = daysLeft > 0 ? dividePaise(Math.max(0, remaining), daysLeft) : 0;
  const projected = daysElapsed > 0 ? avgPerDay * daysTotal : 0;

  return {
    daysTotal,
    daysElapsed,
    daysLeft,
    inProgress,
    remaining,
    avgPerDay,
    safePerDay,
    projected,
    projectedOver: totalBudgeted > 0 ? projected - totalBudgeted : 0,
    onTrack: totalBudgeted <= 0 ? null : (daysLeft === 0 ? remaining >= 0 : safePerDay >= avgPerDay),
  };
}

/* ------------------------------------------------------------ insights */

/**
 * Spending per payment method for a narrowed transaction list.
 * Splits do not affect this — a transaction is paid by exactly one method.
 * @returns {{paymentMethodId:string, amount:number}[]} sorted descending
 */
export function paymentMethodSplit(transactions) {
  const map = new Map();
  for (const t of transactions) {
    if (!countsAsSpending(t)) continue;
    map.set(t.paymentMethodId, (map.get(t.paymentMethodId) || 0) + Math.trunc(t.amount));
  }
  return [...map.entries()]
    .map(([paymentMethodId, amount]) => ({ paymentMethodId, amount }))
    .sort((a, b) => b.amount - a.amount);
}

/**
 * Most-used merchants for a narrowed transaction list.
 * @returns {{merchant:string, amount:number, count:number}[]}
 */
export function topMerchants(transactions, limit = 8) {
  const map = new Map();
  for (const t of transactions) {
    if (!countsAsSpending(t)) continue;
    const name = (t.merchant || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const cur = map.get(key) || { merchant: name, amount: 0, count: 0 };
    cur.amount += Math.trunc(t.amount);
    cur.count += 1;
    map.set(key, cur);
  }
  return [...map.values()].sort((a, b) => b.amount - a.amount).slice(0, limit);
}

/**
 * Month-on-month totals.
 * @param {object} args
 * @param {string} args.endMonthKey
 * @param {number} args.count  how many months, inclusive of endMonthKey
 * @param {(monthKey:string)=>object[]} args.getTransactions
 * @returns {{monthKey:string, spent:number, income:number}[]} oldest first
 */
export function monthTrend({ endMonthKey, count, getTransactions }) {
  return lastNMonths(endMonthKey, count).map((monthKey) => {
    const txns = getTransactions(monthKey) || [];
    return { monthKey, spent: totalSpending(txns), income: totalIncome(txns) };
  });
}

/**
 * Credit-card outstanding: unpaid debits minus payments made to the card.
 *
 * Purchases on the card are debits with paymentMethodId === cardId.
 * A bill payment is a transfer leg landing *on* the card, i.e. a credit with
 * paymentMethodId === cardId and a transferGroupId. Refunds credited to the
 * card also reduce the outstanding.
 *
 * @returns {{outstanding:number, purchases:number, payments:number}}
 */
export function creditCardOutstanding(transactions, cardId) {
  let purchases = 0;
  let payments = 0;
  for (const t of transactions) {
    if (t.paymentMethodId !== cardId) continue;
    if (t.direction === 'debit') purchases += Math.trunc(t.amount);
    else payments += Math.trunc(t.amount);
  }
  return { outstanding: purchases - payments, purchases, payments };
}

/**
 * Running balance for a balance-tracking payment method.
 * openingBalance + credits in − debits out.
 */
export function methodBalance(transactions, method) {
  let balance = Math.trunc(method.openingBalance || 0);
  for (const t of transactions) {
    if (t.paymentMethodId !== method.id) continue;
    balance += t.direction === 'credit' ? Math.trunc(t.amount) : -Math.trunc(t.amount);
  }
  return balance;
}

/** Convenience: narrow a transaction list to a budget month. */
export function withinMonth(transactions, monthKey, monthStartDay = 1) {
  const { from, to } = monthBounds(monthKey, monthStartDay);
  return transactions.filter((t) => t.date >= from && t.date <= to);
}
