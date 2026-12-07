/**
 * ui/screen-transactions.js — the transaction list.
 *
 * Grouped by date with a per-day total, a running month total at the top,
 * and filters over date range, category, payment method, direction, tag and
 * free text.
 *
 * Paging: one page of records is read at a time through repo.txns.page(),
 * which walks the `date` index backwards with a cursor. Nothing beyond the
 * current page is ever in memory, so the screen stays smooth with tens of
 * thousands of transactions.
 */

import { el, icon, emptyState, debounce, openSheet, clear, field } from './dom.js';
import { formatPaise } from '../money.js';
import {
  formatDayHeading, formatDMY, monthBounds, todayISO, formatMonthLong
} from '../dates.js';
import { txns } from '../repo.js';
import { store, monthStartDay, categoryPath, pickableCategories } from '../store.js';
import { countsAsSpending } from '../budget.js';
import { transactionRow } from './screen-home.js';
import { openAddTransaction } from './add-transaction.js';

const PAGE_SIZE = 40;

/** Filter state lives at module level so it survives navigating away and back. */
let filters = emptyFilters();

function emptyFilters() {
  return {
    scope: 'month',          // 'month' | 'all' | 'custom'
    dateFrom: null,
    dateTo: null,
    categoryIds: [],
    paymentMethodIds: [],
    direction: null,
    tag: null,
    text: '',
    hideTransfers: false,
  };
}

export function setTransactionFilter(patch) {
  filters = { ...filters, ...patch };
}

export function resetTransactionFilters() {
  filters = emptyFilters();
}

/** Turn the UI filter state into the repo filter object. */
function toRepoFilters() {
  const f = { ...filters };
  if (f.scope === 'month') {
    const { from, to } = monthBounds(store.month, monthStartDay());
    f.dateFrom = from;
    f.dateTo = to;
  } else if (f.scope === 'all') {
    f.dateFrom = null;
    f.dateTo = null;
  }
  return {
    dateFrom: f.dateFrom,
    dateTo: f.dateTo,
    categoryIds: f.categoryIds,
    paymentMethodIds: f.paymentMethodIds,
    direction: f.direction,
    tag: f.tag,
    text: f.text,
    hideTransfers: f.hideTransfers,
  };
}

function activeFilterCount() {
  let n = 0;
  if (filters.scope !== 'month') n += 1;
  if (filters.categoryIds.length) n += 1;
  if (filters.paymentMethodIds.length) n += 1;
  if (filters.direction) n += 1;
  if (filters.tag) n += 1;
  if (filters.text) n += 1;
  if (filters.hideTransfers) n += 1;
  return n;
}

/* ------------------------------------------------------------- the screen */

export async function renderTransactions({ navigate, query }) {
  // A query string can preset a filter, e.g. #/transactions?category=<id>
  if (query && query.get('category')) {
    filters = { ...emptyFilters(), categoryIds: [query.get('category')], scope: 'month' };
  }
  if (query && query.get('method')) {
    filters = { ...emptyFilters(), paymentMethodIds: [query.get('method')], scope: 'month' };
  }
  if (query && query.get('tag')) {
    filters = { ...emptyFilters(), tag: query.get('tag'), scope: 'all' };
  }

  const out = el('div', {});

  /* ------------------------------------------------------ search + filter */

  const searchInput = el('input', {
    type: 'search',
    placeholder: 'Search merchant, note or tag',
    value: filters.text,
    'aria-label': 'Search transactions',
  });
  searchInput.addEventListener('input', debounce(() => {
    filters.text = searchInput.value;
    reload();
  }, 220));

  const filterBtn = el('button', {
    class: 'btn', type: 'button',
    'aria-label': 'Filters',
    on: { click: () => openFilterSheet({ onApply: reload }) },
  }, [
    el('span', { html: icon('filter', { size: 18 }) }),
    el('span', { text: activeFilterCount() ? `Filters (${activeFilterCount()})` : 'Filters' }),
  ]);

  out.append(el('div', { class: 'flex mb-3' }, [
    el('div', { class: 'grow' }, [searchInput]),
    filterBtn,
  ]));

  /* ------------------------------------------------------- active chips */

  const chipBar = el('div', { class: 'chips mb-3' });
  out.append(chipBar);

  /* ------------------------------------------------------------ summary */

  const summaryCard = el('div', { class: 'card' });
  out.append(summaryCard);

  /* --------------------------------------------------------------- list */

  const listWrap = el('div', { class: 'card card--flush' });
  out.append(listWrap);

  const sentinel = el('div', { style: 'height:1px' });
  const loadMoreWrap = el('div', { style: 'padding:14px 16px' });
  out.append(loadMoreWrap, sentinel);

  /* -------------------------------------------------------- paging state */

  let offset = 0;
  let done = false;
  let loading = false;
  let lastDate = null;
  let dayGroup = null;
  let dayTotal = 0;
  let dayHeadNode = null;
  let shown = 0;
  let observer = null;

  function renderChips() {
    clear(chipBar);

    const scopeLabel = filters.scope === 'month'
      ? formatMonthLong(store.month)
      : filters.scope === 'all'
        ? 'All time'
        : `${formatDMY(filters.dateFrom)} – ${formatDMY(filters.dateTo)}`;

    chipBar.append(el('button', {
      class: 'chip chip--on', type: 'button', text: scopeLabel,
      on: { click: () => openFilterSheet({ onApply: reload }) },
    }));

    const removable = [];
    for (const id of filters.categoryIds) {
      removable.push([categoryPath(id), () => { filters.categoryIds = filters.categoryIds.filter((x) => x !== id); }]);
    }
    for (const id of filters.paymentMethodIds) {
      const m = store.methodsById.get(id);
      removable.push([m ? m.name : 'Method', () => { filters.paymentMethodIds = filters.paymentMethodIds.filter((x) => x !== id); }]);
    }
    if (filters.direction) {
      removable.push([filters.direction === 'debit' ? 'Expenses only' : 'Income only', () => { filters.direction = null; }]);
    }
    if (filters.tag) removable.push([`#${filters.tag}`, () => { filters.tag = null; }]);
    if (filters.hideTransfers) removable.push(['Transfers hidden', () => { filters.hideTransfers = false; }]);
    if (filters.text) removable.push([`“${filters.text}”`, () => { filters.text = ''; searchInput.value = ''; }]);

    for (const [label, remove] of removable) {
      chipBar.append(el('button', {
        class: 'chip', type: 'button',
        'aria-label': `Remove filter: ${label}`,
        on: { click: () => { remove(); reload(); } },
      }, [label, el('span', { html: icon('close', { size: 14 }), style: 'opacity:.7' })]));
    }

    if (activeFilterCount() > 0) {
      chipBar.append(el('button', {
        class: 'btn btn--ghost btn--sm', type: 'button', text: 'Clear all',
        on: { click: () => { resetTransactionFilters(); searchInput.value = ''; reload(); } },
      }));
    }
  }

  /**
   * The totals line. These are computed over the *whole* filtered set, not
   * just the page on screen, so the number does not change as you scroll.
   */
  async function renderSummary() {
    clear(summaryCard);

    // Accumulated with a cursor in the data layer — no array of records is
    // built, so this is the same cost at 100 transactions and at 100,000.
    const agg = await txns.aggregate(toRepoFilters());
    const net = agg.income - agg.spent;

    summaryCard.append(el('div', { class: 'kpis' }, [
      el('div', { class: 'kpi' }, [
        el('span', { class: 'kpi__label', text: 'Spent' }),
        el('div', { class: 'kpi__value', text: formatPaise(agg.spent, { decimals: false }) }),
        el('span', { class: 'kpi__foot', text: `${agg.spentCount} transaction${agg.spentCount === 1 ? '' : 's'}` }),
      ]),
      el('div', { class: 'kpi' }, [
        el('span', { class: 'kpi__label', text: 'Income' }),
        el('div', { class: 'kpi__value num--in', text: formatPaise(agg.income, { decimals: false }) }),
        el('span', { class: 'kpi__foot', text: `${agg.incomeCount} transaction${agg.incomeCount === 1 ? '' : 's'}` }),
      ]),
      el('div', { class: 'kpi' }, [
        el('span', { class: 'kpi__label', text: 'Net' }),
        el('div', {
          class: net >= 0 ? 'kpi__value num--in' : 'kpi__value num--over',
          text: formatPaise(net, { decimals: false }),
        }),
        el('span', {
          class: 'kpi__foot',
          text: agg.transferLegs > 0
            ? `${agg.transferLegs} transfer leg${agg.transferLegs === 1 ? '' : 's'} excluded`
            : 'income minus spending',
        }),
      ]),
    ]));
  }

  function startDay(dateISO, total) {
    dayHeadNode = el('div', { class: 'day-head' }, [
      el('span', { class: 'day-head__date', text: formatDayHeading(dateISO) }),
      el('span', { class: 'day-head__total', text: total }),
    ]);
    dayGroup = el('ul', { class: 'list' });
    listWrap.append(dayHeadNode, dayGroup);
  }

  function flushDayTotal() {
    if (!dayHeadNode) return;
    const spentLabel = dayTotal === 0 ? '—' : formatPaise(dayTotal, { decimals: false });
    dayHeadNode.lastChild.textContent = dayTotal === 0 ? 'no spending' : `${spentLabel} spent`;
  }

  async function loadPage() {
    if (loading || done) return;
    loading = true;
    clear(loadMoreWrap);
    loadMoreWrap.append(el('div', { class: 'center-pad' }, [el('span', { class: 'spinner', style: 'display:inline-block' })]));

    try {
      const page = await txns.page({ limit: PAGE_SIZE, offset, filters: toRepoFilters() });
      offset = page.nextOffset;
      done = page.done;

      for (const t of page.items) {
        if (t.date !== lastDate) {
          flushDayTotal();
          dayTotal = 0;
          lastDate = t.date;
          startDay(t.date, '');
        }
        if (countsAsSpending(t)) dayTotal += t.amount;
        dayGroup.append(transactionRow(t, { showDate: false }));
        shown += 1;
      }
      flushDayTotal();

      clear(loadMoreWrap);
      if (shown === 0 && done) {
        clear(listWrap);
        listWrap.append(renderEmpty());
      } else if (!done) {
        loadMoreWrap.append(el('button', {
          class: 'btn btn--block', type: 'button', text: 'Load more',
          on: { click: () => loadPage() },
        }));
      } else if (shown > 0) {
        loadMoreWrap.append(el('p', {
          class: 'center-pad text-sm mb-0',
          text: `${shown} transaction${shown === 1 ? '' : 's'} shown.`,
        }));
      }
    } catch (err) {
      console.error(err);
      clear(loadMoreWrap);
      loadMoreWrap.append(el('p', { class: 'field__error', text: 'Could not load more transactions.' }));
    } finally {
      loading = false;
    }
  }

  function renderEmpty() {
    const filtered = activeFilterCount() > 0;
    return emptyState({
      iconName: filtered ? 'search' : 'plus',
      title: filtered ? 'Nothing matches those filters' : 'No transactions yet',
      message: filtered
        ? 'Try widening the date range or clearing a filter.'
        : 'Your spending will appear here, newest first, grouped by day.',
      action: filtered
        ? el('button', {
          class: 'btn', type: 'button', style: 'margin-top:14px', text: 'Clear filters',
          on: { click: () => { resetTransactionFilters(); searchInput.value = ''; reload(); } },
        })
        : el('button', {
          class: 'btn btn--primary', type: 'button', style: 'margin-top:14px', text: 'Add a transaction',
          on: { click: () => openAddTransaction() },
        }),
    });
  }

  async function reload() {
    offset = 0;
    done = false;
    shown = 0;
    lastDate = null;
    dayGroup = null;
    dayHeadNode = null;
    dayTotal = 0;
    clear(listWrap);
    renderChips();
    await Promise.all([renderSummary(), loadPage()]);
  }

  // Infinite scroll, with the Load more button as the keyboard-accessible
  // fallback (and the only path when IntersectionObserver is unavailable).
  if ('IntersectionObserver' in window) {
    observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) loadPage();
    }, { rootMargin: '400px 0px' });
    observer.observe(sentinel);
    out.addEventListener('screen:teardown', () => observer.disconnect());
  }

  await reload();
  return out;
}

/* -------------------------------------------------------- filter sheet */

function openFilterSheet({ onApply }) {
  const draft = {
    ...filters,
    categoryIds: [...filters.categoryIds],
    paymentMethodIds: [...filters.paymentMethodIds],
  };

  const body = el('div', { class: 'stack-4' });

  // --- date scope
  const scopeSeg = el('div', { class: 'segment', role: 'group', 'aria-label': 'Date range' });
  const dateFields = el('div', { class: 'field-grid', hidden: draft.scope !== 'custom' });

  const fromInput = el('input', {
    type: 'date', value: draft.dateFrom || monthBounds(store.month, monthStartDay()).from,
    'aria-label': 'From date',
  });
  const toInput = el('input', {
    type: 'date', value: draft.dateTo || todayISO(), 'aria-label': 'To date',
  });
  dateFields.append(
    el('div', {}, [el('span', { class: 'field__label', text: 'From' }), fromInput]),
    el('div', {}, [el('span', { class: 'field__label', text: 'To' }), toInput]),
  );

  for (const [value, label] of [['month', 'This month'], ['all', 'All time'], ['custom', 'Custom']]) {
    scopeSeg.append(el('button', {
      type: 'button', text: label, 'aria-pressed': String(draft.scope === value),
      on: {
        click: () => {
          draft.scope = value;
          [...scopeSeg.children].forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === label)));
          dateFields.hidden = value !== 'custom';
        },
      },
    }));
  }

  body.append(el('div', {}, [
    el('span', { class: 'field__label', text: 'Date range' }),
    scopeSeg,
    el('div', { style: 'margin-top:12px' }, [dateFields]),
  ]));

  // --- direction
  const dirSeg = el('div', { class: 'segment', role: 'group', 'aria-label': 'Direction' });
  for (const [value, label] of [[null, 'Everything'], ['debit', 'Expenses'], ['credit', 'Income']]) {
    dirSeg.append(el('button', {
      type: 'button', text: label, 'aria-pressed': String(draft.direction === value),
      on: {
        click: () => {
          draft.direction = value;
          [...dirSeg.children].forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === label)));
        },
      },
    }));
  }
  body.append(el('div', {}, [el('span', { class: 'field__label', text: 'Type' }), dirSeg]));

  // --- transfers
  const hideBox = el('input', { type: 'checkbox', checked: draft.hideTransfers });
  hideBox.addEventListener('change', () => { draft.hideTransfers = hideBox.checked; });
  body.append(el('label', { class: 'check' }, [
    hideBox,
    el('span', { class: 'check__text' }, [
      'Hide transfers',
      el('small', { text: 'Transfers never count as income or expense; this just takes them out of the list.' }),
    ]),
  ]));

  // --- categories
  const catChips = el('div', { class: 'chips' });
  for (const c of pickableCategories('expense').concat(pickableCategories('income'))) {
    const chip = el('button', {
      class: 'chip', type: 'button',
      'aria-pressed': String(draft.categoryIds.includes(c.id)),
    }, [el('span', { class: 'chip__dot', style: `background:${c.colour}` }), `${c.icon} ${c.name}`]);
    chip.addEventListener('click', () => {
      const on = draft.categoryIds.includes(c.id);
      draft.categoryIds = on ? draft.categoryIds.filter((x) => x !== c.id) : [...draft.categoryIds, c.id];
      chip.setAttribute('aria-pressed', String(!on));
    });
    catChips.append(chip);
  }
  body.append(el('div', {}, [
    el('span', { class: 'field__label', text: 'Categories' }),
    el('div', { style: 'max-height:188px;overflow-y:auto;padding:2px' }, [catChips]),
  ]));

  // --- methods
  const methodChips = el('div', { class: 'chips' });
  for (const m of store.methods) {
    const chip = el('button', {
      class: 'chip', type: 'button',
      'aria-pressed': String(draft.paymentMethodIds.includes(m.id)),
    }, [el('span', { class: 'chip__dot', style: `background:${m.colour}` }), `${m.icon} ${m.name}`]);
    chip.addEventListener('click', () => {
      const on = draft.paymentMethodIds.includes(m.id);
      draft.paymentMethodIds = on
        ? draft.paymentMethodIds.filter((x) => x !== m.id)
        : [...draft.paymentMethodIds, m.id];
      chip.setAttribute('aria-pressed', String(!on));
    });
    methodChips.append(chip);
  }
  body.append(el('div', {}, [
    el('span', { class: 'field__label', text: 'Payment methods' }),
    methodChips,
  ]));

  // --- tag
  const tagWrap = el('div', {});
  body.append(tagWrap);
  txns.allTags().then((tags) => {
    if (tags.length === 0) return;
    const chips = el('div', { class: 'chips' });
    for (const tag of tags) {
      const chip = el('button', {
        class: 'chip', type: 'button', text: `#${tag}`,
        'aria-pressed': String(draft.tag === tag),
      });
      chip.addEventListener('click', () => {
        draft.tag = draft.tag === tag ? null : tag;
        [...chips.children].forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === `#${draft.tag}`)));
      });
      chips.append(chip);
    }
    tagWrap.append(el('span', { class: 'field__label', text: 'Tags' }), chips);
  });

  const handle = openSheet({
    title: 'Filter transactions',
    body,
    footer: [
      el('button', {
        class: 'btn', type: 'button', text: 'Clear all',
        on: {
          click: () => {
            resetTransactionFilters();
            handle.close(true);
            onApply();
          },
        },
      }),
      el('button', {
        class: 'btn btn--primary', type: 'button', text: 'Apply',
        on: {
          click: () => {
            if (draft.scope === 'custom') {
              draft.dateFrom = fromInput.value;
              draft.dateTo = toInput.value;
              if (draft.dateFrom > draft.dateTo) {
                const swap = draft.dateFrom; draft.dateFrom = draft.dateTo; draft.dateTo = swap;
              }
            }
            filters = draft;
            handle.close(true);
            onApply();
          },
        },
      }),
    ],
  });
}
