/**
 * ui/add-transaction.js — the fast-entry sheet.
 *
 * Speed is the feature here. A typical expense is:
 *   tap Add → type the amount → tap a category tile → tap Save
 * That is 3 taps plus the amount, because the date (today) and the payment
 * method (last used) are already filled in.
 *
 * The same sheet handles expense, income and transfer, and doubles as the
 * editor for an existing transaction.
 */

import {
  el, frag, icon, field, toast, openSheet, confirmDialog, announce, debounce, tintStyle,
  clear
} from './dom.js';
import { parseAmountToPaise, formatPaise, MoneyParseError, sum } from '../money.js';
import { todayISO, addDays, formatDMY, isValidISO, formatDayHeading } from '../dates.js';
import { txns, merchants, settings as settingsRepo, ValidationError } from '../repo.js';
import {
  store, refreshCaches, emitChange, activeMethods, defaultMethodId, pickableCategories,
  pickableCategoriesByUsefulness, categoryPath, categoryName
} from '../store.js';
import { CAT_UNCATEGORISED } from '../constants.js';

/* ------------------------------------------------- frequent categories */

let frequentCache = { at: 0, byKind: {} };

/**
 * Categories the user actually uses, most-used first, from the last 300
 * transactions. Cached for a minute so reopening the sheet is instant.
 */
async function frequentCategoryIds(kind) {
  const fresh = Date.now() - frequentCache.at < 60000;
  if (fresh && frequentCache.byKind[kind]) return frequentCache.byKind[kind];

  const { items } = await txns.page({ limit: 300, offset: 0, filters: {} });
  const counts = new Map();
  for (const t of items) {
    const ids = t.splits && t.splits.length ? t.splits.map((s) => s.categoryId) : [t.categoryId];
    for (const id of ids) {
      const cat = store.categoriesById.get(id);
      if (!cat || cat.isSystem || cat.isArchived || cat.kind !== kind) continue;
      counts.set(id, (counts.get(id) || 0) + 1);
    }
  }
  const ordered = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);

  if (!fresh) frequentCache = { at: Date.now(), byKind: {} };
  frequentCache.byKind[kind] = ordered;
  return ordered;
}

export function invalidateFrequentCache() {
  frequentCache = { at: 0, byKind: {} };
}

/* ----------------------------------------------------------- the sheet */

/**
 * Open the add/edit sheet.
 * @param {object} [opts]
 * @param {object} [opts.existing]  transaction to edit
 * @param {'expense'|'income'|'transfer'} [opts.mode]
 * @param {string} [opts.date]      prefill date
 * @param {string} [opts.categoryId] prefill category
 */
export async function openAddTransaction(opts = {}) {
  if (activeMethods().length === 0) {
    toast('Add a payment method first — Settings → Payment methods.', { type: 'error' });
    return null;
  }

  const existing = opts.existing || null;
  const isEdit = Boolean(existing);

  let mode = opts.mode
    || (existing
      ? (existing.transferGroupId ? 'transfer' : existing.direction === 'credit' ? 'income' : 'expense')
      : 'expense');

  // ---------------------------------------------------------------- state
  const state = {
    amountText: existing ? rupeesText(existing.amount) : '',
    date: existing ? existing.date : (opts.date || todayISO()),
    categoryId: existing ? existing.categoryId : (opts.categoryId || null),
    paymentMethodId: existing ? existing.paymentMethodId : defaultMethodId(),
    toMethodId: null,
    merchant: existing ? (existing.merchant || '') : '',
    note: existing ? (existing.note || '') : '',
    tags: existing ? [...(existing.tags || [])] : [],
    excludeFromBudget: existing ? Boolean(existing.excludeFromBudget) : false,
    splits: existing && existing.splits ? existing.splits.map((s) => ({ ...s })) : null,
    linkedTransactionId: existing ? existing.linkedTransactionId || null : null,
    showAllCategories: false,
    categorySearch: '',
  };

  if (mode === 'transfer' && existing && existing.transferGroupId) {
    const legs = await txns.transferLegs(existing.transferGroupId);
    const out = legs.find((l) => l.direction === 'debit');
    const inn = legs.find((l) => l.direction === 'credit');
    state.paymentMethodId = out ? out.paymentMethodId : state.paymentMethodId;
    state.toMethodId = inn ? inn.paymentMethodId : null;
  } else if (mode === 'transfer') {
    const active = activeMethods();
    state.toMethodId = (active.find((m) => m.id !== state.paymentMethodId) || {}).id || null;
  }

  // ---------------------------------------------------------------- nodes
  const amountInput = el('input', {
    type: 'text',
    inputmode: 'decimal',
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
    enterkeyhint: 'done',
    placeholder: '0.00',
    value: state.amountText,
    'aria-label': 'Amount in rupees',
    'data-autofocus': '',
    id: 'tx-amount',
  });

  const amountError = el('span', { class: 'field__error', role: 'alert', hidden: true });
  const body = el('div', { class: 'stack-4' });
  const errorSummary = el('div', { class: 'hint hint--warn', role: 'alert', hidden: true });

  const saveBtn = el('button', { class: 'btn btn--primary', type: 'button', text: isEdit ? 'Save changes' : 'Save' });
  const againBtn = el('button', { class: 'btn', type: 'button', text: 'Save & add another' });

  const handle = openSheet({
    title: isEdit ? 'Edit transaction' : 'Add transaction',
    body,
    footer: isEdit ? [saveBtn] : [againBtn, saveBtn],
    closeLabel: 'Discard and close',
  });

  /* ------------------------------------------------------------- render */

  function renderModeTabs() {
    if (isEdit) return null; // changing an expense into a transfer mid-edit is a trap
    const tab = (value, label) => el('button', {
      type: 'button',
      text: label,
      'aria-pressed': String(mode === value),
      on: {
        click: () => {
          if (mode === value) return;
          mode = value;
          state.categoryId = null;
          state.splits = null;
          render();
          amountInput.focus();
        },
      },
    });
    return el('div', { class: 'segment', role: 'group', 'aria-label': 'Transaction type' }, [
      tab('expense', 'Expense'),
      tab('income', 'Income'),
      tab('transfer', 'Transfer'),
    ]);
  }

  function renderAmount() {
    return el('div', {}, [
      el('label', { class: 'field__label', for: 'tx-amount', text: mode === 'income' ? 'Amount received' : 'Amount' }),
      el('div', { class: 'amount-input' }, [
        el('span', { class: 'amount-input__symbol', text: '₹', 'aria-hidden': 'true' }),
        amountInput,
      ]),
      amountError,
    ]);
  }

  function renderDate() {
    const dateInput = el('input', {
      type: 'date',
      value: state.date,
      max: addDays(todayISO(), 365),
      'aria-label': 'Date',
      on: {
        change: (e) => {
          if (isValidISO(e.target.value)) { state.date = e.target.value; render(); }
        },
      },
    });

    const quick = (label, value) => el('button', {
      class: 'chip',
      type: 'button',
      text: label,
      'aria-pressed': String(state.date === value),
      on: { click: () => { state.date = value; render(); } },
    });

    return el('div', { class: 'field' }, [
      el('span', { class: 'field__label', text: `Date — ${formatDMY(state.date)}` }),
      el('div', { class: 'chips mb-2' }, [
        quick('Today', todayISO()),
        quick('Yesterday', addDays(todayISO(), -1)),
        quick('2 days ago', addDays(todayISO(), -2)),
      ]),
      dateInput,
    ]);
  }

  function renderMethods(selectedId, onPick, labelText) {
    const active = activeMethods();
    return el('div', { class: 'field' }, [
      el('span', { class: 'field__label', text: labelText }),
      el('div', { class: 'chips chips--scroll', role: 'group', 'aria-label': labelText },
        active.map((m) => el('button', {
          class: 'chip',
          type: 'button',
          'aria-pressed': String(selectedId === m.id),
          on: { click: () => onPick(m.id) },
        }, [
          el('span', { class: 'chip__dot', style: `background:${m.colour}` }),
          `${m.icon} ${m.name}${m.last4 ? ` ····${m.last4}` : ''}`,
        ]))),
    ]);
  }

  function renderCategoryPicker() {
    const kind = mode === 'income' ? 'income' : 'expense';
    const all = pickableCategories(kind);
    const wrap = el('div', { class: 'field' });

    const header = el('div', { class: 'flex-between mb-2' }, [
      el('span', {
        class: 'field__label',
        style: 'margin:0',
        text: state.categoryId ? `Category — ${categoryPath(state.categoryId)}` : 'Category',
      }),
      el('button', {
        class: 'btn btn--ghost btn--sm',
        type: 'button',
        text: state.showAllCategories ? 'Show fewer' : 'All categories',
        on: {
          click: () => { state.showAllCategories = !state.showAllCategories; state.categorySearch = ''; render(); },
        },
      }),
    ]);
    wrap.append(header);

    if (state.showAllCategories) {
      const search = el('input', {
        type: 'search',
        placeholder: 'Search categories',
        value: state.categorySearch,
        'aria-label': 'Search categories',
        on: { input: debounce((e) => { state.categorySearch = e.target.value; renderGrid(); }, 120) },
      });
      wrap.append(el('div', { class: 'mb-3' }, [search]));
    }

    const grid = el('div', { class: 'cat-grid' });
    wrap.append(grid);

    function tile(cat) {
      return el('button', {
        class: 'cat-tile',
        type: 'button',
        'aria-pressed': String(state.categoryId === cat.id),
        title: categoryPath(cat.id),
        on: {
          click: () => {
            state.categoryId = cat.id;
            if (state.splits) state.splits = null;
            render();
          },
        },
      }, [
        el('span', { class: 'cat-tile__icon', style: tintStyle(cat.colour), text: cat.icon }),
        el('span', { class: 'cat-tile__name', text: cat.name }),
      ]);
    }

    function renderGrid() {
      clear(grid);
      const q = state.categorySearch.trim().toLowerCase();

      let list;
      if (state.showAllCategories) {
        list = q
          ? all.filter((c) => c.name.toLowerCase().includes(q) || categoryPath(c.id).toLowerCase().includes(q))
          : all;
      } else {
        list = quickPicks(kind).map((id) => store.categoriesById.get(id)).filter(Boolean);
      }

      if (list.length === 0) {
        grid.append(el('p', { class: 'hint', style: 'grid-column:1/-1', text: 'No category matches that search.' }));
        return;
      }
      for (const c of list) grid.append(tile(c));

      if (!state.showAllCategories) {
        grid.append(el('button', {
          class: 'cat-tile',
          type: 'button',
          on: { click: () => { state.showAllCategories = true; render(); } },
        }, [
          el('span', { class: 'cat-tile__icon', style: tintStyle('#6B6459'), html: icon('search', { size: 16 }) }),
          el('span', { class: 'cat-tile__name', text: 'More' }),
        ]));
      }
    }

    renderGrid();
    return wrap;
  }

  function renderMerchant() {
    const input = el('input', {
      type: 'text',
      value: state.merchant,
      placeholder: mode === 'income' ? 'Who paid you?' : 'Where did you spend?',
      autocomplete: 'off',
      autocapitalize: 'words',
      enterkeyhint: 'done',
      'aria-label': 'Merchant',
      'aria-autocomplete': 'list',
      id: 'tx-merchant',
    });
    const list = el('div', { class: 'suggest', role: 'listbox', 'aria-label': 'Merchant suggestions' });

    const refresh = debounce(async () => {
      clear(list);
      const q = input.value.trim();
      if (q.length < 1) return;
      const found = await merchants.suggest(q, 6);
      const exact = found.filter((m) => m.nameLower !== q.toLowerCase());
      for (const m of exact) {
        list.append(el('button', {
          type: 'button',
          role: 'option',
          on: {
            click: () => {
              // Selecting a known merchant prefills its usual category and method.
              state.merchant = m.name;
              if (m.lastCategoryId && store.categoriesById.has(m.lastCategoryId)) {
                const cat = store.categoriesById.get(m.lastCategoryId);
                const wantKind = mode === 'income' ? 'income' : 'expense';
                if (cat.kind === wantKind && !cat.isArchived) state.categoryId = m.lastCategoryId;
              }
              if (m.lastPaymentMethodId && store.methodsById.has(m.lastPaymentMethodId)) {
                const pm = store.methodsById.get(m.lastPaymentMethodId);
                if (pm.isActive !== false) state.paymentMethodId = m.lastPaymentMethodId;
              }
              render();
              announce(`${m.name} selected. Category ${categoryName(state.categoryId)}.`);
            },
          },
        }, [
          el('span', { class: 'truncate', text: m.name }),
          el('span', {
            class: 'suggest__meta',
            text: m.lastCategoryId && store.categoriesById.has(m.lastCategoryId)
              ? `${categoryName(m.lastCategoryId)} · ${m.count}×`
              : `${m.count}×`,
          }),
        ]));
      }
    }, 140);

    input.addEventListener('input', () => { state.merchant = input.value; refresh(); });
    input.addEventListener('blur', () => window.setTimeout(() => clear(list), 160));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { clear(list); e.stopPropagation(); }
      if (e.key === 'ArrowDown') {
        const first = list.querySelector('button');
        if (first) { e.preventDefault(); first.focus(); }
      }
    });

    return field(mode === 'income' ? 'From (optional)' : 'Merchant (optional)',
      el('div', { class: 'autocomplete' }, [input, list]), { id: 'tx-merchant' });
  }

  function renderSplits() {
    if (mode === 'transfer') return null;

    const parent = safeParse(state.amountText);
    const splitTotal = state.splits ? sum(state.splits.map((s) => s.amount)) : 0;
    const remaining = (parent || 0) - splitTotal;

    const toggle = el('button', {
      class: 'btn btn--ghost btn--sm',
      type: 'button',
      text: state.splits ? 'Remove split' : 'Split across categories',
      on: {
        click: () => {
          if (state.splits) { state.splits = null; }
          else {
            state.splits = [
              { categoryId: state.categoryId || (pickableCategories(mode === 'income' ? 'income' : 'expense')[0] || {}).id, amount: parent || 0 },
            ];
          }
          render();
        },
      },
    });

    if (!state.splits) return el('div', {}, [toggle]);

    const rows = state.splits.map((split, i) => {
      const catSelect = el('select', { 'aria-label': `Split ${i + 1} category` },
        pickableCategories(mode === 'income' ? 'income' : 'expense').map((c) => el('option', {
          value: c.id, text: categoryPath(c.id), selected: c.id === split.categoryId,
        })));
      catSelect.addEventListener('change', (e) => { split.categoryId = e.target.value; render(); });

      const amtInput = el('input', {
        type: 'text', inputmode: 'decimal', value: split.amount ? rupeesText(split.amount) : '',
        placeholder: '0.00', 'aria-label': `Split ${i + 1} amount`,
      });
      amtInput.addEventListener('input', (e) => {
        split.amount = safeParse(e.target.value) || 0;
        updateSplitFoot();
      });

      return el('div', { class: 'flex', style: 'gap:8px;align-items:flex-end' }, [
        el('div', { class: 'grow' }, [catSelect]),
        el('div', { style: 'width:116px' }, [amtInput]),
        el('button', {
          class: 'icon-btn', type: 'button', html: icon('trash', { size: 18 }),
          'aria-label': `Remove split ${i + 1}`,
          disabled: state.splits.length <= 1,
          on: {
            click: () => {
              state.splits.splice(i, 1);
              if (state.splits.length === 0) state.splits = null;
              render();
            },
          },
        }),
      ]);
    });

    const foot = el('p', { class: 'hint mb-0' });
    function updateSplitFoot() {
      const total = sum(state.splits.map((s) => s.amount));
      const left = (safeParse(state.amountText) || 0) - total;
      foot.textContent = left === 0
        ? `Parts add up exactly to ${formatPaise(total)}.`
        : left > 0
          ? `${formatPaise(left)} still to allocate.`
          : `${formatPaise(-left)} more than the transaction amount.`;
      foot.className = left === 0 ? 'hint mb-0' : 'field__error';
    }
    updateSplitFoot();

    return el('div', { class: 'card', style: 'margin-bottom:0;background:var(--surface-2)' }, [
      el('div', { class: 'flex-between mb-3' }, [el('h3', { text: 'Split' }), toggle]),
      el('div', { class: 'stack' }, rows),
      el('div', { class: 'flex-between', style: 'margin-top:12px' }, [
        el('button', {
          class: 'btn btn--sm', type: 'button', text: '+ Add part',
          on: {
            click: () => {
              const left = Math.max(0, (safeParse(state.amountText) || 0) - sum(state.splits.map((s) => s.amount)));
              const pool = pickableCategories(mode === 'income' ? 'income' : 'expense');
              const used = new Set(state.splits.map((s) => s.categoryId));
              const next = pool.find((c) => !used.has(c.id)) || pool[0];
              state.splits.push({ categoryId: next ? next.id : CAT_UNCATEGORISED, amount: left });
              render();
            },
          },
        }),
        foot,
      ]),
    ]);
  }

  function renderExtras() {
    const tagsInput = el('input', {
      type: 'text',
      value: state.tags.join(', '),
      placeholder: 'e.g. work, trip-goa',
      autocapitalize: 'none',
      'aria-label': 'Tags, comma separated',
      on: {
        input: (e) => {
          state.tags = e.target.value.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
        },
      },
    });

    const noteInput = el('textarea', {
      placeholder: 'Anything worth remembering',
      'aria-label': 'Note',
      on: { input: (e) => { state.note = e.target.value; } },
    });
    noteInput.value = state.note;

    const excludeBox = el('input', {
      type: 'checkbox',
      checked: state.excludeFromBudget,
      on: { change: (e) => { state.excludeFromBudget = e.target.checked; } },
    });

    return el('details', { class: 'card', style: 'margin-bottom:0' }, [
      el('summary', { style: 'cursor:pointer;font-weight:600;font-size:0.92rem;min-height:28px' },
        ['More details', el('span', { class: 'text-muted text-sm', text: '  note, tags, exclude' })]),
      el('div', { style: 'margin-top:16px' }, [
        field('Note', noteInput),
        field('Tags', tagsInput, { hint: 'Comma separated. Useful for grouping a trip or a reimbursable claim.' }),
        mode !== 'transfer' && el('label', { class: 'check' }, [
          excludeBox,
          el('span', { class: 'check__text' }, [
            'Leave out of budgets',
            el('small', { text: 'The transaction is still recorded and still shows in the list — it just does not count towards any budget or spending total.' }),
          ]),
        ]),
      ]),
    ]);
  }

  function renderTransferNotice() {
    return el('div', { class: 'hint hint--warn', style: 'display:flex;gap:10px;align-items:flex-start' }, [
      el('span', { html: icon('info', { size: 18 }), style: 'flex:0 0 auto;margin-top:1px' }),
      el('span', { text: 'A transfer moves your own money between two methods — a cash withdrawal, topping up a wallet, or paying a credit-card bill. It is recorded as two linked legs and counts as neither income nor expense, so it never touches a budget.' }),
    ]);
  }

  let frequentIds = {};

  /**
   * The ids shown on the first screen of the category grid: the ones this
   * person actually uses, then the seeded order to fill the remaining tiles,
   * and the current selection is always among them so it stays visible.
   */
  function quickPicks(kind) {
    const pool = pickableCategoriesByUsefulness(kind);
    const poolIds = new Set(pool.map((c) => c.id));

    const picked = (frequentIds[kind] || []).filter((id) => poolIds.has(id));
    for (const c of pool) {
      if (picked.length >= 11) break;
      if (!picked.includes(c.id)) picked.push(c.id);
    }
    if (state.categoryId && poolIds.has(state.categoryId) && !picked.includes(state.categoryId)) {
      picked.unshift(state.categoryId);
    }
    return picked.slice(0, 11);
  }

  function render() {
    clear(body);
    errorSummary.hidden = true;

    const children = [];
    const tabs = renderModeTabs();
    if (tabs) children.push(tabs);
    children.push(errorSummary);
    children.push(renderAmount());

    if (mode === 'transfer') {
      children.push(renderTransferNotice());
      children.push(renderMethods(state.paymentMethodId, (id) => {
        state.paymentMethodId = id;
        if (state.toMethodId === id) {
          state.toMethodId = (activeMethods().find((m) => m.id !== id) || {}).id || null;
        }
        render();
      }, 'From'));
      children.push(renderMethods(state.toMethodId, (id) => {
        state.toMethodId = id;
        if (state.paymentMethodId === id) {
          state.paymentMethodId = (activeMethods().find((m) => m.id !== id) || {}).id || null;
        }
        render();
      }, 'To'));
      children.push(renderDate());
      children.push(renderExtras());
    } else {
      children.push(renderCategoryPicker());
      children.push(renderMethods(state.paymentMethodId, (id) => { state.paymentMethodId = id; render(); },
        mode === 'income' ? 'Received in' : 'Paid with'));
      children.push(renderDate());
      children.push(renderMerchant());
      children.push(renderSplits());
      children.push(renderExtras());
    }

    body.append(frag(children));
  }

  frequentIds = {
    expense: await frequentCategoryIds('expense'),
    income: await frequentCategoryIds('income'),
  };

  // Preselect a category so Save is always reachable: the most-used one once
  // there is history, otherwise the first of the seeded order. Without this a
  // brand-new user would hit "Choose a category" on their first save.
  if (!state.categoryId && mode !== 'transfer') {
    const picks = quickPicks(mode === 'income' ? 'income' : 'expense');
    state.categoryId = picks.length ? picks[0] : null;
  }

  render();
  window.requestAnimationFrame(() => amountInput.focus());

  /* --------------------------------------------------------------- save */

  amountInput.addEventListener('input', () => {
    state.amountText = amountInput.value;
    amountError.hidden = true;
    amountInput.removeAttribute('aria-invalid');
  });
  amountInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); doSave({ again: false }); }
  });

  saveBtn.addEventListener('click', () => doSave({ again: false }));
  againBtn.addEventListener('click', () => doSave({ again: true }));

  function fail(message, node) {
    errorSummary.textContent = message;
    errorSummary.hidden = false;
    announce(message, { assertive: true });
    if (node) { node.setAttribute('aria-invalid', 'true'); node.focus(); }
    return null;
  }

  async function doSave({ again }) {
    let amount;
    try {
      amount = parseAmountToPaise(state.amountText);
    } catch (err) {
      if (err instanceof MoneyParseError) {
        amountError.textContent = 'Enter an amount like 250 or 1250.50';
        amountError.hidden = false;
        return fail('Enter a valid amount.', amountInput);
      }
      throw err;
    }
    if (amount <= 0) {
      amountError.textContent = 'The amount must be more than zero.';
      amountError.hidden = false;
      return fail('The amount must be more than zero.', amountInput);
    }

    if (!state.paymentMethodId) return fail('Choose a payment method.');

    saveBtn.disabled = true;
    againBtn.disabled = true;

    try {
      if (mode === 'transfer') {
        if (!state.toMethodId) return fail('Choose where the money is going.');
        if (state.toMethodId === state.paymentMethodId) return fail('Pick two different payment methods.');

        if (isEdit && existing.transferGroupId) {
          const legs = await txns.transferLegs(existing.transferGroupId);
          for (const leg of legs) {
            await txns.update(leg.id, {
              date: state.date,
              amount,
              note: state.note,
              merchant: state.merchant,
              tags: state.tags,
              paymentMethodId: leg.direction === 'debit' ? state.paymentMethodId : state.toMethodId,
            });
          }
        } else {
          await txns.createTransfer({
            date: state.date,
            amount,
            fromMethodId: state.paymentMethodId,
            toMethodId: state.toMethodId,
            note: state.note,
            merchant: state.merchant,
          });
        }
        announce(`Transfer of ${formatPaise(amount)} saved.`);
        toast(`Transfer of ${formatPaise(amount)} saved`, { type: 'ok' });
      } else {
        if (!state.categoryId) return fail('Choose a category.');

        let splits = null;
        if (state.splits) {
          splits = state.splits.filter((s) => s.categoryId && s.amount > 0);
          const total = sum(splits.map((s) => s.amount));
          if (total !== amount) {
            return fail(`The split parts add up to ${formatPaise(total)}, but the transaction is ${formatPaise(amount)}. They must match exactly.`);
          }
        }

        const payload = {
          date: state.date,
          amount,
          direction: mode === 'income' ? 'credit' : 'debit',
          paymentMethodId: state.paymentMethodId,
          categoryId: state.categoryId,
          merchant: state.merchant,
          note: state.note,
          tags: state.tags,
          splits,
          excludeFromBudget: state.excludeFromBudget,
          linkedTransactionId: state.linkedTransactionId,
        };

        if (isEdit) {
          await txns.update(existing.id, payload);
          announce(`Transaction updated: ${formatPaise(amount)} in ${categoryName(state.categoryId)}.`);
          toast('Transaction updated', { type: 'ok' });
        } else {
          await txns.create(payload);
          announce(`Saved ${formatPaise(amount)} in ${categoryName(state.categoryId)}.`);
          toast(`${formatPaise(amount)} · ${categoryName(state.categoryId)} saved`, { type: 'ok' });
        }

        // Remember the method for next time — this is what makes it 3 taps.
        if (state.paymentMethodId !== (store.settings || {}).defaultPaymentMethodId) {
          await settingsRepo.patch({ defaultPaymentMethodId: state.paymentMethodId });
          await refreshCaches();
        }
      }

      invalidateFrequentCache();
      emitChange('transactions');

      if (again && !isEdit) {
        state.amountText = '';
        state.merchant = '';
        state.note = '';
        state.splits = null;
        amountInput.value = '';
        render();
        window.requestAnimationFrame(() => amountInput.focus());
      } else {
        handle.close(true);
      }
    } catch (err) {
      console.error(err);
      const message = err instanceof ValidationError ? err.message : 'Could not save that — nothing was changed.';
      fail(message);
    } finally {
      saveBtn.disabled = false;
      againBtn.disabled = false;
    }
  }

  return handle.done;
}

/* --------------------------------------------------------- view / delete */

/** Detail sheet for one transaction, with edit and delete. */
export async function openTransactionDetail(transaction) {
  const t = await txns.get(transaction.id) || transaction;
  const isTransferLeg = Boolean(t.transferGroupId);
  const method = store.methodsById.get(t.paymentMethodId);

  const rows = [
    ['Amount', formatPaise(t.amount)],
    ['Type', isTransferLeg ? 'Transfer' : t.direction === 'credit' ? 'Income' : 'Expense'],
    ['Date', `${formatDMY(t.date)} · ${formatDayHeading(t.date)}`],
    ['Category', isTransferLeg ? 'Transfer (not budgeted)' : categoryPath(t.categoryId)],
    [isTransferLeg ? (t.direction === 'debit' ? 'From' : 'To') : 'Payment method',
      method ? `${method.icon} ${method.name}${method.last4 ? ` ····${method.last4}` : ''}` : 'Deleted method'],
  ];
  if (t.merchant) rows.push(['Merchant', t.merchant]);
  if (t.note) rows.push(['Note', t.note]);
  if ((t.tags || []).length) rows.push(['Tags', t.tags.join(', ')]);
  if (t.excludeFromBudget) rows.push(['Budget', 'Left out of budgets']);
  if (t.recurringRuleId) rows.push(['Created by', 'A recurring rule']);

  const body = el('div', {}, [
    el('div', { class: 'card', style: 'margin-bottom:16px;text-align:center' }, [
      el('div', {
        class: t.direction === 'credit' && !isTransferLeg ? 'num num--huge num--in' : 'num num--huge',
        style: 'text-align:center',
        text: formatPaise(t.amount),
      }),
      el('div', { class: 'label', style: 'text-align:center;margin-top:4px', text: isTransferLeg ? 'Transfer' : categoryPath(t.categoryId) }),
    ]),
    el('ul', { class: 'card card--flush list', style: 'margin-bottom:16px' },
      rows.map(([k, v]) => el('li', { class: 'row row--static' }, [
        el('span', { class: 'label grow', text: k }),
        el('span', { style: 'font-weight:550;text-align:right', text: v }),
      ]))),
    t.splits && t.splits.length ? el('div', {}, [
      el('h3', { class: 'section-title', text: 'Split across' }),
      el('ul', { class: 'card card--flush list' }, t.splits.map((s) => el('li', { class: 'row row--static' }, [
        el('span', { class: 'row__icon', style: tintStyle(store.categoriesById.get(s.categoryId) ? store.categoriesById.get(s.categoryId).colour : '#6B6459'), text: store.categoriesById.get(s.categoryId) ? store.categoriesById.get(s.categoryId).icon : '•' }),
        el('span', { class: 'grow', text: categoryPath(s.categoryId) }),
        el('span', { class: 'num', text: formatPaise(s.amount) }),
      ]))),
    ]) : null,
    isTransferLeg ? el('p', { class: 'hint', style: 'margin-top:16px' , text: 'This is one leg of a transfer. Deleting it removes both legs, because half a transfer would silently become an expense.' }) : null,
  ]);

  const handle = openSheet({
    title: 'Transaction',
    body,
    footer: [
      el('button', {
        class: 'btn btn--danger', type: 'button', html: `${icon('trash', { size: 18 })}<span>Delete</span>`,
        on: {
          click: async () => {
            const ok = await confirmDialog({
              title: 'Delete this transaction?',
              message: isTransferLeg
                ? `Both legs of this ${formatPaise(t.amount)} transfer will be deleted.`
                : `${formatPaise(t.amount)} in ${categoryPath(t.categoryId)} on ${formatDMY(t.date)} will be deleted.`,
              detail: 'This cannot be undone.',
              confirmLabel: 'Delete',
            });
            if (!ok) return;
            const n = await txns.remove(t.id, { wholeTransfer: true });
            invalidateFrequentCache();
            emitChange('transactions');
            announce(n > 1 ? 'Transfer deleted, both legs.' : 'Transaction deleted.');
            toast(n > 1 ? 'Transfer deleted' : 'Transaction deleted');
            handle.close('deleted');
          },
        },
      }),
      el('button', {
        class: 'btn btn--primary', type: 'button', html: `${icon('edit', { size: 18 })}<span>Edit</span>`,
        on: {
          click: async () => {
            handle.close('edit');
            await openAddTransaction({ existing: t });
          },
        },
      }),
    ],
  });

  return handle.done;
}

/* ----------------------------------------------------------------- utils */

/** Integer paise -> an editable rupee string, without float drift. */
export function rupeesText(paise) {
  const s = String(Math.abs(Math.trunc(paise || 0))).padStart(3, '0');
  const rupees = s.slice(0, -2);
  const frac = s.slice(-2);
  return frac === '00' ? rupees : `${rupees}.${frac}`;
}

function safeParse(text) {
  try { return parseAmountToPaise(text); } catch { return null; }
}
