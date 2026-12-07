/**
 * ui/screen-insights.js — category breakdown, burn rate, month-on-month
 * trend and payment-method split.
 *
 * Every card degrades gracefully: with one month of data the trend shows one
 * column, and with no data at all each card shows a sentence instead of an
 * empty frame. Nothing here can render NaN.
 */

import { el, frag, icon, emptyState, tintStyle } from './dom.js';
import { formatPaise, percentOf, dividePaise } from '../money.js';
import {
  formatMonthLong, formatMonthShort, lastNMonths, monthProgress, todayISO, addMonths
} from '../dates.js';
import {
  monthSummary, burnRate, totalSpending, totalIncome, paymentMethodSplit, topMerchants,
  carryOverFrom, creditCardOutstanding
} from '../budget.js';
import { txns, budgets } from '../repo.js';
import { store, monthStartDay } from '../store.js';
import { rankedBars, segmentedBar, trendColumns, chartEmpty, tableView } from './charts.js';
import { kpi } from './screen-home.js';

export async function renderInsights({ navigate }) {
  const monthKey = store.month;
  const startDay = monthStartDay();

  const [monthTxns, budget] = await Promise.all([
    txns.inMonth(monthKey, startDay),
    budgets.forMonth(monthKey),
  ]);

  let carryIn = new Map();
  if (budget && (budget.allocations || []).some((a) => a.carryOver)) {
    const prevKey = addMonths(monthKey, -1);
    const [prevTxns, prevBudget] = await Promise.all([
      txns.inMonth(prevKey, startDay), budgets.forMonth(prevKey),
    ]);
    if (prevBudget) {
      carryIn = carryOverFrom({ transactions: prevTxns, budget: prevBudget, categoriesById: store.categoriesById });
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

  const total = await txns.count();
  const out = el('div', {});

  if (total === 0) {
    out.append(el('div', { class: 'card' }, [
      emptyState({
        iconName: 'chart',
        title: 'Nothing to chart yet',
        message: 'Log a few transactions and this screen fills in: where the money went, how fast you are spending it, and how this month compares with the last.',
        action: el('button', {
          class: 'btn btn--primary', type: 'button', style: 'margin-top:14px', text: 'Go to transactions',
          on: { click: () => navigate('#/transactions') },
        }),
      }),
    ]));
    return out;
  }

  /* ----------------------------------------------- month at a glance */

  out.append(el('div', { class: 'card' }, [
    el('div', { class: 'card__head' }, [
      el('h2', { text: formatMonthLong(monthKey) }),
      progress.inProgress
        ? el('span', { class: 'state-badge state-badge--none', text: `day ${progress.daysElapsed} of ${progress.daysTotal}` })
        : null,
    ]),
    el('div', { class: 'kpis' }, [
      kpi('Spent', formatPaise(summary.totalActual, { decimals: false })),
      kpi('Income', formatPaise(summary.incomeActual, { decimals: false }), null, 'in'),
      kpi('Net', formatPaise(summary.netSaved, { decimals: false }), null, summary.netSaved >= 0 ? 'in' : 'over'),
      kpi('Per day so far', progress.daysElapsed > 0
        ? formatPaise(dividePaise(summary.totalActual, progress.daysElapsed), { decimals: false })
        : '—',
      progress.daysElapsed > 0 ? `over ${progress.daysElapsed} ${progress.daysElapsed === 1 ? 'day' : 'days'}` : 'month has not started'),
    ]),
  ]));

  /* --------------------------------------------- 1. category breakdown */

  const spendRows = summary.rows.filter((r) => r.actual > 0);
  const breakdown = rankedBars({
    items: spendRows.map((r) => ({ label: r.name, value: r.actual, icon: r.icon, colour: r.colour })),
    caption: `Spending by category in ${formatMonthLong(monthKey)}`,
  });

  out.append(el('div', { class: 'card' }, [
    el('div', { class: 'card__head' }, [
      el('h2', { text: 'Where it went' }),
      spendRows.length > 0
        ? el('span', { class: 'text-sm text-muted', text: `${spendRows.length} categories` })
        : null,
    ]),
    breakdown || chartEmpty(`No spending recorded in ${formatMonthLong(monthKey)}.`),
  ]));

  /* ------------------------------------------------- 2. burn rate card */

  out.append(renderBurn(burn, summary, progress, monthKey));

  /* -------------------------------------------- 3. month-on-month trend */

  const trendKeys = lastNMonths(monthKey, 12);
  const trendData = [];
  for (const key of trendKeys) {
    const list = key === monthKey ? monthTxns : await txns.inMonth(key, startDay);
    trendData.push({ monthKey: key, spent: totalSpending(list), income: totalIncome(list) });
  }

  const withData = trendData.filter((m) => m.spent > 0 || m.income > 0);
  const firstIdx = trendData.findIndex((m) => m.spent > 0 || m.income > 0);
  const visible = firstIdx === -1 ? trendData.slice(-1) : trendData.slice(firstIdx);

  const avgSpend = withData.length
    ? dividePaise(withData.reduce((n, m) => n + m.spent, 0), withData.length)
    : 0;
  const thisMonth = trendData[trendData.length - 1];
  const prev = trendData[trendData.length - 2];
  const momDelta = prev && prev.spent > 0 ? thisMonth.spent - prev.spent : null;

  out.append(el('div', { class: 'card' }, [
    el('div', { class: 'card__head' }, [
      el('h2', { text: 'Month on month' }),
      withData.length > 1
        ? el('span', { class: 'text-sm text-muted', text: `${withData.length} months with activity` })
        : null,
    ]),
    withData.length <= 1
      ? el('div', {}, [
        chartEmpty('Only one month of data so far — the trend fills in as the months go by.'),
        trendColumns(visible) || null,
      ])
      : frag([
        trendColumns(visible),
        el('div', { class: 'kpis', style: 'margin-top:16px' }, [
          kpi('Average spend', formatPaise(avgSpend, { decimals: false }), `across ${withData.length} months`),
          momDelta != null
            ? kpi('vs last month',
              `${momDelta >= 0 ? '+' : '−'}${formatPaise(Math.abs(momDelta), { decimals: false })}`,
              `${formatMonthShort(prev.monthKey)} was ${formatPaise(prev.spent, { decimals: false })}`,
              momDelta > 0 ? 'over' : 'in')
            : kpi('vs last month', '—', 'no spending last month'),
        ]),
      ]),
  ]));

  /* --------------------------------------- 4. payment-method split */

  const split = paymentMethodSplit(monthTxns);
  const parts = split
    .map((s) => {
      const m = store.methodsById.get(s.paymentMethodId);
      return {
        label: m ? m.name : 'Deleted method',
        value: s.amount,
        colour: m ? m.colour : '#6B6459',
        icon: m ? m.icon : '💳',
        id: s.paymentMethodId,
      };
    })
    .slice(0, 6);

  out.append(el('div', { class: 'card' }, [
    el('div', { class: 'card__head' }, [el('h2', { text: 'How you paid' })]),
    parts.length > 0
      ? segmentedBar(parts, { caption: `Spending by payment method in ${formatMonthLong(monthKey)}` })
      : chartEmpty('No spending to split by payment method yet.'),
  ]));

  /* ------------------------------------------------- 5. top merchants */

  const merchants = topMerchants(monthTxns, 8);
  if (merchants.length > 0) {
    out.append(el('div', { class: 'card' }, [
      el('div', { class: 'card__head' }, [el('h2', { text: 'Most spent with' })]),
      rankedBars({
        items: merchants.map((m) => ({ label: `${m.merchant} · ${m.count}×`, value: m.amount })),
        caption: 'Spending by merchant',
        unitLabel: 'Amount',
      }),
    ]));
  }

  /* --------------------------------------------------- 6. cards & balances */

  const cards = store.methods.filter((m) => m.type === 'credit_card');
  if (cards.length > 0) {
    const allTxns = await txns.inRange('0000-01-01', '9999-12-31');
    out.append(el('div', { class: 'card card--flush' }, [
      el('div', { style: 'padding:16px 16px 6px' }, [
        el('h2', { text: 'Credit cards' }),
        el('p', { class: 'text-sm text-muted mb-0', style: 'margin-top:4px',
          text: 'Outstanding is everything charged to the card minus everything paid to it. Purchases count against your budget on the day you spend, not when the bill is paid.' }),
      ]),
      el('ul', { class: 'list' }, cards.map((card) => {
        const o = creditCardOutstanding(allTxns, card.id);
        const limit = card.creditLimit || 0;
        const available = limit > 0 ? limit - o.outstanding : null;
        const usedPct = limit > 0 ? percentOf(o.outstanding, limit) : null;

        return el('li', { style: 'padding:14px 16px;border-bottom:1px solid var(--border)' }, [
          el('div', { class: 'flex-between mb-2' }, [
            el('span', { class: 'flex', style: 'gap:10px;min-width:0' }, [
              el('span', { style: `width:30px;height:30px;border-radius:9px;display:grid;place-items:center;${tintStyle(card.colour)}`, text: card.icon }),
              el('span', { class: 'truncate', style: 'font-weight:600', text: `${card.name}${card.last4 ? ` ····${card.last4}` : ''}` }),
            ]),
            el('span', { class: 'num', style: 'font-weight:650', text: formatPaise(o.outstanding, { decimals: false }) }),
          ]),
          limit > 0
            ? el('div', {}, [
              el('div', { class: 'meter', role: 'img', 'aria-label': `${usedPct}% of the ${formatPaise(limit)} limit used.` }, [
                el('div', {
                  class: usedPct > 90 ? 'meter__fill meter__fill--over' : usedPct > 70 ? 'meter__fill meter__fill--warn' : 'meter__fill',
                  style: `width:${Math.min(100, usedPct || 0)}%`,
                }),
              ]),
              el('div', { class: 'flex-between', style: 'margin-top:5px' }, [
                el('span', { class: 'text-xs text-muted', text: `${formatPaise(available, { decimals: false })} available of ${formatPaise(limit, { decimals: false })}` }),
                el('span', { class: 'text-xs text-muted', text: `${usedPct}% used` }),
              ]),
            ])
            : el('p', { class: 'text-xs text-muted mb-0', text: 'No credit limit set — add one in Settings to see available credit.' }),
          el('p', { class: 'text-xs text-muted mb-0', style: 'margin-top:6px' }, [
            card.billingCycleDay ? `Statement on day ${card.billingCycleDay}` : 'No billing day set',
            card.dueDay ? ` · due on day ${card.dueDay}` : '',
          ]),
        ]);
      })),
    ]));
  }

  return out;
}

/* ------------------------------------------------------------- burn card */

function renderBurn(burn, summary, progress, monthKey) {
  if (summary.totalBudgeted <= 0) {
    return el('div', { class: 'card' }, [
      el('div', { class: 'card__head' }, [el('h2', { text: 'Daily burn rate' })]),
      chartEmpty('Set a budget for this month to see your safe-to-spend figure.'),
      progress.daysElapsed > 0
        ? el('p', { class: 'text-sm text-muted mb-0', style: 'text-align:center' , text: `You are averaging ${formatPaise(burn.avgPerDay, { decimals: false })} a day so far.` })
        : null,
    ]);
  }

  const comfortable = burn.onTrack !== false;
  const scale = Math.max(burn.avgPerDay, burn.safePerDay, 1);

  const bar = (label, value, colour, note) => el('div', {}, [
    el('div', { class: 'bar__top' }, [
      el('span', { class: 'bar__name' }, [
        el('span', { class: 'chart-legend__swatch', style: `background:${colour}` }),
        el('span', { text: label }),
      ]),
      el('span', { class: 'bar__val', text: `${formatPaise(value, { decimals: false })}/day` }),
    ]),
    el('div', { class: 'bar__track' }, [
      el('div', {
        class: 'bar__fill',
        style: `width:${Math.max(2, (value * 100) / scale)}%;background:${colour};border-radius:0 4px 4px 0`,
        role: 'img',
        'aria-label': `${label}: ${formatPaise(value)} per day`,
      }),
    ]),
    el('p', { class: 'text-xs text-muted mb-0', style: 'margin-top:4px', text: note }),
  ]);

  return el('div', { class: 'card' }, [
    el('div', { class: 'card__head' }, [
      el('h2', { text: 'Daily burn rate' }),
      el('span', {
        class: `state-badge state-badge--${comfortable ? 'ok' : 'warn'}`,
        text: comfortable ? 'On track' : 'Spending too fast',
      }),
    ]),
    el('div', { class: 'bars' }, [
      bar('Average so far', burn.avgPerDay, 'var(--viz-1)',
        `${formatPaise(summary.totalActual, { decimals: false })} over ${burn.daysElapsed} ${burn.daysElapsed === 1 ? 'day' : 'days'}`),
      bar('Safe to spend', burn.safePerDay, 'var(--viz-2)',
        burn.daysLeft > 0
          ? `${formatPaise(Math.max(0, burn.remaining), { decimals: false })} left across ${burn.daysLeft} ${burn.daysLeft === 1 ? 'day' : 'days'}`
          : 'the month is over'),
    ]),
    el('p', {
      class: comfortable ? 'hint' : 'hint hint--warn',
      style: 'margin-top:14px;margin-bottom:0',
      text: burn.daysElapsed === 0
        ? 'The month has not started yet.'
        : comfortable
          ? `At this pace you would finish ${formatMonthLong(monthKey)} at about ${formatPaise(burn.projected, { decimals: false })}, inside your ${formatPaise(summary.totalBudgeted, { decimals: false })} budget.`
          : `At this pace you would finish ${formatMonthLong(monthKey)} at about ${formatPaise(burn.projected, { decimals: false })} — roughly ${formatPaise(burn.projectedOver, { decimals: false })} over your ${formatPaise(summary.totalBudgeted, { decimals: false })} budget.`,
    }),
    tableView('Burn rate figures', ['Measure', 'Value'], [
      ['Days elapsed', String(burn.daysElapsed)],
      ['Days left', String(burn.daysLeft)],
      ['Spent so far', formatPaise(summary.totalActual)],
      ['Budget remaining', formatPaise(burn.remaining)],
      ['Average per day', formatPaise(burn.avgPerDay)],
      ['Safe per remaining day', formatPaise(burn.safePerDay)],
      ['Projected month total', formatPaise(burn.projected)],
    ]),
  ]);
}
