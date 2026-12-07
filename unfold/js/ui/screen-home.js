/**
 * ui/screen-home.js — the dashboard.
 *
 * Answers, in order: how much can I spend, where has it gone, what did I
 * just log. Everything is recomputed from the transactions store on render;
 * nothing is cached.
 */

import { el, icon, emptyState, tintStyle } from './dom.js';
import { formatPaise } from '../money.js';
import {
  todayISO, formatMonthLong, monthProgress, formatDayHeading, addMonths, lastNMonths
} from '../dates.js';
import {
  monthSummary, burnRate, carryOverFrom, envelopeStateLabel, totalSpending, totalIncome,
  isTransfer
} from '../budget.js';
import { txns, budgets, settings as settingsRepo } from '../repo.js';
import { store, monthStartDay, categoryPath, methodName } from '../store.js';
import { meterList, trendColumns, chartEmpty } from './charts.js';
import { openAddTransaction, openTransactionDetail } from './add-transaction.js';

export async function renderHome({ navigate }) {
  const monthKey = store.month;
  const startDay = monthStartDay();

  const [monthTxns, budget] = await Promise.all([
    txns.inMonth(monthKey, startDay),
    budgets.forMonth(monthKey),
  ]);

  // Carry-over, if any category has it switched on.
  let carryIn = new Map();
  const wantsCarry = budget && (budget.allocations || []).some((a) => a.carryOver);
  if (wantsCarry) {
    const prevKey = addMonths(monthKey, -1);
    const [prevTxns, prevBudget] = await Promise.all([
      txns.inMonth(prevKey, startDay),
      budgets.forMonth(prevKey),
    ]);
    if (prevBudget) {
      carryIn = carryOverFrom({
        transactions: prevTxns, budget: prevBudget, categoriesById: store.categoriesById,
      });
    }
  }

  const summary = monthSummary({
    transactions: monthTxns, budget, categoriesById: store.categoriesById, carryIn,
  });
  const progress = monthProgress(monthKey, startDay, todayISO());
  const burn = burnRate({
    monthKey, monthStartDay: startDay, today: todayISO(),
    totalBudgeted: summary.totalBudgeted, totalActual: summary.totalActual,
  });

  const out = el('div', {});

  /* ------------------------------------------------- first-run guidance */

  if (store.methods.length === 0) {
    out.append(el('div', { class: 'card card--accent' }, [
      el('h2', { class: 'mb-2', text: 'Add a payment method to begin' }),
      el('p', { class: 'text-sm text-muted', text: 'Cash, UPI, a bank account or a card — whatever you actually pay with. You can add more later.' }),
      el('button', {
        class: 'btn btn--primary', type: 'button', text: 'Add a payment method',
        on: { click: () => navigate('#/settings/methods') },
      }),
    ]));
  } else if (!summary.hasBudget) {
    out.append(el('div', { class: 'card card--accent' }, [
      el('h2', { class: 'mb-2', text: `Set a budget for ${formatMonthLong(monthKey)}` }),
      el('p', { class: 'text-sm text-muted', text: 'Put in what you expect to earn, then share it out across the categories you care about. You can copy last month once you have one.' }),
      el('button', {
        class: 'btn btn--primary', type: 'button', text: 'Set this month’s budget',
        on: { click: () => navigate('#/budget') },
      }),
    ]));
  }

  /* --------------------------------------------------------- the hero */

  out.append(renderHeroCard({ summary, burn, progress, monthKey, navigate }));

  /* ----------------------------------------------------------- KPIs */

  out.append(el('div', { class: 'card' }, [
    el('div', { class: 'kpis' }, [
      kpi('Spent', formatPaise(summary.totalActual, { decimals: false }),
        `${progress.daysElapsed} of ${progress.daysTotal} days`),
      kpi('Income', formatPaise(summary.incomeActual, { decimals: false }),
        summary.expectedIncome > 0
          ? (summary.incomeDifference >= 0
            ? `${formatPaise(summary.incomeDifference, { decimals: false })} above expected`
            : `${formatPaise(-summary.incomeDifference, { decimals: false })} below expected`)
          : 'No expected income set',
        'in'),
      kpi('Budgeted', formatPaise(summary.totalBudgeted, { decimals: false }),
        summary.totalCarryIn > 0
          ? `includes ${formatPaise(summary.totalCarryIn, { decimals: false })} carried over`
          : `${summary.rows.filter((r) => r.hasBudget).length} categories`),
      kpi('Net saved', formatPaise(summary.netSaved, { decimals: false }),
        summary.netSaved >= 0 ? 'income minus spending' : 'spending exceeds income',
        summary.netSaved >= 0 ? 'in' : 'over'),
    ]),
  ]));

  /* -------------------------------------------------------- burn rate */

  if (summary.totalBudgeted > 0 && progress.inProgress) {
    out.append(renderBurnCard(burn, summary));
  }

  /* ------------------------------------------------- top envelopes */

  const budgetedRows = summary.rows.filter((r) => r.hasBudget);
  if (budgetedRows.length > 0) {
    const overRows = budgetedRows.filter((r) => r.state === 'over');
    out.append(el('div', { class: 'card card--flush' }, [
      el('div', { class: 'flex-between', style: 'padding:16px 16px 10px' }, [
        el('h2', { text: 'Budgets' }),
        el('button', {
          class: 'btn btn--ghost btn--sm', type: 'button', text: 'See all',
          on: { click: () => navigate('#/budget') },
        }),
      ]),
      overRows.length > 0
        ? el('p', {
          class: 'text-sm',
          style: 'margin:0 16px 10px;color:var(--danger);font-weight:600',
          text: `${overRows.length} ${overRows.length === 1 ? 'category is' : 'categories are'} over budget: ${overRows.map((r) => r.name).join(', ')}.`,
        })
        : null,
      meterList(budgetedRows.slice(0, 5), (row) => navigate(`#/transactions?category=${encodeURIComponent(row.categoryId)}`),
        { stateLabel: envelopeStateLabel }),
      budgetedRows.length > 5
        ? el('div', { style: 'padding:12px 16px' }, [
          el('button', {
            class: 'btn btn--block btn--sm', type: 'button',
            text: `Show all ${budgetedRows.length} budgets`,
            on: { click: () => navigate('#/budget') },
          }),
        ])
        : null,
    ]));
  }

  /* ------------------------------------------------ recent activity */

  const recent = (await txns.page({ limit: 6, offset: 0, filters: {} })).items;

  out.append(el('div', { class: 'card card--flush' }, [
    el('div', { class: 'flex-between', style: 'padding:16px 16px 6px' }, [
      el('h2', { text: 'Recent' }),
      recent.length > 0
        ? el('button', {
          class: 'btn btn--ghost btn--sm', type: 'button', text: 'See all',
          on: { click: () => navigate('#/transactions') },
        })
        : null,
    ]),
    recent.length === 0
      ? emptyState({
        iconName: 'plus',
        title: 'Nothing logged yet',
        message: 'Tap Add and put in your last purchase. It takes about five seconds.',
        action: el('button', {
          class: 'btn btn--primary', type: 'button', style: 'margin-top:14px',
          text: 'Log your first transaction',
          on: { click: () => openAddTransaction() },
        }),
      })
      : el('ul', { class: 'list' }, recent.map((t) => transactionRow(t))),
  ]));

  /* ------------------------------------------------------- 6-month trend */

  const trendMonths = lastNMonths(monthKey, 6);
  const trendData = [];
  for (const key of trendMonths) {
    const list = key === monthKey ? monthTxns : await txns.inMonth(key, startDay);
    trendData.push({ monthKey: key, spent: totalSpending(list), income: totalIncome(list) });
  }

  const trend = trendColumns(trendData);
  out.append(el('div', { class: 'card' }, [
    el('div', { class: 'card__head' }, [
      el('h2', { text: 'Last 6 months' }),
      el('button', {
        class: 'btn btn--ghost btn--sm', type: 'button', text: 'Insights',
        on: { click: () => navigate('#/insights') },
      }),
    ]),
    trend || chartEmpty('A trend appears once you have logged a couple of months.'),
  ]));

  /* ------------------------------------------------------ backup nudge */

  const nudge = await backupNudge(navigate);
  if (nudge) out.append(nudge);

  const notice = await evictionNotice();
  if (notice) out.append(notice);

  return out;
}

/* -------------------------------------------------------------- pieces */

function renderHeroCard({ summary, burn, progress, monthKey, navigate }) {
  const hasBudget = summary.totalBudgeted > 0;
  const remaining = summary.totalBudgeted - summary.totalActual;
  const over = remaining < 0;
  const pct = hasBudget ? Math.min(100, (summary.totalActual * 100) / summary.totalBudgeted) : 0;

  const headline = hasBudget
    ? (over ? 'Over budget this month' : 'Left to spend this month')
    : 'Spent this month';

  const bigValue = hasBudget
    ? formatPaise(Math.abs(remaining))
    : formatPaise(summary.totalActual);

  const children = [
    el('span', { class: 'label', text: headline }),
    el('div', {
      class: over ? 'num num--huge num--over' : 'num num--huge',
      style: 'text-align:left;margin:2px 0 4px',
      text: bigValue,
    }),
  ];

  if (hasBudget) {
    children.push(el('p', {
      class: 'text-sm text-muted mb-3',
      text: `${formatPaise(summary.totalActual, { decimals: false })} of ${formatPaise(summary.totalBudgeted, { decimals: false })} budgeted · ${summary.pctUsed}% used`,
    }));
    children.push(el('div', { class: 'meter meter--tall mb-3', role: 'img',
      'aria-label': `${summary.pctUsed}% of the month's budget used. ${over ? 'Over budget.' : 'Within budget.'}` }, [
      el('div', {
        class: over ? 'meter__fill meter__fill--over'
          : summary.pctUsed >= 90 ? 'meter__fill meter__fill--warn' : 'meter__fill',
        style: `width:${pct}%`,
      }),
    ]));
    children.push(el('div', { class: 'flex flex-wrap', style: 'gap:8px' }, [
      el('span', {
        class: `state-badge state-badge--${over ? 'over' : summary.pctUsed >= 90 ? 'warn' : 'ok'}`,
        text: over ? 'Over budget' : `${envelopeStateLabel(summary.pctUsed >= 90 ? 'warn' : 'ok')}`,
      }),
      progress.inProgress
        ? el('span', { class: 'state-badge state-badge--none', text: `${progress.daysLeft} ${progress.daysLeft === 1 ? 'day' : 'days'} left` })
        : null,
    ]));
  } else {
    children.push(el('p', {
      class: 'text-sm text-muted mb-3',
      text: progress.inProgress
        ? `Day ${progress.daysElapsed} of ${progress.daysTotal}. Set a budget to see what is left.`
        : `${formatMonthLong(monthKey)} is not the current month.`,
    }));
    children.push(el('button', {
      class: 'btn btn--sm', type: 'button', text: 'Set a budget',
      on: { click: () => navigate('#/budget') },
    }));
  }

  return el('div', { class: 'card card--accent' }, children);
}

function renderBurnCard(burn, summary) {
  const comfortable = burn.onTrack !== false;

  return el('div', { class: 'card' }, [
    el('div', { class: 'card__head' }, [
      el('h2', { text: 'Daily burn rate' }),
      el('span', {
        class: `state-badge state-badge--${comfortable ? 'ok' : 'warn'}`,
        text: comfortable ? 'On track' : 'Spending too fast',
      }),
    ]),
    el('div', { class: 'kpis' }, [
      kpi('Average so far', `${formatPaise(burn.avgPerDay, { decimals: false })}/day`,
        `over ${burn.daysElapsed} ${burn.daysElapsed === 1 ? 'day' : 'days'}`),
      kpi('Safe to spend', `${formatPaise(burn.safePerDay, { decimals: false })}/day`,
        `for the ${burn.daysLeft} ${burn.daysLeft === 1 ? 'day' : 'days'} left`,
        comfortable ? 'in' : 'over'),
    ]),
    el('p', {
      class: comfortable ? 'hint' : 'hint hint--warn',
      style: 'margin-top:14px;margin-bottom:0',
      text: comfortable
        ? `Keeping to ${formatPaise(burn.safePerDay, { decimals: false })} a day leaves you inside the budget. At your current pace you would finish the month at about ${formatPaise(burn.projected, { decimals: false })}.`
        : `At ${formatPaise(burn.avgPerDay, { decimals: false })} a day you would finish the month at about ${formatPaise(burn.projected, { decimals: false })} — roughly ${formatPaise(burn.projectedOver, { decimals: false })} over budget. Spending ${formatPaise(burn.safePerDay, { decimals: false })} a day from here brings it back.`,
    }),
  ]);
}

export function kpi(label, value, foot, tone = null) {
  return el('div', { class: 'kpi' }, [
    el('span', { class: 'kpi__label', text: label }),
    el('div', { class: `kpi__value${tone === 'in' ? ' num--in' : tone === 'over' ? ' num--over' : ''}`, text: value }),
    foot ? el('span', { class: 'kpi__foot', text: foot }) : null,
  ]);
}

/** One transaction row, shared by the dashboard and the transaction list. */
export function transactionRow(t, { showDate = true } = {}) {
  const transfer = isTransfer(t);
  const cat = store.categoriesById.get(t.categoryId);
  const colour = transfer ? '#6B6459' : (cat ? cat.colour : '#6B6459');
  const emoji = transfer ? '⇄' : (cat ? cat.icon : '•');

  const title = t.merchant
    || (transfer ? `Transfer ${t.direction === 'debit' ? 'out' : 'in'}` : categoryPath(t.categoryId));

  const metaBits = [];
  if (!transfer && t.merchant) metaBits.push(categoryPath(t.categoryId));
  metaBits.push(methodName(t.paymentMethodId));
  if (showDate) metaBits.push(formatDayHeading(t.date));
  if (t.splits && t.splits.length) metaBits.push(`split ${t.splits.length} ways`);
  if (t.excludeFromBudget) metaBits.push('not budgeted');

  const signed = transfer
    ? formatPaise(t.amount, { decimals: false })
    : (t.direction === 'credit' ? '+' : '−') + formatPaise(t.amount, { decimals: false, symbol: true });

  return el('li', {}, [
    el('button', {
      class: 'row', type: 'button',
      on: { click: () => openTransactionDetail(t) },
    }, [
      el('span', { class: 'row__icon', style: tintStyle(colour), text: emoji, 'aria-hidden': 'true' }),
      el('span', { class: 'row__body' }, [
        el('span', { class: 'row__title', text: title }),
        el('span', { class: 'row__meta', text: metaBits.join(' · ') }),
      ]),
      el('span', { class: 'row__end' }, [
        el('span', {
          class: transfer ? 'num num--muted' : t.direction === 'credit' ? 'num num--in' : 'num',
          style: 'font-weight:600',
          text: signed,
        }),
        transfer ? el('span', { class: 'text-xs text-muted', text: 'Transfer' }) : null,
      ]),
      el('span', { class: 'row__chev', html: icon('chevron', { size: 18 }) }),
    ]),
  ]);
}

/* --------------------------------------------------------------- nudges */

async function backupNudge(navigate) {
  const s = store.settings;
  const last = s.lastExportAt ? new Date(s.lastExportAt) : null;
  const days = last ? Math.floor((Date.now() - last.getTime()) / 86400000) : null;
  const total = await txns.count();

  if (total === 0) return null;
  if (days != null && days < 14) return null;

  return el('div', { class: 'card', style: 'border-color:var(--warn-border);background:var(--warn-soft)' }, [
    el('div', { class: 'flex', style: 'align-items:flex-start;gap:12px' }, [
      el('span', { html: icon('download', { size: 20 }), style: 'color:var(--warn);flex:0 0 auto;margin-top:2px' }),
      el('div', { class: 'grow' }, [
        el('h3', { class: 'mb-2', style: 'color:var(--warn)', text: last ? `Last backup was ${days} days ago` : 'No backup yet' }),
        el('p', { class: 'text-sm mb-3', style: 'color:var(--warn)', text: 'Exporting writes one JSON file to your device. It is the only copy of this data that survives clearing the browser.' }),
        el('button', {
          class: 'btn btn--sm', type: 'button', text: 'Export now',
          on: { click: () => navigate('#/settings/data') },
        }),
      ]),
    ]),
  ]);
}

/**
 * The storage-eviction notice. Said plainly, once, and then dismissed for good.
 */
async function evictionNotice() {
  if (store.settings.evictionNoticeSeen) return null;
  const total = await txns.count();
  if (total < 3) return null;   // don't greet a brand-new user with a caveat

  const card = el('div', { class: 'card' }, [
    el('div', { class: 'flex', style: 'align-items:flex-start;gap:12px' }, [
      el('span', { html: icon('info', { size: 20 }), style: 'color:var(--text-muted);flex:0 0 auto;margin-top:2px' }),
      el('div', { class: 'grow' }, [
        el('p', { class: 'text-sm mb-3', text: 'This app keeps everything in your browser’s storage on this device. iOS can clear that storage if the device runs low on space, so export a backup now and then.' }),
        el('button', {
          class: 'btn btn--sm', type: 'button', text: 'Got it',
          on: {
            click: async () => {
              await settingsRepo.patch({ evictionNoticeSeen: true });
              store.settings.evictionNoticeSeen = true;
              card.remove();
            },
          },
        }),
      ]),
    ]),
  ]);
  return card;
}
