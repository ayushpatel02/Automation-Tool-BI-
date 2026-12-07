/**
 * ui/screen-budget.js — the budgeting screen.
 *
 * Two halves:
 *   • the plan    — expected income, allocations per category, savings
 *                   target, and a live unallocated figure
 *   • the reality — budget | actual | difference | % used per category,
 *                   plus the month totals and actual-vs-expected income
 *
 * Copy-from-previous-month is here because without it the app would be
 * tedious every single month.
 */

import {
  el, icon, emptyState, confirmDialog, toast, openSheet, clear, field, announce, tintStyle,
  debounce
} from './dom.js';
import { formatPaise, parseAmountToPaise } from '../money.js';
import { formatMonthLong, formatMonthShort, addMonths } from '../dates.js';
import { monthSummary, carryOverFrom, envelopeStateLabel } from '../budget.js';
import { txns, budgets } from '../repo.js';
import {
  store, monthStartDay, emitChange, pickableCategories, categoryPath
} from '../store.js';
import { meterList, rankedBars } from './charts.js';
import { rupeesText } from './add-transaction.js';
import { kpi } from './screen-home.js';

export async function renderBudget({ navigate }) {
  const monthKey = store.month;
  const startDay = monthStartDay();

  const [monthTxns, budget, prevMonthWithBudget] = await Promise.all([
    txns.inMonth(monthKey, startDay),
    budgets.forMonth(monthKey),
    budgets.previousWithBudget(monthKey),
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

  const out = el('div', {});

  /* ------------------------------------------------------------ no budget */

  if (!summary.hasBudget) {
    out.append(el('div', { class: 'card' }, [
      emptyState({
        iconName: 'piggy',
        title: `No budget for ${formatMonthLong(monthKey)} yet`,
        message: 'Put in what you expect to earn this month, then share it out across the categories you care about. Anything you do not allocate stays visible as unallocated.',
        action: el('div', { class: 'btn-row', style: 'margin-top:16px;justify-content:center' }, [
          el('button', {
            class: 'btn btn--primary', type: 'button', text: 'Set up this month',
            on: { click: () => openBudgetEditor({ monthKey, budget: null, carryIn, navigate }) },
          }),
          prevMonthWithBudget
            ? el('button', {
              class: 'btn', type: 'button', text: `Copy ${formatMonthShort(prevMonthWithBudget)}`,
              on: {
                click: async () => {
                  await budgets.copyFrom(prevMonthWithBudget, monthKey);
                  emitChange('budgets');
                  toast(`Copied the ${formatMonthLong(prevMonthWithBudget)} budget`, { type: 'ok' });
                  announce(`Budget copied from ${formatMonthLong(prevMonthWithBudget)}.`);
                },
              },
            })
            : null,
        ]),
      }),
    ]));
    return out;
  }

  /* -------------------------------------------------------- month totals */

  const over = summary.difference < 0;

  out.append(el('div', { class: 'card card--accent' }, [
    el('div', { class: 'flex-between mb-3' }, [
      el('div', {}, [
        el('span', { class: 'label', text: over ? 'Over budget' : 'Left in the budget' }),
        el('div', {
          class: over ? 'num num--big num--over' : 'num num--big',
          style: 'text-align:left',
          text: formatPaise(Math.abs(summary.difference)),
        }),
      ]),
      el('span', {
        class: `state-badge state-badge--${over ? 'over' : summary.pctUsed >= 90 ? 'warn' : 'ok'}`,
        text: over ? 'Over budget' : `${summary.pctUsed ?? 0}% used`,
      }),
    ]),
    el('div', { class: 'meter meter--tall mb-3', role: 'img',
      'aria-label': `${summary.pctUsed ?? 0}% of the month's budget used. ${over ? 'Over budget.' : 'Within budget.'}` }, [
      el('div', {
        class: over ? 'meter__fill meter__fill--over'
          : (summary.pctUsed ?? 0) >= 90 ? 'meter__fill meter__fill--warn' : 'meter__fill',
        style: `width:${summary.totalBudgeted > 0 ? Math.min(100, (summary.totalActual * 100) / summary.totalBudgeted) : 0}%`,
      }),
    ]),
    el('div', { class: 'kpis' }, [
      kpi('Budget', formatPaise(summary.totalBudgeted, { decimals: false }),
        summary.totalCarryIn > 0 ? `incl. ${formatPaise(summary.totalCarryIn, { decimals: false })} carried over` : null),
      kpi('Actual', formatPaise(summary.totalActual, { decimals: false })),
      kpi('Difference', formatPaise(summary.difference, { decimals: false }),
        over ? 'spent more than budgeted' : 'still available', over ? 'over' : 'in'),
    ]),
  ]));

  /* ------------------------------------------------------ income & plan */

  const unallocatedNegative = summary.unallocated < 0;

  out.append(el('div', { class: 'card' }, [
    el('div', { class: 'card__head' }, [
      el('h2', { text: 'The plan' }),
      el('button', {
        class: 'btn btn--sm', type: 'button', html: `${icon('edit', { size: 16 })}<span>Edit</span>`,
        on: { click: () => openBudgetEditor({ monthKey, budget, carryIn, navigate }) },
      }),
    ]),
    el('div', { class: 'kpis' }, [
      kpi('Expected income', formatPaise(summary.expectedIncome, { decimals: false })),
      kpi('Actual income', formatPaise(summary.incomeActual, { decimals: false }),
        summary.expectedIncome > 0
          ? (summary.incomeDifference >= 0
            ? `${formatPaise(summary.incomeDifference, { decimals: false })} above expected`
            : `${formatPaise(-summary.incomeDifference, { decimals: false })} below expected`)
          : null,
        'in'),
      kpi('Allocated', formatPaise(summary.totalAllocated, { decimals: false }),
        summary.savingsTarget > 0 ? `incl. ${formatPaise(summary.savingsTarget, { decimals: false })} savings` : null),
      kpi('Unallocated', formatPaise(summary.unallocated, { decimals: false }),
        unallocatedNegative ? 'allocated more than you expect to earn' : 'not yet assigned',
        unallocatedNegative ? 'over' : null),
    ]),
    unallocatedNegative
      ? el('p', { class: 'hint hint--warn', style: 'margin-top:14px;margin-bottom:0' }, [
        el('strong', { text: 'Over-allocated. ' }),
        `You have assigned ${formatPaise(-summary.unallocated)} more than your expected income of ${formatPaise(summary.expectedIncome, { decimals: false })}. Either raise the expected income or trim an allocation.`,
      ])
      : null,
  ]));

  /* ------------------------------------------------------------ envelopes */

  const budgeted = summary.rows.filter((r) => r.hasBudget);
  const unbudgeted = summary.rows.filter((r) => !r.hasBudget && r.actual > 0);

  out.append(el('div', { class: 'card card--flush' }, [
    el('div', { style: 'padding:16px 16px 10px' }, [
      el('h2', { text: 'Budget vs actual' }),
      el('p', {
        class: 'text-sm text-muted mb-0',
        style: 'margin-top:4px',
        text: `${budgeted.length} ${budgeted.length === 1 ? 'category' : 'categories'} budgeted · tap one to see its transactions`,
      }),
    ]),
    budgeted.length > 0
      ? meterList(budgeted, (row) => navigate(`#/transactions?category=${encodeURIComponent(row.categoryId)}`),
        { stateLabel: envelopeStateLabel })
      : el('p', { class: 'center-pad text-sm', text: 'No category allocations yet. Tap Edit above to add some.' }),
  ]));

  /* ----------------------------------------------- carry-over explainer */

  const carryRows = budgeted.filter((r) => r.carryIn > 0);
  if (carryRows.length > 0) {
    out.append(el('div', { class: 'card' }, [
      el('h2', { class: 'mb-2', text: 'Carried over from last month' }),
      el('p', { class: 'text-sm text-muted', text: 'These amounts were left unspent last month and have been added on top of this month’s allocation. They are shown separately rather than folded in.' }),
      el('ul', { class: 'list' }, carryRows.map((r) => el('li', {
        class: 'flex-between', style: 'padding:9px 0;border-bottom:1px solid var(--border)',
      }, [
        el('span', { class: 'flex', style: 'gap:9px' }, [
          el('span', { style: `width:24px;height:24px;border-radius:7px;display:grid;place-items:center;font-size:0.8rem;${tintStyle(r.colour)}`, text: r.icon }),
          el('span', { class: 'text-sm', text: r.name }),
        ]),
        el('span', { class: 'num text-sm' }, [
          `${formatPaise(r.allocated, { decimals: false })} + `,
          el('strong', { style: 'color:var(--accent)', text: formatPaise(r.carryIn, { decimals: false }) }),
          ` = ${formatPaise(r.budgeted, { decimals: false })}`,
        ]),
      ]))),
    ]));
  }

  /* --------------------------------------------- spending without a budget */

  if (unbudgeted.length > 0) {
    out.append(el('div', { class: 'card' }, [
      el('div', { class: 'card__head' }, [
        el('h2', { text: 'Spent outside the budget' }),
        el('span', { class: 'state-badge state-badge--none', text: 'No budget set' }),
      ]),
      el('p', { class: 'text-sm text-muted', text: 'You spent in these categories but did not allocate anything to them. They still count towards the month total.' }),
      rankedBars({
        items: unbudgeted.map((r) => ({ label: r.name, value: r.actual, icon: r.icon, colour: r.colour })),
        caption: 'Spending in categories with no budget',
      }),
      el('button', {
        class: 'btn btn--block btn--sm', type: 'button', style: 'margin-top:14px',
        text: 'Add budgets for these',
        on: { click: () => openBudgetEditor({ monthKey, budget, carryIn, navigate, focusIds: unbudgeted.map((r) => r.categoryId) }) },
      }),
    ]));
  }

  /* -------------------------------------------------------------- notes */

  if (budget && budget.notes) {
    out.append(el('div', { class: 'card' }, [
      el('h2', { class: 'mb-2', text: 'Notes' }),
      el('p', { class: 'text-sm mb-0', style: 'white-space:pre-wrap', text: budget.notes }),
    ]));
  }

  /* ------------------------------------------------------ month actions */

  out.append(el('div', { class: 'btn-row', style: 'margin-bottom:16px' }, [
    prevMonthWithBudget
      ? el('button', {
        class: 'btn', type: 'button', text: `Copy from ${formatMonthShort(prevMonthWithBudget)}`,
        on: {
          click: async () => {
            const ok = await confirmDialog({
              title: `Copy the ${formatMonthLong(prevMonthWithBudget)} budget?`,
              message: `This replaces the expected income, allocations and savings target for ${formatMonthLong(monthKey)}. Your transactions are not touched.`,
              confirmLabel: 'Copy over',
              danger: false,
            });
            if (!ok) return;
            await budgets.copyFrom(prevMonthWithBudget, monthKey);
            emitChange('budgets');
            toast('Budget copied', { type: 'ok' });
          },
        },
      })
      : null,
    el('button', {
      class: 'btn btn--danger', type: 'button', text: 'Delete this month’s budget',
      on: {
        click: async () => {
          const ok = await confirmDialog({
            title: 'Delete this budget?',
            message: `The budget for ${formatMonthLong(monthKey)} will be removed. Your transactions stay exactly as they are.`,
            confirmLabel: 'Delete budget',
          });
          if (!ok) return;
          await budgets.remove(monthKey);
          emitChange('budgets');
          toast('Budget deleted');
          announce('Budget deleted.');
        },
      },
    }),
  ]));

  return out;
}

/* --------------------------------------------------------- the editor */

/**
 * The budget editor. Expected income at the top, then one row per category
 * with an amount and a carry-over toggle, with the unallocated figure
 * updating as you type.
 */
export function openBudgetEditor({ monthKey, budget, carryIn, focusIds = [] }) {
  const existing = new Map((budget ? budget.allocations : []).map((a) => [a.categoryId, a]));

  const draft = {
    expectedIncome: budget ? budget.expectedIncome : 0,
    savingsTarget: budget ? budget.savingsTarget || 0 : 0,
    notes: budget ? budget.notes || '' : '',
    allocations: new Map(),
  };

  const allCats = pickableCategories('expense');
  // Show: everything already allocated, anything asked for, then the rest.
  const ordered = [
    ...allCats.filter((c) => existing.has(c.id)),
    ...allCats.filter((c) => !existing.has(c.id) && focusIds.includes(c.id)),
    ...allCats.filter((c) => !existing.has(c.id) && !focusIds.includes(c.id)),
  ];

  for (const c of ordered) {
    const a = existing.get(c.id);
    draft.allocations.set(c.id, {
      amount: a ? a.amount : 0,
      carryOver: a ? Boolean(a.carryOver) : false,
    });
  }

  const body = el('div', {});
  const summaryBar = el('div', {
    class: 'card',
    style: 'position:sticky;top:-16px;z-index:6;margin:-16px -16px 16px;border-radius:0;border-left:0;border-right:0;border-top:0',
  });

  // These two sit inside field(), which supplies a real <label>; an
  // aria-label would override that visible name.
  const incomeInput = el('input', {
    type: 'text', inputmode: 'decimal', placeholder: '0.00',
    value: draft.expectedIncome ? rupeesText(draft.expectedIncome) : '',
    'data-autofocus': '',
  });
  incomeInput.addEventListener('input', () => {
    draft.expectedIncome = safeParse(incomeInput.value) || 0;
    refreshSummary();
  });

  const savingsInput = el('input', {
    type: 'text', inputmode: 'decimal', placeholder: '0.00',
    value: draft.savingsTarget ? rupeesText(draft.savingsTarget) : '',
  });
  savingsInput.addEventListener('input', () => {
    draft.savingsTarget = safeParse(savingsInput.value) || 0;
    refreshSummary();
  });

  const notesInput = el('textarea', {
    placeholder: 'Anything to remember about this month',
    'aria-label': 'Notes',
  });
  notesInput.value = draft.notes;
  notesInput.addEventListener('input', () => { draft.notes = notesInput.value; });

  function allocatedTotal() {
    let total = draft.savingsTarget;
    for (const a of draft.allocations.values()) total += a.amount;
    return total;
  }

  function refreshSummary() {
    clear(summaryBar);
    const allocated = allocatedTotal();
    const unallocated = draft.expectedIncome - allocated;
    const negative = unallocated < 0;

    summaryBar.append(
      el('div', { class: 'kpis' }, [
        kpi('Expected income', formatPaise(draft.expectedIncome, { decimals: false })),
        kpi('Allocated', formatPaise(allocated, { decimals: false })),
        kpi('Unallocated', formatPaise(unallocated, { decimals: false }),
          negative ? 'more allocated than income' : null, negative ? 'over' : 'in'),
      ]),
      negative
        ? el('p', {
          class: 'field__error', role: 'alert', style: 'margin-top:10px',
          text: `Over-allocated by ${formatPaise(-unallocated)}. You can still save this, but the plan does not add up.`,
        })
        : null,
    );
  }

  const rows = el('div', { class: 'stack' });

  function renderRows(filterText = '') {
    clear(rows);
    const q = filterText.trim().toLowerCase();
    const list = q ? ordered.filter((c) => categoryPath(c.id).toLowerCase().includes(q)) : ordered;

    if (list.length === 0) {
      rows.append(el('p', { class: 'hint', text: 'No category matches that search.' }));
      return;
    }

    for (const c of list) {
      const a = draft.allocations.get(c.id);
      const carried = carryIn && carryIn.get(c.id);

      const amountInput = el('input', {
        type: 'text', inputmode: 'decimal', placeholder: '0.00',
        value: a.amount ? rupeesText(a.amount) : '',
        'aria-label': `Budget for ${categoryPath(c.id)} in rupees`,
      });
      amountInput.addEventListener('input', () => {
        a.amount = safeParse(amountInput.value) || 0;
        refreshSummary();
      });

      const carryBox = el('input', {
        type: 'checkbox', checked: a.carryOver,
        'aria-label': `Carry unspent ${c.name} budget into next month`,
      });
      carryBox.addEventListener('change', () => { a.carryOver = carryBox.checked; });

      rows.append(el('div', {
        style: 'padding:12px;border:1px solid var(--border);border-radius:12px;background:var(--surface)',
      }, [
        el('div', { class: 'flex', style: 'gap:10px;margin-bottom:10px' }, [
          el('span', {
            style: `width:30px;height:30px;border-radius:9px;display:grid;place-items:center;font-size:0.9rem;flex:0 0 auto;${tintStyle(c.colour)}`,
            text: c.icon, 'aria-hidden': 'true',
          }),
          el('span', { class: 'grow truncate', style: 'font-weight:600;font-size:0.92rem', text: categoryPath(c.id) }),
          el('div', { style: 'width:120px;flex:0 0 auto' }, [amountInput]),
        ]),
        el('label', { class: 'check', style: 'min-height:32px;padding:0' }, [
          carryBox,
          el('span', { class: 'check__text text-sm' }, [
            'Carry unspent amount into next month',
            carried > 0
              ? el('small', { text: `${formatPaise(carried)} is waiting to carry in from last month.` })
              : null,
          ]),
        ]),
      ]));
    }
  }

  const searchInput = el('input', {
    type: 'search', placeholder: 'Search categories', 'aria-label': 'Search categories',
  });
  searchInput.addEventListener('input', debounce(() => renderRows(searchInput.value), 140));

  body.append(
    summaryBar,
    el('div', { class: 'card' }, [
      field('Expected income this month', incomeInput, {
        hint: 'Salary plus anything else you expect — freelance, interest, reimbursements.',
      }),
      field('Savings target (optional)', savingsInput, {
        hint: 'Treated as an allocation, so it comes out of your unallocated amount.',
      }),
    ]),
    el('h3', { class: 'section-title', text: 'Category allocations' }),
    el('div', { class: 'mb-3' }, [searchInput]),
    rows,
    el('div', { class: 'card', style: 'margin-top:16px' }, [field('Notes (optional)', notesInput)]),
  );

  refreshSummary();
  renderRows();

  const handle = openSheet({
    title: `Budget — ${formatMonthLong(monthKey)}`,
    body,
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Cancel', on: { click: () => handle.close(false) } }),
      el('button', {
        class: 'btn btn--primary', type: 'button', text: 'Save budget',
        on: {
          click: async () => {
            try {
              await budgets.upsert({
                month: monthKey,
                expectedIncome: draft.expectedIncome,
                savingsTarget: draft.savingsTarget,
                notes: draft.notes,
                allocations: [...draft.allocations.entries()].map(([categoryId, a]) => ({
                  categoryId, amount: a.amount, carryOver: a.carryOver,
                })),
              });
              emitChange('budgets');
              const allocated = allocatedTotal();
              announce(`Budget saved. ${formatPaise(allocated)} allocated of ${formatPaise(draft.expectedIncome)} expected income.`);
              toast('Budget saved', { type: 'ok' });
              handle.close(true);
            } catch (err) {
              console.error(err);
              toast('Could not save the budget — nothing was changed.', { type: 'error' });
            }
          },
        },
      }),
    ],
  });

  return handle.done;
}

function safeParse(text) {
  try { return parseAmountToPaise(text); } catch { return null; }
}
