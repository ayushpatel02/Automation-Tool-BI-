/**
 * ui/screen-settings.js — settings and everything reached from it:
 * payment methods, categories, recurring rules, data (export/import/reset)
 * and the optional PIN lock.
 *
 * Every destructive action here goes through confirmDialog, and the two that
 * cannot be undone (replace-on-import, reset everything) require the user to
 * type a word.
 */

import {
  el, frag, icon, emptyState, confirmDialog, toast, openSheet, clear, field, announce,
  tintStyle, downloadBlob, pickFile
} from './dom.js';
import { formatPaise, parseAmountToPaise } from '../money.js';
import {
  todayISO, formatDMY, formatLong, nowISOStamp, DAY_SHORT, MONTH_NAMES
} from '../dates.js';
import {
  settings as settingsRepo, methods as methodRepo, categories as catRepo, txns, recurring,
  data as dataRepo, ValidationError
} from '../repo.js';
import { storageEstimate, requestPersistence } from '../db.js';
import {
  store, refreshCaches, emitChange, applyTheme, categoryPath, activeMethods,
  pickableCategories
} from '../store.js';
import {
  PAYMENT_TYPES, paymentTypeLabel, SWATCHES, APP_NAME, CAT_UNCATEGORISED
} from '../constants.js';
import { methodBalance, creditCardOutstanding } from '../budget.js';
import { hashPin, isValidPin, pinSupported } from '../pin.js';
import { rupeesText } from './add-transaction.js';
import { invalidateFrequentCache } from './add-transaction.js';

/* ============================================================ main screen */

export async function renderSettings({ navigate }) {
  const out = el('div', {});
  const s = store.settings;
  const txnCount = await txns.count();

  /* ------------------------------------------------------------ appearance */

  const themeSeg = el('div', { class: 'segment', role: 'group', 'aria-label': 'Theme' });
  for (const [value, label] of [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]) {
    themeSeg.append(el('button', {
      type: 'button', text: label, 'aria-pressed': String((s.theme || 'system') === value),
      on: {
        click: async () => {
          await settingsRepo.patch({ theme: value });
          await refreshCaches();
          applyTheme(value);
          [...themeSeg.children].forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === label)));
          announce(`Theme set to ${label.toLowerCase()}.`);
        },
      },
    }));
  }

  out.append(el('div', { class: 'card' }, [
    el('h2', { class: 'mb-3', text: 'Appearance' }),
    el('span', { class: 'field__label', text: 'Theme' }),
    themeSeg,
  ]));

  /* ----------------------------------------------------------- navigation */

  out.append(el('h3', { class: 'section-title', text: 'Your setup' }));
  out.append(el('ul', { class: 'card card--flush list' }, [
    linkRow('wallet', 'Payment methods', `${store.methods.length} set up`, () => navigate('#/settings/methods')),
    linkRow('tag', 'Categories', `${store.categories.filter((c) => !c.isSystem).length} categories`, () => navigate('#/settings/categories')),
    linkRow('repeat', 'Recurring transactions', 'Rent, EMI, subscriptions', () => navigate('#/settings/recurring')),
  ]));

  out.append(el('h3', { class: 'section-title', text: 'Your data' }));
  out.append(el('ul', { class: 'card card--flush list' }, [
    linkRow('download', 'Backup, export and import',
      s.lastExportAt ? `Last exported ${formatLong(s.lastExportAt.slice(0, 10))}` : 'Never exported',
      () => navigate('#/settings/data')),
    linkRow('lock', 'App lock',
      s.pinEnabled ? 'PIN on' : 'Off',
      () => navigate('#/settings/security')),
  ]));

  /* ------------------------------------------------------- budget cycle */

  const startDayInput = el('select', { 'aria-label': 'Budget month starts on' },
    [el('option', { value: '1', text: '1st — the calendar month', selected: (s.monthStartDay || 1) === 1 })]
      .concat(Array.from({ length: 27 }, (_, i) => {
        const day = i + 2;
        return el('option', { value: String(day), text: `${ordinal(day)} — salary-style cycle`, selected: (s.monthStartDay || 1) === day });
      })));

  startDayInput.addEventListener('change', async () => {
    const day = Number(startDayInput.value);
    const ok = await confirmDialog({
      title: 'Change the budget cycle?',
      message: day === 1
        ? 'Budget months will run from the 1st to the last day of each calendar month.'
        : `Budget months will run from the ${ordinal(day)} of one month to the ${ordinal(day - 1 || 28)} of the next.`,
      detail: 'No transactions change — only which month each one is counted in, and therefore what your budgets compare against.',
      confirmLabel: 'Change cycle',
      danger: false,
    });
    if (!ok) { startDayInput.value = String(s.monthStartDay || 1); return; }
    await settingsRepo.patch({ monthStartDay: day });
    await refreshCaches();
    emitChange('settings');
    toast('Budget cycle updated', { type: 'ok' });
  });

  out.append(el('h3', { class: 'section-title', text: 'Budget cycle' }));
  out.append(el('div', { class: 'card' }, [
    field('The budget month starts on', startDayInput, {
      hint: 'Leave this on the 1st for calendar months. Change it if your money arrives on a fixed day and you think in salary-to-salary cycles.',
    }),
  ]));

  /* ------------------------------------------------------------- about */

  const estimate = await storageEstimate();
  out.append(el('h3', { class: 'section-title', text: 'About' }));
  out.append(el('ul', { class: 'card card--flush list' }, [
    infoRow('Transactions stored', String(txnCount)),
    infoRow('Currency', 'Indian Rupee (₹) · amounts stored in whole paise'),
    infoRow('Storage used', estimate && estimate.usage != null
      ? `${(estimate.usage / 1048576).toFixed(1)} MB${estimate.quota ? ` of about ${(estimate.quota / 1048576).toFixed(0)} MB available` : ''}`
      : 'Not reported by this browser'),
    infoRow('Data schema', `version ${s.schemaVersion}`),
    infoRow('Works offline', 'Yes — no account, no server, no network requests'),
  ]));

  out.append(el('p', { class: 'hint', style: 'margin-top:16px' }, [
    `${APP_NAME} keeps everything on this device, in your browser's storage. Nothing is uploaded anywhere. That also means an export is the only backup: if you clear your browser data, or iOS reclaims the space, the data is gone.`,
  ]));

  return out;
}

/* ======================================================= payment methods */

export async function renderMethods({ navigate }) {
  const out = el('div', {});
  const allTxns = await txns.inRange('0000-01-01', '9999-12-31');

  out.append(el('div', { class: 'btn-row mb-4' }, [
    el('button', {
      class: 'btn btn--primary', type: 'button', html: `${icon('plus', { size: 18 })}<span>Add a method</span>`,
      on: { click: () => openMethodEditor({}) },
    }),
  ]));

  if (store.methods.length === 0) {
    out.append(el('div', { class: 'card' }, [
      emptyState({
        iconName: 'wallet',
        title: 'No payment methods yet',
        message: 'Add the ways you actually pay — cash, UPI, your bank account, a card. Every transaction is logged against one of them.',
      }),
      el('div', { class: 'stack', style: 'margin-top:8px' }, suggestedButtons()),
    ]));
    return out;
  }

  const active = store.methods.filter((m) => m.isActive !== false);
  const inactive = store.methods.filter((m) => m.isActive === false);

  const rowFor = (m) => {
    const used = allTxns.filter((t) => t.paymentMethodId === m.id).length;
    const isCard = m.type === 'credit_card';
    const outstanding = isCard ? creditCardOutstanding(allTxns, m.id).outstanding : null;
    const balance = !isCard ? methodBalance(allTxns, m) : null;

    return el('li', {}, [
      el('button', {
        class: 'row', type: 'button',
        on: { click: () => openMethodEditor({ existing: m, usageCount: used }) },
      }, [
        el('span', { class: 'row__icon', style: tintStyle(m.colour), text: m.icon, 'aria-hidden': 'true' }),
        el('span', { class: 'row__body' }, [
          el('span', { class: 'row__title', text: `${m.name}${m.last4 ? ` ····${m.last4}` : ''}` }),
          el('span', {
            class: 'row__meta',
            text: `${paymentTypeLabel(m.type)} · ${used} transaction${used === 1 ? '' : 's'}${m.isActive === false ? ' · inactive' : ''}`,
          }),
        ]),
        el('span', { class: 'row__end' }, [
          isCard
            ? frag([
              el('span', { class: 'num', style: 'font-weight:600', text: formatPaise(outstanding, { decimals: false }) }),
              el('span', { class: 'text-xs text-muted', text: 'outstanding' }),
            ])
            : frag([
              el('span', {
                class: balance < 0 ? 'num num--over' : 'num',
                style: 'font-weight:600',
                text: formatPaise(balance, { decimals: false }),
              }),
              el('span', { class: 'text-xs text-muted', text: 'balance' }),
            ]),
        ]),
        el('span', { class: 'row__chev', html: icon('chevron', { size: 18 }) }),
      ]),
    ]);
  };

  out.append(el('ul', { class: 'card card--flush list' }, active.map(rowFor)));

  if (inactive.length) {
    out.append(el('h3', { class: 'section-title', text: 'Inactive' }));
    out.append(el('ul', { class: 'card card--flush list' }, inactive.map(rowFor)));
  }

  out.append(el('p', { class: 'hint' }, [
    'Balances are computed from your opening balance plus everything logged against the method — they are not fetched from a bank. For a credit card, outstanding is everything charged minus everything paid to it.',
  ]));

  return out;

  function suggestedButtons() {
    return [el('p', { class: 'text-sm text-muted', style: 'text-align:center', text: 'Or start with a common one:' })]
      .concat([
        ['Cash', 'cash', '💵', '#5F7A2E'],
        ['UPI', 'upi', '📲', '#3A6EA5'],
        ['Bank account', 'bank', '🏦', '#1F6F54'],
        ['Credit card', 'credit_card', '💳', '#9C4A7A'],
      ].map(([name, type, emoji, colour]) => el('button', {
        class: 'btn btn--block', type: 'button', text: `${emoji}  ${name}`,
        on: { click: () => openMethodEditor({ prefill: { name, type, icon: emoji, colour } }) },
      })));
  }
}

function openMethodEditor({ existing = null, prefill = {}, usageCount = 0 }) {
  const isEdit = Boolean(existing);
  const base = existing || { ...prefill };

  const nameInput = el('input', { type: 'text', value: base.name || '', placeholder: 'e.g. HDFC Salary', 'data-autofocus': '' });
  const typeSelect = el('select', {}, PAYMENT_TYPES.map((t) => el('option', {
    value: t.value, text: t.label, selected: (base.type || 'bank') === t.value,
  })));
  const last4Input = el('input', { type: 'text', inputmode: 'numeric', maxlength: '4', value: base.last4 || '', placeholder: '1234' });
  const openingInput = el('input', {
    type: 'text', inputmode: 'decimal', placeholder: '0.00',
    value: base.openingBalance ? rupeesText(base.openingBalance) : '',
  });
  const limitInput = el('input', {
    type: 'text', inputmode: 'decimal', placeholder: '0.00',
    value: base.creditLimit ? rupeesText(base.creditLimit) : '',
  });
  const cycleInput = el('input', { type: 'number', min: '1', max: '28', value: base.billingCycleDay || '' });
  const dueInput = el('input', { type: 'number', min: '1', max: '28', value: base.dueDay || '' });
  const activeBox = el('input', { type: 'checkbox', checked: base.isActive !== false });

  let chosenIcon = base.icon || '💳';
  let chosenColour = base.colour || '#1F6F54';

  const iconInput = el('input', {
    type: 'text', value: chosenIcon, maxlength: '3',
    style: 'width:64px;text-align:center;font-size:1.3rem',
    'aria-label': 'Icon character',
  });
  iconInput.addEventListener('input', () => { chosenIcon = iconInput.value || '💳'; });

  const swatches = el('div', { class: 'chips', role: 'group', 'aria-label': 'Colour' },
    SWATCHES.map((c) => {
      const b = el('button', {
        type: 'button', class: 'chip', 'aria-pressed': String(c === chosenColour),
        'aria-label': `Colour ${c}`,
        style: 'width:40px;padding:0;justify-content:center',
      }, [el('span', { class: 'chip__dot', style: `background:${c};width:16px;height:16px` })]);
      b.addEventListener('click', () => {
        chosenColour = c;
        [...swatches.children].forEach((x) => x.setAttribute('aria-pressed', 'false'));
        b.setAttribute('aria-pressed', 'true');
      });
      return b;
    }));

  const cardFields = el('div', { hidden: (base.type || 'bank') !== 'credit_card' }, [
    field('Credit limit (optional)', limitInput, { hint: 'Used to show how much credit is left.' }),
    el('div', { class: 'field-grid' }, [
      field('Statement day', cycleInput, { hint: '1–28' }),
      field('Payment due day', dueInput, { hint: '1–28' }),
    ]),
  ]);

  const openingField = field('Opening balance', openingInput, {
    hint: 'What was in this account or wallet when you started using the app. Balances are computed from here.',
  });

  typeSelect.addEventListener('change', () => {
    const isCard = typeSelect.value === 'credit_card';
    cardFields.hidden = !isCard;
    openingField.hidden = isCard;
  });
  if ((base.type || 'bank') === 'credit_card') openingField.hidden = true;

  const body = el('div', {}, [
    field('Name', nameInput),
    field('Type', typeSelect),
    field('Last 4 digits (optional)', last4Input),
    openingField,
    cardFields,
    el('div', { class: 'field' }, [
      el('span', { class: 'field__label', text: 'Icon and colour' }),
      el('div', { class: 'flex', style: 'align-items:flex-start' }, [iconInput, el('div', { class: 'grow' }, [swatches])]),
    ]),
    el('label', { class: 'check' }, [
      activeBox,
      el('span', { class: 'check__text' }, [
        'Active',
        el('small', { text: 'Inactive methods stay on old transactions but no longer appear when adding a new one.' }),
      ]),
    ]),
    isEdit && usageCount > 0
      ? el('p', { class: 'hint', style: 'margin-top:8px', text: `${usageCount} transaction${usageCount === 1 ? '' : 's'} use this method.` })
      : null,
  ]);

  const footer = [
    isEdit
      ? el('button', {
        class: 'btn btn--danger', type: 'button', text: 'Delete',
        on: {
          click: async () => {
            if (usageCount > 0) {
              await confirmDialog({
                title: 'Cannot delete this method',
                message: `${usageCount} transaction${usageCount === 1 ? '' : 's'} are logged against “${existing.name}”. Deleting it would orphan them.`,
                detail: 'Mark it inactive instead — it disappears from the add form while your history stays intact.',
                confirmLabel: 'Understood',
                cancelLabel: 'Back',
                danger: false,
              });
              return;
            }
            const ok = await confirmDialog({
              title: `Delete “${existing.name}”?`,
              message: 'No transactions use this method, so nothing else changes.',
              confirmLabel: 'Delete',
            });
            if (!ok) return;
            await methodRepo.remove(existing.id);
            await refreshCaches();
            emitChange('methods');
            toast('Payment method deleted');
            announce('Payment method deleted.');
            handle.close(true);
          },
        },
      })
      : el('button', { class: 'btn', type: 'button', text: 'Cancel', on: { click: () => handle.close(false) } }),
    el('button', {
      class: 'btn btn--primary', type: 'button', text: isEdit ? 'Save changes' : 'Add method',
      on: {
        click: async () => {
          const payload = {
            name: nameInput.value,
            type: typeSelect.value,
            last4: last4Input.value,
            icon: chosenIcon,
            colour: chosenColour,
            isActive: activeBox.checked,
            openingBalance: typeSelect.value === 'credit_card' ? 0 : (safeParse(openingInput.value) || 0),
            creditLimit: typeSelect.value === 'credit_card' ? (safeParse(limitInput.value) || 0) : null,
            billingCycleDay: typeSelect.value === 'credit_card' && cycleInput.value ? Number(cycleInput.value) : null,
            dueDay: typeSelect.value === 'credit_card' && dueInput.value ? Number(dueInput.value) : null,
          };
          try {
            if (isEdit) await methodRepo.update(existing.id, payload);
            else await methodRepo.create(payload);
            await refreshCaches();
            emitChange('methods');
            toast(isEdit ? 'Payment method updated' : 'Payment method added', { type: 'ok' });
            announce(isEdit ? 'Payment method updated.' : `${payload.name} added.`);
            handle.close(true);
          } catch (err) {
            toast(err instanceof ValidationError ? err.message : 'Could not save that.', { type: 'error' });
          }
        },
      },
    }),
  ];

  const handle = openSheet({ title: isEdit ? 'Edit payment method' : 'Add payment method', body, footer });
  return handle.done;
}

/* ============================================================ categories */

export async function renderCategories({ navigate }) {
  const out = el('div', {});

  out.append(el('div', { class: 'btn-row mb-4' }, [
    el('button', {
      class: 'btn btn--primary', type: 'button', html: `${icon('plus', { size: 18 })}<span>Add a category</span>`,
      on: { click: () => openCategoryEditor({}) },
    }),
  ]));

  for (const kind of ['expense', 'income']) {
    const tree = await catRepo.tree({ kind, includeArchived: true, includeSystem: false });
    if (tree.length === 0) continue;

    out.append(el('h3', { class: 'section-title', text: kind === 'expense' ? 'Expense categories' : 'Income categories' }));

    const items = [];
    for (const parent of tree) {
      items.push(categoryRow(parent, 0));
      for (const child of parent.children) items.push(categoryRow(child, 1));
    }
    out.append(el('ul', { class: 'card card--flush list' }, items));
  }

  const sys = store.categories.filter((c) => c.isSystem);
  out.append(el('h3', { class: 'section-title', text: 'System categories' }));
  out.append(el('ul', { class: 'card card--flush list' }, sys.map((c) => el('li', { class: 'row row--static' }, [
    el('span', { class: 'row__icon', style: tintStyle(c.colour), text: c.icon, 'aria-hidden': 'true' }),
    el('span', { class: 'row__body' }, [
      el('span', { class: 'row__title', text: c.name }),
      el('span', {
        class: 'row__meta',
        text: c.id === 'sys-transfer'
          ? 'Used by transfers. Never counted as income or expense.'
          : 'Where transactions land when their category is deleted.',
      }),
    ]),
    el('span', { class: 'state-badge state-badge--none', text: 'Built in' }),
  ]))));

  return out;

  function categoryRow(c, depth) {
    return el('li', {}, [
      el('button', {
        class: 'row', type: 'button',
        style: depth ? 'padding-left:46px' : null,
        on: { click: () => openCategoryEditor({ existing: c }) },
      }, [
        el('span', {
          class: 'row__icon',
          style: `${tintStyle(c.colour)}${depth ? ';width:30px;height:30px;font-size:0.85rem' : ''}`,
          text: c.icon, 'aria-hidden': 'true',
        }),
        el('span', { class: 'row__body' }, [
          el('span', { class: 'row__title', text: c.name }),
          el('span', {
            class: 'row__meta',
            text: [
              depth ? `under ${(store.categoriesById.get(c.parentId) || {}).name || '—'}` : null,
              c.isArchived ? 'archived' : null,
              c.children && c.children.length ? `${c.children.length} sub-categories` : null,
            ].filter(Boolean).join(' · ') || (depth ? '' : 'top level'),
          }),
        ]),
        c.isArchived ? el('span', { class: 'state-badge state-badge--none', text: 'Archived' }) : null,
        el('span', { class: 'row__chev', html: icon('chevron', { size: 18 }) }),
      ]),
    ]);
  }
}

function openCategoryEditor({ existing = null }) {
  const isEdit = Boolean(existing);
  const base = existing || { kind: 'expense', colour: '#1F6F54', icon: '•' };

  const nameInput = el('input', { type: 'text', value: base.name || '', placeholder: 'e.g. Gym', 'data-autofocus': '' });

  const kindSeg = el('div', { class: 'segment', role: 'group', 'aria-label': 'Kind' });
  let kind = base.kind || 'expense';
  for (const [value, label] of [['expense', 'Expense'], ['income', 'Income']]) {
    kindSeg.append(el('button', {
      type: 'button', text: label, 'aria-pressed': String(kind === value),
      disabled: isEdit,
      on: {
        click: () => {
          kind = value;
          [...kindSeg.children].forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === label)));
          refreshParents();
        },
      },
    }));
  }

  const parentSelect = el('select', { 'aria-label': 'Parent category' });
  function refreshParents() {
    clear(parentSelect);
    parentSelect.append(el('option', { value: '', text: 'No parent — top level' }));
    for (const c of store.categories) {
      if (c.isSystem || c.parentId || c.kind !== kind) continue;
      if (existing && c.id === existing.id) continue;
      parentSelect.append(el('option', { value: c.id, text: c.name, selected: base.parentId === c.id }));
    }
  }
  refreshParents();

  let chosenIcon = base.icon || '•';
  let chosenColour = base.colour || '#1F6F54';

  const iconInput = el('input', {
    type: 'text', value: chosenIcon, maxlength: '3',
    style: 'width:64px;text-align:center;font-size:1.3rem', 'aria-label': 'Icon character',
  });
  iconInput.addEventListener('input', () => { chosenIcon = iconInput.value || '•'; });

  const swatches = el('div', { class: 'chips', role: 'group', 'aria-label': 'Colour' },
    SWATCHES.map((c) => {
      const b = el('button', {
        type: 'button', class: 'chip', 'aria-pressed': String(c === chosenColour),
        'aria-label': `Colour ${c}`, style: 'width:40px;padding:0;justify-content:center',
      }, [el('span', { class: 'chip__dot', style: `background:${c};width:16px;height:16px` })]);
      b.addEventListener('click', () => {
        chosenColour = c;
        [...swatches.children].forEach((x) => x.setAttribute('aria-pressed', 'false'));
        b.setAttribute('aria-pressed', 'true');
      });
      return b;
    }));

  const archiveBox = el('input', { type: 'checkbox', checked: Boolean(base.isArchived) });

  const body = el('div', {}, [
    field('Name', nameInput),
    el('div', { class: 'field' }, [
      el('span', { class: 'field__label', text: 'Kind' }),
      kindSeg,
      isEdit ? el('span', { class: 'hint', style: 'display:block;margin-top:6px', text: 'The kind cannot be changed after a category exists, because transactions already point at it.' }) : null,
    ]),
    field('Parent', parentSelect, { hint: 'One level of nesting only — a sub-category cannot have its own sub-categories.' }),
    el('div', { class: 'field' }, [
      el('span', { class: 'field__label', text: 'Icon and colour' }),
      el('div', { class: 'flex', style: 'align-items:flex-start' }, [iconInput, el('div', { class: 'grow' }, [swatches])]),
    ]),
    isEdit
      ? el('label', { class: 'check' }, [
        archiveBox,
        el('span', { class: 'check__text' }, [
          'Archived',
          el('small', { text: 'Hidden when adding a transaction, but kept on everything already logged.' }),
        ]),
      ])
      : null,
  ]);

  const footer = [
    isEdit
      ? el('button', {
        class: 'btn btn--danger', type: 'button', text: 'Delete',
        on: { click: () => deleteCategoryFlow(existing, handle) },
      })
      : el('button', { class: 'btn', type: 'button', text: 'Cancel', on: { click: () => handle.close(false) } }),
    el('button', {
      class: 'btn btn--primary', type: 'button', text: isEdit ? 'Save changes' : 'Add category',
      on: {
        click: async () => {
          const payload = {
            name: nameInput.value,
            kind,
            parentId: parentSelect.value || null,
            icon: chosenIcon,
            colour: chosenColour,
            isArchived: isEdit ? archiveBox.checked : false,
          };
          try {
            if (isEdit) await catRepo.update(existing.id, payload);
            else await catRepo.create(payload);
            await refreshCaches();
            invalidateFrequentCache();
            emitChange('categories');
            toast(isEdit ? 'Category updated' : 'Category added', { type: 'ok' });
            handle.close(true);
          } catch (err) {
            toast(err instanceof ValidationError ? err.message : 'Could not save that.', { type: 'error' });
          }
        },
      },
    }),
  ];

  const handle = openSheet({ title: isEdit ? 'Edit category' : 'Add category', body, footer });
  return handle.done;
}

/**
 * Deleting a category never orphans data: the user picks where its
 * transactions go, defaulting to Uncategorised.
 */
async function deleteCategoryFlow(category, parentHandle) {
  const count = await txns.countByCategory(category.id);
  const children = store.categories.filter((c) => c.parentId === category.id);

  if (count === 0 && children.length === 0) {
    const ok = await confirmDialog({
      title: `Delete “${category.name}”?`,
      message: 'No transactions use this category, so nothing else changes.',
      confirmLabel: 'Delete',
    });
    if (!ok) return;
    await catRepo.remove(category.id);
    await refreshCaches();
    invalidateFrequentCache();
    emitChange('categories');
    toast('Category deleted');
    parentHandle.close(true);
    return;
  }

  const targetSelect = el('select', { 'aria-label': 'Move transactions to' });
  targetSelect.append(el('option', { value: CAT_UNCATEGORISED, text: 'Uncategorised (default)' }));
  for (const c of store.categories) {
    if (c.isSystem || c.id === category.id || c.kind !== category.kind) continue;
    if (children.some((k) => k.id === c.id)) continue;
    targetSelect.append(el('option', { value: c.id, text: categoryPath(c.id) }));
  }

  const body = el('div', {}, [
    el('p', {}, [
      el('strong', { text: `${count} transaction${count === 1 ? '' : 's'} ` }),
      `use “${category.name}”`,
      children.length ? ` or one of its ${children.length} sub-categories` : '',
      '. Nothing will be deleted — those transactions move to the category you pick here.',
    ]),
    children.length
      ? el('p', { class: 'hint', text: `Its sub-categories (${children.map((c) => c.name).join(', ')}) are deleted too, and their transactions move as well.` })
      : null,
    field('Move transactions to', targetSelect),
    el('p', { class: 'hint', text: 'Budget allocations for this category are removed. Your totals for past months will change, because the spending now sits under a different category.' }),
  ]);

  const handle = openSheet({
    title: `Delete “${category.name}”?`,
    small: true,
    body,
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Keep it', on: { click: () => handle.close(false) } }),
      el('button', {
        class: 'btn btn--danger', type: 'button', text: 'Delete and move',
        on: {
          click: async () => {
            try {
              const result = await catRepo.remove(category.id, { reassignTo: targetSelect.value });
              await refreshCaches();
              invalidateFrequentCache();
              emitChange('categories');
              const where = categoryPath(targetSelect.value);
              toast(`Deleted. ${result.movedTransactions} transaction${result.movedTransactions === 1 ? '' : 's'} moved to ${where}.`, { type: 'ok' });
              announce(`Category deleted. ${result.movedTransactions} transactions moved to ${where}.`);
              handle.close(true);
              parentHandle.close(true);
            } catch (err) {
              toast(err instanceof ValidationError ? err.message : 'Could not delete that category.', { type: 'error' });
            }
          },
        },
      }),
    ],
  });
}

/* ============================================================= recurring */

export async function renderRecurring({ navigate }) {
  const out = el('div', {});
  const rules = await recurring.list();

  out.append(el('p', { class: 'hint mb-4' }, [
    'Rules create transactions automatically — rent on the 1st, an EMI on the 5th, a subscription each month. They are generated when you open the app, dated correctly even if you were away for a while, and you can edit or delete any generated transaction like a normal one.',
  ]));

  out.append(el('div', { class: 'btn-row mb-4' }, [
    el('button', {
      class: 'btn btn--primary', type: 'button', html: `${icon('plus', { size: 18 })}<span>Add a rule</span>`,
      disabled: activeMethods().length === 0,
      on: { click: () => openRecurringEditor({}) },
    }),
  ]));

  if (rules.length === 0) {
    out.append(el('div', { class: 'card' }, [
      emptyState({
        iconName: 'repeat',
        title: 'No recurring rules',
        message: 'Add one for anything that happens on a schedule. You will stop having to remember it.',
      }),
    ]));
    return out;
  }

  out.append(el('ul', { class: 'card card--flush list' }, rules.map((r) => {
    const cat = store.categoriesById.get(r.template.categoryId);
    return el('li', {}, [
      el('button', {
        class: 'row', type: 'button',
        on: { click: () => openRecurringEditor({ existing: r }) },
      }, [
        el('span', {
          class: 'row__icon', style: tintStyle(cat ? cat.colour : '#6B6459'),
          text: cat ? cat.icon : '🔁', 'aria-hidden': 'true',
        }),
        el('span', { class: 'row__body' }, [
          el('span', { class: 'row__title', text: r.name }),
          el('span', { class: 'row__meta', text: `${describeFrequency(r)} · ${categoryPath(r.template.categoryId)}${r.isActive === false ? ' · paused' : ''}` }),
        ]),
        el('span', { class: 'row__end' }, [
          el('span', {
            class: r.template.direction === 'credit' ? 'num num--in' : 'num',
            style: 'font-weight:600',
            text: formatPaise(r.template.amount, { decimals: false }),
          }),
          el('span', {
            class: 'text-xs text-muted',
            text: r.lastGeneratedOn ? `last ${formatDMY(r.lastGeneratedOn)}` : 'not run yet',
          }),
        ]),
        el('span', { class: 'row__chev', html: icon('chevron', { size: 18 }) }),
      ]),
    ]);
  })));

  return out;
}

function describeFrequency(r) {
  if (r.frequency === 'weekly') return `Every ${DAY_SHORT[r.dayOfWeek] || 'week'}`;
  if (r.frequency === 'yearly') return `Every ${MONTH_NAMES[(r.monthOfYear || 1) - 1]} ${ordinal(r.dayOfMonth || 1)}`;
  return `Monthly on the ${ordinal(r.dayOfMonth || 1)}`;
}

function openRecurringEditor({ existing = null }) {
  const isEdit = Boolean(existing);
  const t = existing ? existing.template : {};

  const nameInput = el('input', { type: 'text', value: existing ? existing.name : '', placeholder: 'e.g. Flat rent', 'data-autofocus': '' });
  const amountInput = el('input', {
    type: 'text', inputmode: 'decimal', placeholder: '0.00',
    value: t.amount ? rupeesText(t.amount) : '',
  });

  const dirSeg = el('div', { class: 'segment', role: 'group', 'aria-label': 'Type' });
  let direction = t.direction || 'debit';
  for (const [value, label] of [['debit', 'Expense'], ['credit', 'Income']]) {
    dirSeg.append(el('button', {
      type: 'button', text: label, 'aria-pressed': String(direction === value),
      on: {
        click: () => {
          direction = value;
          [...dirSeg.children].forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === label)));
          refreshCats();
        },
      },
    }));
  }

  const catSelect = el('select', { 'aria-label': 'Category' });
  function refreshCats() {
    clear(catSelect);
    for (const c of pickableCategories(direction === 'credit' ? 'income' : 'expense')) {
      catSelect.append(el('option', { value: c.id, text: categoryPath(c.id), selected: c.id === t.categoryId }));
    }
  }
  refreshCats();

  const methodSelect = el('select', { 'aria-label': 'Payment method' },
    activeMethods().map((m) => el('option', { value: m.id, text: `${m.icon} ${m.name}`, selected: m.id === t.paymentMethodId })));

  const freqSelect = el('select', { 'aria-label': 'Frequency' }, [
    el('option', { value: 'monthly', text: 'Every month', selected: (existing ? existing.frequency : 'monthly') === 'monthly' }),
    el('option', { value: 'weekly', text: 'Every week', selected: existing && existing.frequency === 'weekly' }),
    el('option', { value: 'yearly', text: 'Every year', selected: existing && existing.frequency === 'yearly' }),
  ]);

  const dayOfMonthInput = el('input', { type: 'number', min: '1', max: '31', value: existing ? existing.dayOfMonth || 1 : 1 });
  const monthOfYearSelect = el('select', {}, MONTH_NAMES.map((m, i) => el('option', {
    value: String(i + 1), text: m, selected: existing && existing.monthOfYear === i + 1,
  })));
  const dayOfWeekSelect = el('select', {}, DAY_SHORT.map((d, i) => el('option', {
    value: String(i), text: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][i],
    selected: existing && existing.dayOfWeek === i,
  })));

  const monthlyWrap = el('div', {}, [field('Day of the month', dayOfMonthInput, { hint: 'A day past the end of a short month is moved to its last day.' })]);
  const yearlyWrap = el('div', { hidden: true }, [field('Month', monthOfYearSelect)]);
  const weeklyWrap = el('div', { hidden: true }, [field('Day of the week', dayOfWeekSelect)]);

  function refreshFreq() {
    const f = freqSelect.value;
    monthlyWrap.hidden = f === 'weekly';
    yearlyWrap.hidden = f !== 'yearly';
    weeklyWrap.hidden = f !== 'weekly';
  }
  freqSelect.addEventListener('change', refreshFreq);
  refreshFreq();

  const startInput = el('input', { type: 'date', value: existing ? existing.startDate : todayISO() });
  const endInput = el('input', { type: 'date', value: existing && existing.endDate ? existing.endDate : '' });
  const merchantInput = el('input', { type: 'text', value: t.merchant || '', placeholder: 'Optional' });
  const noteInput = el('input', { type: 'text', value: t.note || '', placeholder: 'Optional' });
  const activeBox = el('input', { type: 'checkbox', checked: existing ? existing.isActive !== false : true });

  const body = el('div', {}, [
    field('Name', nameInput),
    field('Amount', amountInput),
    el('div', { class: 'field' }, [el('span', { class: 'field__label', text: 'Type' }), dirSeg]),
    field('Category', catSelect),
    field('Payment method', methodSelect),
    field('Repeats', freqSelect),
    monthlyWrap,
    yearlyWrap,
    weeklyWrap,
    el('div', { class: 'field-grid' }, [
      field('Starts on', startInput),
      field('Ends on (optional)', endInput),
    ]),
    field('Merchant', merchantInput),
    field('Note', noteInput),
    el('label', { class: 'check' }, [
      activeBox,
      el('span', { class: 'check__text' }, [
        'Active',
        el('small', { text: 'Pause a rule to stop it creating new transactions without losing it.' }),
      ]),
    ]),
    isEdit && existing.lastGeneratedOn
      ? el('p', { class: 'hint', text: `Last generated a transaction for ${formatDMY(existing.lastGeneratedOn)}. Editing this rule does not change transactions it already created.` })
      : null,
  ]);

  const footer = [
    isEdit
      ? el('button', {
        class: 'btn btn--danger', type: 'button', text: 'Delete rule',
        on: {
          click: async () => {
            const ok = await confirmDialog({
              title: `Delete “${existing.name}”?`,
              message: 'The rule stops creating new transactions. Transactions it already created are kept.',
              confirmLabel: 'Delete rule',
            });
            if (!ok) return;
            await recurring.remove(existing.id);
            emitChange('recurring');
            toast('Rule deleted');
            handle.close(true);
          },
        },
      })
      : el('button', { class: 'btn', type: 'button', text: 'Cancel', on: { click: () => handle.close(false) } }),
    el('button', {
      class: 'btn btn--primary', type: 'button', text: isEdit ? 'Save rule' : 'Add rule',
      on: {
        click: async () => {
          const amount = safeParse(amountInput.value);
          if (!amount || amount <= 0) { toast('Enter an amount greater than zero.', { type: 'error' }); return; }

          const payload = {
            name: nameInput.value || merchantInput.value || 'Recurring',
            frequency: freqSelect.value,
            dayOfMonth: Number(dayOfMonthInput.value) || 1,
            monthOfYear: Number(monthOfYearSelect.value) || 1,
            dayOfWeek: Number(dayOfWeekSelect.value) || 0,
            startDate: startInput.value || todayISO(),
            endDate: endInput.value || null,
            isActive: activeBox.checked,
            template: {
              amount,
              direction,
              categoryId: catSelect.value,
              paymentMethodId: methodSelect.value,
              merchant: merchantInput.value,
              note: noteInput.value,
            },
          };

          try {
            if (isEdit) await recurring.update(existing.id, payload);
            else await recurring.create(payload);
            const { created } = await recurring.runDue();
            emitChange('recurring');
            toast(created > 0
              ? `Rule saved — ${created} transaction${created === 1 ? '' : 's'} created`
              : 'Rule saved', { type: 'ok' });
            handle.close(true);
          } catch (err) {
            toast(err instanceof ValidationError ? err.message : 'Could not save that rule.', { type: 'error' });
          }
        },
      },
    }),
  ];

  const handle = openSheet({ title: isEdit ? 'Edit recurring rule' : 'Add recurring rule', body, footer });
  return handle.done;
}

/* ================================================================== data */

export async function renderData({ navigate }) {
  const out = el('div', {});
  const s = store.settings;
  const counts = {
    transactions: await txns.count(),
    methods: store.methods.length,
    categories: store.categories.length,
  };

  const lastExport = s.lastExportAt ? s.lastExportAt.slice(0, 10) : null;
  const days = lastExport ? Math.floor((Date.now() - new Date(s.lastExportAt).getTime()) / 86400000) : null;

  out.append(el('div', { class: days == null || days >= 14 ? 'card' : 'card card--accent' }, [
    el('h2', { class: 'mb-2', text: 'Backup' }),
    el('p', { class: 'text-sm text-muted mb-3', text: lastExport
      ? `Last exported ${formatLong(lastExport)} — ${days} day${days === 1 ? '' : 's'} ago.`
      : 'You have never exported a backup.' }),
    el('p', { class: 'text-sm mb-3', text: `${counts.transactions} transactions, ${counts.categories} categories and ${counts.methods} payment methods would be written to the file.` }),
    el('div', { class: 'btn-row' }, [
      el('button', {
        class: 'btn btn--primary', type: 'button', html: `${icon('download', { size: 18 })}<span>Export JSON backup</span>`,
        on: { click: () => doExportJson() },
      }),
      el('button', {
        class: 'btn', type: 'button', html: `${icon('download', { size: 18 })}<span>Export CSV</span>`,
        on: { click: () => doExportCsv() },
      }),
    ]),
    el('p', { class: 'hint', style: 'margin-top:14px;margin-bottom:0', text: 'The JSON file is the complete backup and the only one that can be imported again. The CSV is for opening in a spreadsheet — it cannot be imported.' }),
  ]));

  out.append(el('div', { class: 'card' }, [
    el('h2', { class: 'mb-2', text: 'Restore from a backup' }),
    el('p', { class: 'text-sm text-muted mb-3', text: 'Pick a JSON file exported from this app. It is checked completely before anything is written, so a bad file changes nothing.' }),
    el('button', {
      class: 'btn btn--block', type: 'button', html: `${icon('upload', { size: 18 })}<span>Choose a backup file</span>`,
      on: { click: () => doImport(navigate) },
    }),
  ]));

  const estimate = await storageEstimate();
  out.append(el('div', { class: 'card' }, [
    el('h2', { class: 'mb-2', text: 'Storage on this device' }),
    el('p', { class: 'text-sm text-muted mb-3', text: estimate && estimate.usage != null
      ? `Using about ${(estimate.usage / 1048576).toFixed(1)} MB${estimate.quota ? ` of roughly ${(estimate.quota / 1048576).toFixed(0)} MB the browser allows` : ''}.`
      : 'This browser does not report how much storage the app is using.' }),
    el('button', {
      class: 'btn btn--block btn--sm', type: 'button', text: 'Ask the browser to keep this data',
      on: {
        click: async () => {
          const granted = await requestPersistence();
          toast(granted === true
            ? 'The browser agreed to keep this data unless you delete it.'
            : granted === false
              ? 'The browser declined. Keep exporting backups.'
              : 'This browser does not offer that.', { type: granted === true ? 'ok' : 'info' });
        },
      },
    }),
    el('p', { class: 'hint', style: 'margin-top:12px;margin-bottom:0', text: 'Even when granted, iOS may still clear browser storage when the device is short of space. An export is the only backup that survives that.' }),
  ]));

  out.append(el('div', { class: 'card', style: 'border-color:var(--danger-border)' }, [
    el('h2', { class: 'mb-2', style: 'color:var(--danger)', text: 'Delete everything' }),
    el('p', { class: 'text-sm text-muted mb-3', text: 'Removes every transaction, budget, category and payment method from this device and starts the app over with the default categories.' }),
    el('button', {
      class: 'btn btn--danger btn--block', type: 'button', html: `${icon('trash', { size: 18 })}<span>Reset the app</span>`,
      on: { click: () => doReset(navigate) },
    }),
  ]));

  return out;
}

async function doExportJson() {
  try {
    const payload = await dataRepo.exportAll();
    const filename = `budget-backup-${todayISO()}.json`;
    downloadBlob(filename, JSON.stringify(payload, null, 2), 'application/json');
    await settingsRepo.patch({ lastExportAt: nowISOStamp() });
    await refreshCaches();
    emitChange('settings');
    toast(`Exported ${payload.counts.transactions} transactions to ${filename}`, { type: 'ok', timeout: 5000 });
    announce('Backup exported.');
  } catch (err) {
    console.error(err);
    toast('Could not create the export.', { type: 'error' });
  }
}

async function doExportCsv() {
  try {
    const csv = await dataRepo.exportTransactionsCsv();
    downloadBlob(`budget-transactions-${todayISO()}.csv`, csv, 'text/csv;charset=utf-8');
    toast('CSV exported', { type: 'ok' });
  } catch (err) {
    console.error(err);
    toast('Could not create the CSV.', { type: 'error' });
  }
}

async function doImport(navigate) {
  const picked = await pickFile();
  if (!picked) return;

  let payload;
  try {
    payload = JSON.parse(picked.text);
  } catch {
    toast('That file is not valid JSON. Nothing was changed.', { type: 'error', timeout: 6000 });
    return;
  }

  const check = dataRepo.validateImport(payload);

  if (!check.ok) {
    const closeBtn = el('button', { class: 'btn btn--primary', type: 'button', text: 'Close' });
    const failHandle = openSheet({
      title: 'This backup cannot be imported',
      small: true,
      body: el('div', {}, [
        el('p', { text: 'Nothing has been changed. The file has these problems:' }),
        el('ul', { style: 'padding-left:20px;font-size:0.86rem;line-height:1.6' },
          check.errors.slice(0, 12).map((e) => el('li', { text: e }))),
        check.errors.length > 12
          ? el('p', { class: 'hint', text: `…and ${check.errors.length - 12} more.` })
          : null,
      ]),
      footer: [closeBtn],
    });
    closeBtn.addEventListener('click', () => failHandle.close(false));
    announce('That backup could not be imported. Nothing was changed.', { assertive: true });
    return;
  }

  let mode = 'merge';
  const modeSeg = el('div', { class: 'segment', role: 'group', 'aria-label': 'Import mode' });
  for (const [value, label] of [['merge', 'Merge'], ['replace', 'Replace everything']]) {
    modeSeg.append(el('button', {
      type: 'button', text: label, 'aria-pressed': String(mode === value),
      on: {
        click: () => {
          mode = value;
          [...modeSeg.children].forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === label)));
          explain.textContent = value === 'merge'
            ? 'Records in the backup are written over any with the same id. Anything on this device that is not in the backup is kept.'
            : 'Everything currently on this device is deleted first, then the backup is written. The result is exactly the backup.';
        },
      },
    }));
  }
  const explain = el('p', {
    class: 'hint',
    text: 'Records in the backup are written over any with the same id. Anything on this device that is not in the backup is kept.',
  });

  const body = el('div', {}, [
    el('p', {}, [
      el('strong', { text: picked.name }),
      ` · schema version ${check.version}`,
    ]),
    el('ul', { class: 'card card--flush list', style: 'margin:12px 0' }, [
      infoRow('Transactions', String(check.counts.transactions ?? 0)),
      infoRow('Categories', String(check.counts.categories ?? 0)),
      infoRow('Payment methods', String(check.counts.paymentMethods ?? 0)),
      infoRow('Budgets', String(check.counts.budgets ?? 0)),
      infoRow('Recurring rules', String(check.counts.recurringRules ?? 0)),
    ]),
    el('div', { class: 'field' }, [el('span', { class: 'field__label', text: 'How should it be applied?' }), modeSeg]),
    explain,
    check.warnings.length
      ? el('details', { style: 'margin-top:12px' }, [
        el('summary', { style: 'cursor:pointer;font-size:0.84rem;font-weight:600;color:var(--warn)', text: `${check.warnings.length} thing${check.warnings.length === 1 ? '' : 's'} will be adjusted` }),
        el('ul', { style: 'padding-left:20px;font-size:0.82rem;line-height:1.6;margin-top:8px' },
          check.warnings.slice(0, 20).map((w) => el('li', { text: w }))),
      ])
      : null,
  ]);

  const handle = openSheet({
    title: 'Import this backup?',
    body,
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Cancel', on: { click: () => handle.close(false) } }),
      el('button', {
        class: 'btn btn--primary', type: 'button', text: 'Import',
        on: {
          click: async () => {
            if (mode === 'replace') {
              const ok = await confirmDialog({
                title: 'Replace everything on this device?',
                message: `Every transaction, budget, category and payment method currently stored will be deleted and replaced with the ${check.counts.transactions ?? 0} transactions in this backup.`,
                detail: 'This cannot be undone. Export a backup of what is here now if you are not sure.',
                confirmLabel: 'Replace everything',
                typeToConfirm: 'REPLACE',
              });
              if (!ok) return;
            }
            try {
              const result = await dataRepo.applyImport(payload, mode);
              await refreshCaches();
              invalidateFrequentCache();
              emitChange('import');
              toast(`Imported ${result.counts.transactions ?? 0} transactions`, { type: 'ok', timeout: 5000 });
              announce('Backup imported.');
              handle.close(true);
              navigate('#/');
            } catch (err) {
              console.error(err);
              toast(err instanceof ValidationError ? 'The backup failed validation — nothing was changed.' : 'The import failed. Nothing was changed.', { type: 'error', timeout: 6000 });
            }
          },
        },
      }),
    ],
  });
}

async function doReset(navigate) {
  const ok = await confirmDialog({
    title: 'Delete everything?',
    message: 'Every transaction, budget, category and payment method on this device will be deleted. The app starts over with the default categories.',
    detail: 'This cannot be undone, and there is no copy anywhere else. Export a backup first if there is any chance you want this data back.',
    confirmLabel: 'Delete everything',
    typeToConfirm: 'DELETE',
  });
  if (!ok) return;

  try {
    await dataRepo.resetAll();
    await refreshCaches();
    invalidateFrequentCache();
    emitChange('reset');
    toast('Everything deleted. Starting fresh.', { type: 'ok' });
    announce('All data deleted.');
    navigate('#/');
  } catch (err) {
    console.error(err);
    toast('Could not reset. Nothing was changed.', { type: 'error' });
  }
}

/* ============================================================== security */

export async function renderSecurity({ navigate }) {
  const out = el('div', {});
  const s = store.settings;

  out.append(el('p', { class: 'hint mb-4' }, [
    'A PIN hides your data behind a lock screen when the app opens. It is stored only as a PBKDF2 hash, never as the digits you typed. It is a privacy screen, not encryption — anyone with this device unlocked and a browser console could still read the stored data, so treat it as a curtain rather than a safe.',
  ]));

  if (!pinSupported()) {
    out.append(el('div', { class: 'card' }, [
      el('p', { class: 'mb-0', text: 'This browser does not provide the cryptography needed to store a PIN safely, so the lock is unavailable here.' }),
    ]));
    return out;
  }

  if (!s.pinEnabled) {
    out.append(el('div', { class: 'card' }, [
      el('h2', { class: 'mb-2', text: 'App lock is off' }),
      el('p', { class: 'text-sm text-muted mb-3', text: 'Anyone who opens the app on this device can see your transactions.' }),
      el('button', {
        class: 'btn btn--primary', type: 'button', html: `${icon('lock', { size: 18 })}<span>Set a PIN</span>`,
        on: { click: () => openPinSetup() },
      }),
    ]));
  } else {
    out.append(el('div', { class: 'card card--accent' }, [
      el('div', { class: 'flex-between mb-3' }, [
        el('h2', { text: 'App lock is on' }),
        el('span', { class: 'state-badge state-badge--ok', text: 'PIN set' }),
      ]),
      el('p', { class: 'text-sm text-muted mb-3', text: 'You will be asked for your PIN each time the app is opened.' }),
      el('div', { class: 'btn-row' }, [
        el('button', { class: 'btn', type: 'button', text: 'Change PIN', on: { click: () => openPinSetup({ change: true }) } }),
        el('button', {
          class: 'btn btn--danger', type: 'button', text: 'Turn off',
          on: {
            click: async () => {
              const ok = await confirmDialog({
                title: 'Turn off the app lock?',
                message: 'The app will open straight to your data, with no PIN.',
                confirmLabel: 'Turn off',
              });
              if (!ok) return;
              await settingsRepo.patch({ pinEnabled: false, pinHash: null, pinSalt: null });
              await refreshCaches();
              emitChange('settings');
              toast('App lock turned off');
              announce('App lock turned off.');
            },
          },
        }),
      ]),
    ]));
  }

  out.append(el('div', { class: 'card' }, [
    el('h2', { class: 'mb-2', text: 'Forgotten PIN' }),
    el('p', { class: 'text-sm text-muted mb-0', text: 'A PIN can always be removed from the lock screen itself, because locking you out of your own offline data would be worse than the privacy it buys. Removing it that way keeps all your data.' }),
  ]));

  return out;
}

function openPinSetup({ change = false } = {}) {
  const first = el('input', {
    type: 'password', inputmode: 'numeric', maxlength: '6', autocomplete: 'new-password',
    placeholder: '4 to 6 digits', 'data-autofocus': '',
  });
  const second = el('input', {
    type: 'password', inputmode: 'numeric', maxlength: '6', autocomplete: 'new-password',
    placeholder: 'Type it again',
  });
  const error = el('span', { class: 'field__error', role: 'alert', hidden: true });

  const body = el('div', {}, [
    field(change ? 'New PIN' : 'PIN', first, { hint: 'Digits only. Not stored — only a hash of it is.' }),
    field('Confirm', second),
    error,
  ]);

  const handle = openSheet({
    title: change ? 'Change PIN' : 'Set a PIN',
    small: true,
    body,
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Cancel', on: { click: () => handle.close(false) } }),
      el('button', {
        class: 'btn btn--primary', type: 'button', text: 'Save PIN',
        on: {
          click: async () => {
            error.hidden = true;
            if (!isValidPin(first.value)) {
              error.textContent = 'The PIN must be 4 to 6 digits.';
              error.hidden = false;
              first.focus();
              return;
            }
            if (first.value !== second.value) {
              error.textContent = 'Those two do not match.';
              error.hidden = false;
              second.focus();
              return;
            }
            try {
              const hashed = await hashPin(first.value);
              await settingsRepo.patch({ pinEnabled: true, ...hashed });
              await refreshCaches();
              emitChange('settings');
              toast('App lock is on', { type: 'ok' });
              announce('PIN saved. The app will ask for it next time it opens.');
              handle.close(true);
            } catch (err) {
              error.textContent = 'Could not save the PIN on this browser.';
              error.hidden = false;
            }
          },
        },
      }),
    ],
  });
}

/* ================================================================= bits */

function linkRow(iconName, title, meta, onClick) {
  return el('li', {}, [
    el('button', { class: 'row', type: 'button', on: { click: onClick } }, [
      el('span', { class: 'row__icon', html: icon(iconName, { size: 19 }), 'aria-hidden': 'true' }),
      el('span', { class: 'row__body' }, [
        el('span', { class: 'row__title', text: title }),
        meta ? el('span', { class: 'row__meta', text: meta }) : null,
      ]),
      el('span', { class: 'row__chev', html: icon('chevron', { size: 18 }) }),
    ]),
  ]);
}

function infoRow(label, value) {
  return el('li', { class: 'row row--static' }, [
    el('span', { class: 'label grow', text: label }),
    el('span', { style: 'font-weight:550;text-align:right;font-size:0.88rem', text: value }),
  ]);
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function safeParse(text) {
  try { return parseAmountToPaise(text); } catch { return null; }
}
