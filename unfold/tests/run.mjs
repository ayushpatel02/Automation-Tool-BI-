/**
 * tests/run.mjs — unit tests for the pure money / date / budget logic.
 *
 * Run with:  node tests/run.mjs
 *
 * These modules deliberately have no DOM or IndexedDB dependency, which is
 * what makes this possible. The acceptance criteria that concern arithmetic
 * (exact paise, transfers not counted, splits summing, actuals matching a
 * manual calculation) are checked here rather than by eyeballing the UI.
 */

import assert from 'node:assert/strict';

import {
  parseAmountToPaise, formatPaise, formatPaiseCompact, groupIndian,
  percentOf, dividePaise, sum, MoneyParseError,
} from '../js/money.js';
import {
  todayISO, formatDMY, monthBounds, monthKeyForDate, addMonths, addDays,
  daysInCalendarMonth, lastNMonths, monthProgress, isValidISO, formatMonthShort,
  daysBetween,
} from '../js/dates.js';
import {
  categoryActuals, totalSpending, totalIncome, monthSummary, burnRate,
  paymentMethodSplit, topMerchants, creditCardOutstanding, methodBalance,
  envelopeState, carryOverFrom, isTransfer, countsAsSpending, splitsAreValid,
  withinMonth, monthTrend,
} from '../js/budget.js';
import { dueDatesFor, data as repoData } from '../js/repo.js';
import { CAT_TRANSFER, CAT_UNCATEGORISED, SCHEMA_VERSION } from '../js/constants.js';

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    process.stdout.write(`  ✓ ${name}\n`);
  } catch (err) {
    failed += 1;
    failures.push({ name, err });
    process.stdout.write(`  ✗ ${name}\n      ${err.message.split('\n')[0]}\n`);
  }
}

function group(title) { process.stdout.write(`\n${title}\n`); }

/* ══════════════════════════════════════════════════════════════════ money */

group('money — parsing');

test('parses plain rupees', () => assert.equal(parseAmountToPaise('1250'), 125000));
test('parses one decimal place', () => assert.equal(parseAmountToPaise('1250.5'), 125050));
test('parses two decimal places', () => assert.equal(parseAmountToPaise('1250.50'), 125050));
test('parses with commas and symbol', () => assert.equal(parseAmountToPaise('₹ 1,250.50'), 125050));
test('parses one paisa', () => assert.equal(parseAmountToPaise('0.01'), 1));
test('parses a leading-dot amount', () => assert.equal(parseAmountToPaise('.5'), 50));
test('parses a trailing-dot amount', () => assert.equal(parseAmountToPaise('1250.'), 125000));
test('parses a large amount exactly', () => assert.equal(parseAmountToPaise('12,34,567.89'), 123456789));
test('parses negatives', () => assert.equal(parseAmountToPaise('-5.25'), -525));
test('rejects empty input', () => assert.throws(() => parseAmountToPaise(''), MoneyParseError));
test('rejects letters', () => assert.throws(() => parseAmountToPaise('abc'), MoneyParseError));
test('rejects 3 decimal places', () => assert.throws(() => parseAmountToPaise('1.234'), MoneyParseError));
test('rejects two dots', () => assert.throws(() => parseAmountToPaise('1.2.3'), MoneyParseError));

test('no float drift across 10,000 one-paisa parses', () => {
  let total = 0;
  for (let i = 0; i < 10000; i++) total += parseAmountToPaise('0.01');
  assert.equal(total, 10000);           // exactly ₹100.00
  assert.equal(formatPaise(total), '₹100.00');
});

test('0.1 + 0.2 is exact in paise', () => {
  const t = parseAmountToPaise('0.10') + parseAmountToPaise('0.20');
  assert.equal(t, 30);
  assert.equal(formatPaise(t), '₹0.30');
});

group('money — Indian digit grouping and formatting');

test('groups 3 digits', () => assert.equal(groupIndian('123'), '123'));
test('groups 4 digits', () => assert.equal(groupIndian('1234'), '1,234'));
test('groups 5 digits', () => assert.equal(groupIndian('12345'), '12,345'));
test('groups 6 digits', () => assert.equal(groupIndian('123456'), '1,23,456'));
test('groups 7 digits', () => assert.equal(groupIndian('1234567'), '12,34,567'));
test('groups 9 digits', () => assert.equal(groupIndian('123456789'), '12,34,56,789'));

test('formats ₹1,25,000.00', () => assert.equal(formatPaise(12500000), '₹1,25,000.00'));
test('formats ₹12,34,567.89', () => assert.equal(formatPaise(123456789), '₹12,34,567.89'));
test('formats ₹0.01', () => assert.equal(formatPaise(1), '₹0.01'));
test('formats ₹0.00', () => assert.equal(formatPaise(0), '₹0.00'));
test('formats negative', () => assert.equal(formatPaise(-525), '-₹5.25'));
test('formats with forced sign', () => assert.equal(formatPaise(525, { sign: 'always' }), '+₹5.25'));
test('formats without decimals', () => assert.equal(formatPaise(12500000, { decimals: false }), '₹1,25,000'));
test('never renders a real amount as ₹0', () => {
  // Compact lists hide the paise, but an amount under a rupee IS its paise:
  // showing "₹0" for a ₹0.01 chai would be a lie.
  assert.equal(formatPaise(1, { decimals: false }), '₹0.01');
  assert.equal(formatPaise(99, { decimals: false }), '₹0.99');
  assert.equal(formatPaise(-1, { decimals: false }), '-₹0.01');
  assert.equal(formatPaise(0, { decimals: false }), '₹0');       // a true zero still reads ₹0
  assert.equal(formatPaise(100, { decimals: false }), '₹1');
});
test('never produces NaN for junk input', () => {
  assert.equal(formatPaise(undefined), '₹0.00');
  assert.equal(formatPaise(null), '₹0.00');
  assert.equal(formatPaise(NaN), '₹0.00');
  assert.ok(!formatPaise(NaN).includes('NaN'));
});

test('round-trips every awkward amount', () => {
  for (const s of ['0.01', '0.99', '1', '9.99', '99999.99', '12,34,567.89', '1,00,00,000.00']) {
    const paise = parseAmountToPaise(s);
    const back = formatPaise(paise, { symbol: false }).replace(/,/g, '');
    assert.equal(parseAmountToPaise(back), paise, `round trip failed for ${s}`);
  }
});

test('compact formatting', () => {
  assert.equal(formatPaiseCompact(82000), '₹820');
  assert.equal(formatPaiseCompact(4530000), '₹45.3k');
  assert.equal(formatPaiseCompact(12000000), '₹1.2L');
  assert.equal(formatPaiseCompact(150000000), '₹15L');
});

group('money — explicit rounding');

test('percentOf rounds', () => {
  assert.equal(percentOf(5000, 10000), 50);
  assert.equal(percentOf(3333, 10000), 33);
  assert.equal(percentOf(12000, 10000), 120);
});
test('percentOf returns null on zero budget (never Infinity)', () => {
  assert.equal(percentOf(500, 0), null);
});
test('dividePaise rounds to whole paise', () => {
  assert.equal(dividePaise(1000, 3), 333);
  assert.equal(dividePaise(0, 3), 0);
  assert.equal(dividePaise(100, 0), 0);
});
test('sum ignores null/undefined', () => assert.equal(sum([100, null, undefined, 50]), 150));

/* ══════════════════════════════════════════════════════════════════ dates */

group('dates');

test('todayISO shape', () => assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(todayISO())));
test('formats DD/MM/YYYY', () => assert.equal(formatDMY('2026-03-07'), '07/03/2026'));
test('validates dates', () => {
  assert.equal(isValidISO('2026-02-29'), false); // 2026 is not a leap year
  assert.equal(isValidISO('2024-02-29'), true);
  assert.equal(isValidISO('2026-13-01'), false);
  assert.equal(isValidISO('nonsense'), false);
});

test('calendar month bounds (monthStartDay = 1)', () => {
  assert.deepEqual(monthBounds('2026-03', 1), { from: '2026-03-01', to: '2026-03-31', days: 31 });
  assert.deepEqual(monthBounds('2026-02', 1), { from: '2026-02-01', to: '2026-02-28', days: 28 });
  assert.deepEqual(monthBounds('2024-02', 1), { from: '2024-02-01', to: '2024-02-29', days: 29 });
});

test('salary-cycle month bounds (monthStartDay = 28)', () => {
  assert.deepEqual(monthBounds('2026-03', 28), { from: '2026-02-28', to: '2026-03-27', days: 28 });
});

test('a date maps to the right budget month', () => {
  assert.equal(monthKeyForDate('2026-03-15', 1), '2026-03');
  assert.equal(monthKeyForDate('2026-03-27', 28), '2026-03');
  assert.equal(monthKeyForDate('2026-03-28', 28), '2026-04');
});

test('addMonths crosses years both ways', () => {
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2026-01', -1), '2025-12');
  assert.equal(addMonths('2026-06', -18), '2024-12');
});

test('addDays crosses month and year', () => {
  assert.equal(addDays('2026-03-31', 1), '2026-04-01');
  assert.equal(addDays('2026-01-01', -1), '2025-12-31');
});

test('daysBetween', () => assert.equal(daysBetween('2026-03-01', '2026-03-31'), 30));
test('daysInCalendarMonth', () => {
  assert.equal(daysInCalendarMonth('2026-02'), 28);
  assert.equal(daysInCalendarMonth('2026-12'), 31);
});
test('lastNMonths is oldest-first', () => {
  assert.deepEqual(lastNMonths('2026-03', 3), ['2026-01', '2026-02', '2026-03']);
});
test('formatMonthShort', () => assert.equal(formatMonthShort('2026-03'), 'Mar 26'));

test('monthProgress mid-month, past and future', () => {
  assert.deepEqual(monthProgress('2026-03', 1, '2026-03-10'),
    { daysTotal: 31, daysElapsed: 10, daysLeft: 21, inProgress: true });
  assert.deepEqual(monthProgress('2026-03', 1, '2026-05-01'),
    { daysTotal: 31, daysElapsed: 31, daysLeft: 0, inProgress: false });
  assert.deepEqual(monthProgress('2026-03', 1, '2026-01-01'),
    { daysTotal: 31, daysElapsed: 0, daysLeft: 31, inProgress: false });
});

/* ══════════════════════════════════════════════════════════════ fixtures */

const CAT = {
  food: 'c-food', rent: 'c-rent', travel: 'c-travel', groceries: 'c-groceries',
  salary: 'c-salary', reimb: 'c-reimb',
};
const M = { bank: 'm-bank', card: 'm-card', cash: 'm-cash' };

const categoriesById = new Map([
  [CAT.food, { id: CAT.food, name: 'Food & Dining', kind: 'expense', icon: '🍽️', colour: '#B9542E', parentId: null }],
  [CAT.rent, { id: CAT.rent, name: 'Rent', kind: 'expense', icon: '🏠', colour: '#3A6EA5', parentId: null }],
  [CAT.travel, { id: CAT.travel, name: 'Travel', kind: 'expense', icon: '✈️', colour: '#2E7D6B', parentId: null }],
  [CAT.groceries, { id: CAT.groceries, name: 'Groceries', kind: 'expense', icon: '🧺', colour: '#5F7A2E', parentId: null }],
  [CAT.salary, { id: CAT.salary, name: 'Salary', kind: 'income', icon: '💼', colour: '#1F6F54', parentId: null }],
  [CAT.reimb, { id: CAT.reimb, name: 'Reimbursement', kind: 'income', icon: '↩️', colour: '#36707F', parentId: null }],
  [CAT_TRANSFER, { id: CAT_TRANSFER, name: 'Transfer', kind: 'expense', icon: '⇄', colour: '#6B6459', parentId: null }],
  [CAT_UNCATEGORISED, { id: CAT_UNCATEGORISED, name: 'Uncategorised', kind: 'expense', icon: '•', colour: '#6B6459', parentId: null }],
]);

let seq = 0;
function txn(partial) {
  seq += 1;
  return {
    id: `t${seq}`,
    date: '2026-03-10',
    amount: 10000,
    direction: 'debit',
    paymentMethodId: M.bank,
    categoryId: CAT.food,
    merchant: null,
    note: null,
    tags: [],
    splits: null,
    excludeFromBudget: false,
    transferGroupId: null,
    linkedTransactionId: null,
    recurringRuleId: null,
    ...partial,
  };
}

/* ═════════════════════════════════════════════════════════════ actuals */

group('budget — what counts as spending');

test('a plain debit counts', () => assert.equal(countsAsSpending(txn({})), true));
test('a credit does not count as spending', () => assert.equal(countsAsSpending(txn({ direction: 'credit' })), false));
test('an excluded debit does not count', () => assert.equal(countsAsSpending(txn({ excludeFromBudget: true })), false));
test('a transfer leg does not count', () => {
  assert.equal(countsAsSpending(txn({ transferGroupId: 'g1', categoryId: CAT_TRANSFER })), false);
  assert.equal(isTransfer(txn({ categoryId: CAT_TRANSFER })), true);
});

test('splits must sum to the parent amount', () => {
  assert.equal(splitsAreValid(txn({ amount: 100000, splits: [{ categoryId: CAT.food, amount: 60000 }, { categoryId: CAT.groceries, amount: 40000 }] })), true);
  assert.equal(splitsAreValid(txn({ amount: 100000, splits: [{ categoryId: CAT.food, amount: 60000 }, { categoryId: CAT.groceries, amount: 30000 }] })), false);
});

group('budget — category actuals');

test('sums debits per category', () => {
  const list = [
    txn({ categoryId: CAT.food, amount: 25050 }),
    txn({ categoryId: CAT.food, amount: 1 }),
    txn({ categoryId: CAT.rent, amount: 3500000 }),
  ];
  const a = categoryActuals(list);
  assert.equal(a.get(CAT.food), 25051);
  assert.equal(a.get(CAT.rent), 3500000);
  assert.equal(totalSpending(list), 3525051);
});

test('a split lands in each of its own categories', () => {
  const list = [txn({
    amount: 123456789,
    categoryId: CAT.food,
    splits: [
      { categoryId: CAT.food, amount: 23456789 },
      { categoryId: CAT.groceries, amount: 100000000 },
    ],
  })];
  const a = categoryActuals(list);
  assert.equal(a.get(CAT.food), 23456789);
  assert.equal(a.get(CAT.groceries), 100000000);
  assert.equal(a.get(CAT.food) + a.get(CAT.groceries), 123456789); // exactly the parent
  assert.equal(totalSpending(list), 123456789);
});

test('a transfer changes neither income nor expense nor any actual', () => {
  const base = [
    txn({ categoryId: CAT.food, amount: 50000 }),
    txn({ categoryId: CAT.salary, direction: 'credit', amount: 9000000 }),
  ];
  const withTransfer = [
    ...base,
    txn({ direction: 'debit', paymentMethodId: M.bank, categoryId: CAT_TRANSFER, transferGroupId: 'g9', amount: 2000000 }),
    txn({ direction: 'credit', paymentMethodId: M.cash, categoryId: CAT_TRANSFER, transferGroupId: 'g9', amount: 2000000 }),
  ];
  assert.equal(totalSpending(withTransfer), totalSpending(base));
  assert.equal(totalIncome(withTransfer), totalIncome(base));
  assert.deepEqual([...categoryActuals(withTransfer)].sort(), [...categoryActuals(base)].sort());
  assert.equal(categoryActuals(withTransfer).get(CAT_TRANSFER), undefined);
});

test('a credit-card bill payment is not an expense', () => {
  const list = [
    // purchase on the card in March
    txn({ date: '2026-03-05', categoryId: CAT.food, paymentMethodId: M.card, amount: 150000 }),
    // paying the bill from the bank in March: a transfer, two legs
    txn({ date: '2026-03-28', direction: 'debit', paymentMethodId: M.bank, categoryId: CAT_TRANSFER, transferGroupId: 'bill1', amount: 150000 }),
    txn({ date: '2026-03-28', direction: 'credit', paymentMethodId: M.card, categoryId: CAT_TRANSFER, transferGroupId: 'bill1', amount: 150000 }),
  ];
  assert.equal(totalSpending(list), 150000);                      // the purchase only
  assert.equal(categoryActuals(list).get(CAT.food), 150000);      // on its transaction date
  assert.equal(creditCardOutstanding(list, M.card).outstanding, 0); // bill settled
});

test('a linked reimbursement nets off the expense and is not income', () => {
  const expense = txn({ id: 'exp1', categoryId: CAT.travel, amount: 500000 });
  const reimb = txn({ categoryId: CAT.reimb, direction: 'credit', amount: 300000, linkedTransactionId: 'exp1' });
  const a = categoryActuals([expense, reimb]);
  assert.equal(a.get(CAT.travel), 200000);        // 5000 − 3000
  assert.equal(totalIncome([expense, reimb]), 0); // not double-counted as income
});

test('an unlinked reimbursement is income and leaves the expense alone', () => {
  const expense = txn({ id: 'exp2', categoryId: CAT.travel, amount: 500000 });
  const reimb = txn({ categoryId: CAT.reimb, direction: 'credit', amount: 300000 });
  assert.equal(categoryActuals([expense, reimb]).get(CAT.travel), 500000);
  assert.equal(totalIncome([expense, reimb]), 300000);
});

/* ════════════════════════════════════════════════════════ month summary */

group('budget — month summary against a hand calculation');

/**
 * Seeded month, worked out by hand:
 *
 * Expected income            ₹1,20,000.00    = 12000000 paise
 * Allocations: Rent            35,000.00     =  3500000
 *              Food             8,000.00     =   800000
 *              Groceries        6,000.00     =   600000
 *              Travel           4,000.00     =   400000
 * Savings target              20,000.00      =  2000000
 * Total allocated             73,000.00      =  7300000
 * Unallocated                 47,000.00      =  4700000
 *
 * Spending in March 2026:
 *   Rent       35,000.00                                  = 3500000
 *   Food        1,250.50 + 0.01 + 450.00                  =  170051
 *   Groceries   2,300.00 + (split 1,000.00)               =  330000
 *   Travel      4,500.00 − 3,000.00 reimbursed            =  150000
 *   Food via split of a ₹1,600.00 bill: 600.00            =   60000
 *   excluded:   9,999.00 (excludeFromBudget) → 0
 *   transfer:  20,000.00 both legs          → 0
 *
 *   Food total      = 170051 + 60000 = 230051   (₹2,300.51)
 *   Groceries total = 230000 + 100000 = 330000  (₹3,300.00)
 *   Travel total    = 450000 − 300000 = 150000  (₹1,500.00)
 *   Rent total      = 3500000                   (₹35,000.00)
 *   Grand total     = 3500000+230051+330000+150000 = 4210051  (₹42,100.51)
 *
 * Income: salary 1,15,000.00 = 11500000; reimbursement is linked, so not income.
 */
const SEED_MONTH = '2026-03';
const seedTxns = [
  txn({ date: '2026-03-01', categoryId: CAT.rent, amount: 3500000, paymentMethodId: M.bank, merchant: 'Landlord' }),
  txn({ date: '2026-03-02', categoryId: CAT.food, amount: 125050, paymentMethodId: M.card, merchant: 'Swiggy' }),
  txn({ date: '2026-03-03', categoryId: CAT.food, amount: 1, paymentMethodId: M.cash, merchant: 'Chaiwala' }),
  txn({ date: '2026-03-04', categoryId: CAT.food, amount: 45000, paymentMethodId: M.card, merchant: 'Swiggy' }),
  txn({ date: '2026-03-05', categoryId: CAT.groceries, amount: 230000, paymentMethodId: M.card, merchant: 'BigBasket' }),
  txn({
    date: '2026-03-06', categoryId: CAT.groceries, amount: 160000, paymentMethodId: M.card, merchant: 'DMart',
    splits: [{ categoryId: CAT.groceries, amount: 100000 }, { categoryId: CAT.food, amount: 60000 }],
  }),
  txn({ id: 'trip1', date: '2026-03-07', categoryId: CAT.travel, amount: 450000, paymentMethodId: M.card, merchant: 'IRCTC' }),
  txn({ date: '2026-03-20', categoryId: CAT.reimb, direction: 'credit', amount: 300000, paymentMethodId: M.bank, linkedTransactionId: 'trip1' }),
  txn({ date: '2026-03-08', categoryId: CAT.food, amount: 999900, paymentMethodId: M.card, excludeFromBudget: true, note: 'company dinner, reimbursed separately' }),
  txn({ date: '2026-03-09', direction: 'debit', paymentMethodId: M.bank, categoryId: CAT_TRANSFER, transferGroupId: 'gg', amount: 2000000 }),
  txn({ date: '2026-03-09', direction: 'credit', paymentMethodId: M.cash, categoryId: CAT_TRANSFER, transferGroupId: 'gg', amount: 2000000 }),
  txn({ date: '2026-03-01', categoryId: CAT.salary, direction: 'credit', amount: 11500000, paymentMethodId: M.bank, merchant: 'Acme Corp' }),
  // Outside the month — must not leak in.
  txn({ date: '2026-02-28', categoryId: CAT.food, amount: 777700, paymentMethodId: M.card }),
  txn({ date: '2026-04-01', categoryId: CAT.food, amount: 888800, paymentMethodId: M.card }),
];

const seedBudget = {
  id: 'b1',
  month: SEED_MONTH,
  expectedIncome: 12000000,
  savingsTarget: 2000000,
  allocations: [
    { categoryId: CAT.rent, amount: 3500000, carryOver: false },
    { categoryId: CAT.food, amount: 800000, carryOver: false },
    { categoryId: CAT.groceries, amount: 600000, carryOver: false },
    { categoryId: CAT.travel, amount: 400000, carryOver: false },
  ],
};

const monthTxns = withinMonth(seedTxns, SEED_MONTH, 1);
const summary = monthSummary({ transactions: monthTxns, budget: seedBudget, categoriesById });
const rowFor = (id) => summary.rows.find((r) => r.categoryId === id);

test('the month window excludes neighbouring months', () => {
  assert.equal(monthTxns.length, seedTxns.length - 2);
  assert.ok(!monthTxns.some((t) => t.date === '2026-02-28' || t.date === '2026-04-01'));
});

test('per-category actuals match the hand calculation', () => {
  assert.equal(rowFor(CAT.rent).actual, 3500000, 'Rent');
  assert.equal(rowFor(CAT.food).actual, 230051, 'Food');
  assert.equal(rowFor(CAT.groceries).actual, 330000, 'Groceries');
  assert.equal(rowFor(CAT.travel).actual, 150000, 'Travel');
});

test('total actual matches the hand calculation', () => {
  assert.equal(summary.totalActual, 4210051);
  assert.equal(formatPaise(summary.totalActual), '₹42,100.51');
});

test('total actual equals the sum of its qualifying transactions, independently computed', () => {
  // Independent recomputation straight from the fixture, not via budget.js.
  let manual = 0;
  for (const t of monthTxns) {
    if (t.direction !== 'debit') continue;
    if (t.excludeFromBudget) continue;
    if (t.transferGroupId || t.categoryId === CAT_TRANSFER) continue;
    manual += t.amount;
  }
  for (const t of monthTxns) {
    if (t.direction === 'credit' && t.linkedTransactionId) manual -= t.amount;
  }
  assert.equal(manual, summary.totalActual);
  assert.equal(manual, summary.rows.reduce((n, r) => n + r.actual, 0));
});

test('allocated, unallocated and savings target', () => {
  assert.equal(summary.totalAllocated, 7300000);                  // 4 envelopes + savings
  assert.equal(summary.unallocated, 4700000);                     // ₹47,000.00
  assert.equal(formatPaise(summary.unallocated), '₹47,000.00');
  assert.equal(summary.savingsTarget, 2000000);
});

test('budget vs actual vs difference per category', () => {
  assert.deepEqual(
    { b: rowFor(CAT.food).budgeted, a: rowFor(CAT.food).actual, d: rowFor(CAT.food).difference },
    { b: 800000, a: 230051, d: 569949 },
  );
  assert.deepEqual(
    { b: rowFor(CAT.rent).budgeted, a: rowFor(CAT.rent).actual, d: rowFor(CAT.rent).difference },
    { b: 3500000, a: 3500000, d: 0 },
  );
});

test('% used is a rounded integer', () => {
  assert.equal(rowFor(CAT.rent).pctUsed, 100);
  assert.equal(rowFor(CAT.food).pctUsed, 29);   // 230051/800000 = 28.75 → 29
  assert.equal(rowFor(CAT.travel).pctUsed, 38); // 150000/400000 = 37.5 → 38
});

test('actual income excludes the linked reimbursement', () => {
  assert.equal(summary.incomeActual, 11500000);
  assert.equal(summary.incomeDifference, -500000); // ₹5,000 short of expected
});

test('net saved = income − spending', () => {
  assert.equal(summary.netSaved, 11500000 - 4210051);
});

test('over-budget is detected and labelled, not just coloured', () => {
  const over = monthSummary({
    transactions: [txn({ date: '2026-03-02', categoryId: CAT.food, amount: 900000 })],
    budget: { month: SEED_MONTH, expectedIncome: 0, allocations: [{ categoryId: CAT.food, amount: 800000, carryOver: false }] },
    categoriesById,
  });
  const r = over.rows[0];
  assert.equal(r.state, 'over');
  assert.equal(r.difference, -100000);
  assert.equal(r.pctUsed, 113);
});

test('envelope states across thresholds', () => {
  assert.equal(envelopeState(100000, 0), 'ok');
  assert.equal(envelopeState(100000, 69000), 'ok');
  assert.equal(envelopeState(100000, 70000), 'watch');
  assert.equal(envelopeState(100000, 90000), 'warn');
  assert.equal(envelopeState(100000, 100001), 'over');
  assert.equal(envelopeState(0, 5000, false), 'none');
});

test('spending in a category with no allocation still gets a row', () => {
  const s = monthSummary({
    transactions: [txn({ date: '2026-03-02', categoryId: CAT.travel, amount: 5000 })],
    budget: { month: SEED_MONTH, expectedIncome: 0, allocations: [] },
    categoriesById,
  });
  assert.equal(s.rows.length, 1);
  assert.equal(s.rows[0].hasBudget, false);
  assert.equal(s.rows[0].state, 'none');
});

test('income categories never become envelopes', () => {
  assert.equal(summary.rows.some((r) => r.categoryId === CAT.salary), false);
  assert.equal(summary.rows.some((r) => r.categoryId === CAT.reimb), false);
});

test('zero data produces zeros, not NaN or undefined', () => {
  const s = monthSummary({ transactions: [], budget: null, categoriesById });
  assert.equal(s.totalActual, 0);
  assert.equal(s.totalBudgeted, 0);
  assert.equal(s.expectedIncome, 0);
  assert.equal(s.unallocated, 0);
  assert.equal(s.pctUsed, null);
  assert.equal(s.rows.length, 0);
  assert.equal(s.hasBudget, false);
  assert.equal(formatPaise(s.totalActual), '₹0.00');
  for (const v of Object.values(s)) assert.ok(!Number.isNaN(v), 'no NaN anywhere');
});

/* ══════════════════════════════════════════════════════════ carry-over */

group('budget — carry-over');

const febTxns = [txn({ date: '2026-02-10', categoryId: CAT.food, amount: 300000 })];
const febBudget = { month: '2026-02', expectedIncome: 0, allocations: [{ categoryId: CAT.food, amount: 800000, carryOver: true }] };

test('unspent remainder is reported for carry-over', () => {
  const carry = carryOverFrom({ transactions: febTxns, budget: febBudget, categoriesById });
  assert.equal(carry.get(CAT.food), 500000); // 8000 − 3000
});

test('an overspend does not carry a debt forward', () => {
  const carry = carryOverFrom({
    transactions: [txn({ date: '2026-02-10', categoryId: CAT.food, amount: 900000 })],
    budget: febBudget, categoriesById,
  });
  assert.equal(carry.get(CAT.food), undefined);
});

test('carry-in is a separate line, added on top of the allocation', () => {
  const carry = new Map([[CAT.food, 500000]]);
  const s = monthSummary({
    transactions: [txn({ date: '2026-03-02', categoryId: CAT.food, amount: 100000 })],
    budget: { month: SEED_MONTH, expectedIncome: 0, allocations: [{ categoryId: CAT.food, amount: 800000, carryOver: true }] },
    categoriesById, carryIn: carry,
  });
  const r = s.rows[0];
  assert.equal(r.allocated, 800000);   // shown separately
  assert.equal(r.carryIn, 500000);     // shown separately
  assert.equal(r.budgeted, 1300000);   // the total actually available
  assert.equal(r.difference, 1200000);
  assert.equal(s.totalAllocated, 800000); // carry-in is not "allocated from income"
});

test('carry-in is ignored when the category has carry-over switched off', () => {
  const s = monthSummary({
    transactions: [], categoriesById,
    budget: { month: SEED_MONTH, expectedIncome: 0, allocations: [{ categoryId: CAT.food, amount: 800000, carryOver: false }] },
    carryIn: new Map([[CAT.food, 500000]]),
  });
  assert.equal(s.rows[0].carryIn, 0);
  assert.equal(s.rows[0].budgeted, 800000);
});

/* ══════════════════════════════════════════════════════════ burn rate */

group('budget — burn rate');

test('burn rate mid-month', () => {
  // ₹31,000 budget, ₹10,000 spent, day 10 of 31.
  const b = burnRate({ monthKey: '2026-03', monthStartDay: 1, today: '2026-03-10', totalBudgeted: 3100000, totalActual: 1000000 });
  assert.equal(b.daysElapsed, 10);
  assert.equal(b.daysLeft, 21);
  assert.equal(b.avgPerDay, 100000);                    // ₹1,000/day so far
  assert.equal(b.safePerDay, dividePaise(2100000, 21)); // ₹1,000/day left
  assert.equal(b.remaining, 2100000);
  assert.equal(b.onTrack, true);
});

test('burn rate flags an overspend trajectory', () => {
  const b = burnRate({ monthKey: '2026-03', monthStartDay: 1, today: '2026-03-10', totalBudgeted: 3100000, totalActual: 2500000 });
  assert.equal(b.onTrack, false);
  assert.ok(b.projected > 3100000);
  assert.ok(b.projectedOver > 0);
});

test('burn rate does not divide by zero on day zero or a finished month', () => {
  const future = burnRate({ monthKey: '2026-05', monthStartDay: 1, today: '2026-03-10', totalBudgeted: 100000, totalActual: 0 });
  assert.equal(future.avgPerDay, 0);
  assert.ok(Number.isFinite(future.safePerDay));
  const done = burnRate({ monthKey: '2026-01', monthStartDay: 1, today: '2026-03-10', totalBudgeted: 100000, totalActual: 120000 });
  assert.equal(done.daysLeft, 0);
  assert.equal(done.safePerDay, 0);
  assert.equal(done.onTrack, false);
});

test('burn rate with no budget returns null onTrack rather than guessing', () => {
  const b = burnRate({ monthKey: '2026-03', monthStartDay: 1, today: '2026-03-10', totalBudgeted: 0, totalActual: 50000 });
  assert.equal(b.onTrack, null);
  assert.equal(b.safePerDay, 0);
});

/* ═══════════════════════════════════════════════════════════ insights */

group('budget — insights');

test('payment-method split ignores transfers and excluded entries', () => {
  const split = paymentMethodSplit(monthTxns);
  const byId = Object.fromEntries(split.map((s) => [s.paymentMethodId, s.amount]));
  assert.equal(byId[M.card], 125050 + 45000 + 230000 + 160000 + 450000);
  assert.equal(byId[M.bank], 3500000);
  assert.equal(byId[M.cash], 1);
  assert.equal(split.reduce((n, s) => n + s.amount, 0), 4510051); // = total before reimbursement netting
  assert.ok(split[0].amount >= split[split.length - 1].amount, 'sorted descending');
});

test('top merchants', () => {
  const top = topMerchants(monthTxns, 3);
  assert.equal(top[0].merchant, 'Landlord');
  const swiggy = topMerchants(monthTxns, 10).find((m) => m.merchant === 'Swiggy');
  assert.equal(swiggy.count, 2);
  assert.equal(swiggy.amount, 125050 + 45000);
});

test('month trend is oldest-first and handles empty months', () => {
  const trend = monthTrend({
    endMonthKey: '2026-03', count: 3,
    getTransactions: (key) => withinMonth(seedTxns, key, 1),
  });
  assert.deepEqual(trend.map((t) => t.monthKey), ['2026-01', '2026-02', '2026-03']);
  assert.equal(trend[0].spent, 0);
  assert.equal(trend[1].spent, 777700);
  assert.equal(trend[2].spent, 4210051);
});

test('credit-card outstanding and available limit', () => {
  const list = [
    txn({ paymentMethodId: M.card, direction: 'debit', amount: 500000, categoryId: CAT.food }),
    txn({ paymentMethodId: M.card, direction: 'debit', amount: 250000, categoryId: CAT.food }),
    txn({ paymentMethodId: M.card, direction: 'credit', amount: 300000, categoryId: CAT_TRANSFER, transferGroupId: 'p1' }),
    txn({ paymentMethodId: M.bank, direction: 'debit', amount: 300000, categoryId: CAT_TRANSFER, transferGroupId: 'p1' }),
  ];
  const o = creditCardOutstanding(list, M.card);
  assert.equal(o.purchases, 750000);
  assert.equal(o.payments, 300000);
  assert.equal(o.outstanding, 450000);
});

test('method balance uses the opening balance', () => {
  const method = { id: M.cash, openingBalance: 500000 };
  const list = [
    txn({ paymentMethodId: M.cash, direction: 'debit', amount: 20000 }),
    txn({ paymentMethodId: M.cash, direction: 'credit', amount: 100000 }),
    txn({ paymentMethodId: M.bank, direction: 'debit', amount: 999999 }),
  ];
  assert.equal(methodBalance(list, method), 500000 - 20000 + 100000);
});

/* ═════════════════════════════════════════════════════════ recurring */

group('recurring rules');

test('monthly rule generates one date per month up to today', () => {
  const rule = { frequency: 'monthly', dayOfMonth: 5, startDate: '2026-01-05', endDate: null, lastGeneratedOn: null };
  assert.deepEqual(dueDatesFor(rule, '2026-03-10'), ['2026-01-05', '2026-02-05', '2026-03-05']);
});

test('monthly rule does not regenerate already-generated dates', () => {
  const rule = { frequency: 'monthly', dayOfMonth: 5, startDate: '2026-01-05', endDate: null, lastGeneratedOn: '2026-02-05' };
  assert.deepEqual(dueDatesFor(rule, '2026-03-10'), ['2026-03-05']);
});

test('monthly rule clamps day 31 to short months', () => {
  const rule = { frequency: 'monthly', dayOfMonth: 31, startDate: '2026-01-31', endDate: null, lastGeneratedOn: null };
  assert.deepEqual(dueDatesFor(rule, '2026-03-05'), ['2026-01-31', '2026-02-28']);
});

test('monthly rule respects its end date', () => {
  const rule = { frequency: 'monthly', dayOfMonth: 5, startDate: '2026-01-05', endDate: '2026-02-10', lastGeneratedOn: null };
  assert.deepEqual(dueDatesFor(rule, '2026-06-01'), ['2026-01-05', '2026-02-05']);
});

test('weekly rule generates the right weekday', () => {
  // 2026-03-02 is a Monday.
  const rule = { frequency: 'weekly', dayOfWeek: 1, startDate: '2026-03-01', endDate: null, lastGeneratedOn: null };
  assert.deepEqual(dueDatesFor(rule, '2026-03-20'), ['2026-03-02', '2026-03-09', '2026-03-16']);
});

test('yearly rule fires once a year', () => {
  const rule = { frequency: 'yearly', dayOfMonth: 15, monthOfYear: 4, startDate: '2024-04-15', endDate: null, lastGeneratedOn: null };
  assert.deepEqual(dueDatesFor(rule, '2026-06-01'), ['2024-04-15', '2025-04-15', '2026-04-15']);
});

test('a future rule generates nothing', () => {
  const rule = { frequency: 'monthly', dayOfMonth: 5, startDate: '2027-01-05', endDate: null, lastGeneratedOn: null };
  assert.deepEqual(dueDatesFor(rule, '2026-03-10'), []);
});

/* ════════════════════════════════════════════════════════════ import */

group('import validation');

const goodBackup = {
  app: 'unfold',
  schemaVersion: SCHEMA_VERSION,
  exportedAt: '2026-03-31T00:00:00.000Z',
  data: {
    paymentMethods: [{ id: M.bank, name: 'HDFC', type: 'bank' }],
    categories: [{ id: CAT.food, name: 'Food', kind: 'expense' }],
    transactions: [{ id: 'x1', date: '2026-03-01', amount: 12345, direction: 'debit', paymentMethodId: M.bank, categoryId: CAT.food }],
    budgets: [{ id: 'b', month: '2026-03', expectedIncome: 100000, allocations: [{ categoryId: CAT.food, amount: 50000 }] }],
    recurringRules: [],
  },
};

test('a good backup validates', () => {
  const r = repoData.validateImport(structuredClone(goodBackup));
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.deepEqual(r.counts, { paymentMethods: 1, categories: 1, transactions: 1, budgets: 1, recurringRules: 0 });
});

test('rejects a missing schemaVersion', () => {
  const bad = structuredClone(goodBackup); delete bad.schemaVersion;
  assert.equal(repoData.validateImport(bad).ok, false);
});

test('rejects a newer schema than this build understands', () => {
  const bad = structuredClone(goodBackup); bad.schemaVersion = SCHEMA_VERSION + 5;
  const r = repoData.validateImport(bad);
  assert.equal(r.ok, false);
  assert.ok(r.errors[0].includes('newer version'));
});

test('rejects a float amount', () => {
  const bad = structuredClone(goodBackup); bad.data.transactions[0].amount = 123.45;
  assert.equal(repoData.validateImport(bad).ok, false);
});

test('rejects splits that do not add up', () => {
  const bad = structuredClone(goodBackup);
  bad.data.transactions[0].splits = [{ categoryId: CAT.food, amount: 10000 }, { categoryId: CAT.rent, amount: 1000 }];
  const r = repoData.validateImport(bad);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('add up')));
});

test('rejects duplicate transaction ids', () => {
  const bad = structuredClone(goodBackup);
  bad.data.transactions.push({ ...bad.data.transactions[0] });
  assert.equal(repoData.validateImport(bad).ok, false);
});

test('rejects an invalid month key', () => {
  const bad = structuredClone(goodBackup); bad.data.budgets[0].month = '2026-13';
  assert.equal(repoData.validateImport(bad).ok, false);
});

test('warns (not errors) about a missing category reference', () => {
  const warn = structuredClone(goodBackup);
  warn.data.transactions[0].categoryId = 'does-not-exist';
  const r = repoData.validateImport(warn);
  assert.equal(r.ok, true);
  assert.ok(r.warnings.some((w) => w.includes('missing category')));
});

test('rejects junk input without throwing', () => {
  for (const junk of [null, 'hello', 42, [], {}]) {
    const r = repoData.validateImport(junk);
    assert.equal(r.ok, false);
    assert.ok(r.errors.length > 0);
  }
});

/* ══════════════════════════════════════════════════════ 10k scale check */

group('scale');

test('month roll-up over 10,000 transactions stays exact and fast', () => {
  const big = [];
  const cats = [CAT.food, CAT.rent, CAT.travel, CAT.groceries];
  let expected = 0;
  for (let i = 0; i < 10000; i++) {
    const day = String((i % 28) + 1).padStart(2, '0');
    const amount = (i % 997) + 1;           // 1..997 paise, awkward on purpose
    const cat = cats[i % cats.length];
    big.push(txn({ date: `2026-03-${day}`, categoryId: cat, amount }));
    expected += amount;
  }
  const t0 = process.hrtime.bigint();
  const s = monthSummary({ transactions: big, budget: seedBudget, categoriesById });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;

  assert.equal(s.totalActual, expected);
  assert.equal(s.rows.reduce((n, r) => n + r.actual, 0), expected);
  assert.ok(ms < 500, `roll-up took ${ms.toFixed(1)}ms, expected under 500ms`);
  process.stdout.write(`      (10,000 transactions rolled up in ${ms.toFixed(1)}ms, total ${formatPaise(expected)})\n`);
});

/* ═════════════════════════════════════════════════════════════ summary */

process.stdout.write(`\n${'─'.repeat(60)}\n`);
process.stdout.write(`${passed} passed, ${failed} failed\n`);
if (failed) {
  process.stdout.write('\nFailures:\n');
  for (const f of failures) process.stdout.write(`\n• ${f.name}\n${f.err.stack}\n`);
  process.exit(1);
}
process.exit(0);
