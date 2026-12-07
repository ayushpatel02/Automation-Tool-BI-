/**
 * ui/onboarding.js — the first run.
 *
 * Three steps, in the order the app actually needs them:
 *   1. add a payment method
 *   2. set this month's expected income and a few allocations
 *   3. log the first transaction
 *
 * Every step can be skipped. Nothing here is a wall.
 */

import { el, icon, field, announce, tintStyle, clear } from './dom.js';
import { formatPaise, parseAmountToPaise } from '../money.js';
import { currentMonthKey, formatMonthLong } from '../dates.js';
import { methods as methodRepo, budgets, settings as settingsRepo, txns } from '../repo.js';
import { store, refreshCaches, emitChange, pickableCategories } from '../store.js';
import { SUGGESTED_METHODS, APP_NAME } from '../constants.js';
import { openAddTransaction } from './add-transaction.js';
import { logoSvg } from './logo.js';

export async function renderOnboarding({ navigate, finish }) {
  const out = el('div', { class: 'onboard' });
  let step = (await txns.count()) > 0 ? 3 : store.methods.length > 0 ? 2 : 1;

  const steps = el('div', { class: 'onboard__steps', 'aria-hidden': 'true' });
  const content = el('div', {});

  function renderSteps() {
    clear(steps);
    for (let i = 1; i <= 3; i++) {
      steps.append(el('span', { class: i <= step ? 'onboard__step onboard__step--on' : 'onboard__step' }));
    }
  }

  async function done() {
    await settingsRepo.patch({ onboardingDone: true });
    await refreshCaches();
    emitChange('onboarding');
    finish();
  }

  function go(next) {
    step = next;
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function skipLink(label, onClick) {
    return el('button', {
      class: 'btn btn--ghost', type: 'button', text: label, style: 'margin-top:8px',
      on: { click: onClick },
    });
  }

  /* ----------------------------------------------------------- step one */

  function stepMethods() {
    const chosen = new Set();
    const grid = el('div', { class: 'stack' });

    for (const m of SUGGESTED_METHODS) {
      const row = el('button', {
        class: 'row', type: 'button',
        style: 'border:1px solid var(--border);border-radius:12px;background:var(--surface)',
        'aria-pressed': 'false',
      }, [
        el('span', { class: 'row__icon', style: tintStyle(m.colour), text: m.icon, 'aria-hidden': 'true' }),
        el('span', { class: 'row__body' }, [
          el('span', { class: 'row__title', text: m.name }),
          el('span', { class: 'row__meta', text: m.type === 'credit_card' ? 'Tracks outstanding and billing day' : 'Tracks a balance' }),
        ]),
        el('span', { class: 'row__chev', html: icon('check', { size: 18 }), style: 'opacity:0' }),
      ]);
      row.addEventListener('click', () => {
        const on = chosen.has(m.name);
        if (on) chosen.delete(m.name); else chosen.add(m.name);
        row.setAttribute('aria-pressed', String(!on));
        row.style.borderColor = on ? 'var(--border)' : 'var(--accent)';
        row.style.background = on ? 'var(--surface)' : 'var(--accent-soft)';
        row.lastChild.style.opacity = on ? '0' : '1';
        nextBtn.disabled = chosen.size === 0;
        nextBtn.textContent = chosen.size === 0 ? 'Pick at least one' : `Add ${chosen.size} and continue`;
      });
      grid.append(row);
    }

    const nextBtn = el('button', {
      class: 'btn btn--primary btn--block', type: 'button', text: 'Pick at least one', disabled: true,
      on: {
        click: async () => {
          nextBtn.disabled = true;
          for (const m of SUGGESTED_METHODS) {
            if (chosen.has(m.name)) await methodRepo.create(m);
          }
          await refreshCaches();
          emitChange('methods');
          announce(`${chosen.size} payment methods added.`);
          go(2);
        },
      },
    });

    return el('div', {}, [
      el('h1', { class: 'mb-2', text: 'How do you pay?' }),
      el('p', { class: 'text-sm text-muted mb-4', text: 'Pick the ones you use. Every transaction is logged against one of them, and you can add, rename or remove them later.' }),
      el('div', { class: 'card' }, [grid]),
      nextBtn,
      skipLink('Skip for now', () => go(2)),
    ]);
  }

  /* ----------------------------------------------------------- step two */

  function stepBudget() {
    const monthKey = currentMonthKey();
    // No aria-label here: field() wraps it in a real <label>, and an
    // aria-label would override that visible name for screen-reader users.
    const incomeInput = el('input', {
      type: 'text', inputmode: 'decimal', placeholder: '0.00',
    });

    // Offer the handful of categories most people budget first.
    const starters = ['Rent', 'Groceries', 'Food & Dining', 'Transport & Fuel', 'Bills & Utilities', 'Investments & SIP'];
    const pool = pickableCategories('expense');
    const picks = starters
      .map((name) => pool.find((c) => c.name === name))
      .filter(Boolean);

    const allocations = new Map();
    const rows = el('div', { class: 'stack' });

    const totalLine = el('p', { class: 'hint', style: 'margin-top:12px' });
    function refreshTotal() {
      const income = safeParse(incomeInput.value) || 0;
      let allocated = 0;
      for (const v of allocations.values()) allocated += v;
      const left = income - allocated;
      totalLine.textContent = income === 0
        ? 'Put in your expected income above to see what is left over.'
        : left >= 0
          ? `${formatPaise(allocated)} allocated · ${formatPaise(left)} unallocated.`
          : `${formatPaise(allocated)} allocated — that is ${formatPaise(-left)} more than you expect to earn.`;
      totalLine.className = income > 0 && left < 0 ? 'field__error' : 'hint';
    }
    incomeInput.addEventListener('input', refreshTotal);

    for (const c of picks) {
      const amt = el('input', {
        type: 'text', inputmode: 'decimal', placeholder: '0.00',
        'aria-label': `Budget for ${c.name} in rupees`,
      });
      amt.addEventListener('input', () => {
        allocations.set(c.id, safeParse(amt.value) || 0);
        refreshTotal();
      });
      rows.append(el('div', { class: 'flex', style: 'gap:10px' }, [
        el('span', {
          style: `width:30px;height:30px;border-radius:9px;display:grid;place-items:center;flex:0 0 auto;${tintStyle(c.colour)}`,
          text: c.icon, 'aria-hidden': 'true',
        }),
        el('span', { class: 'grow truncate', style: 'font-weight:550;font-size:0.9rem', text: c.name }),
        el('div', { style: 'width:116px;flex:0 0 auto' }, [amt]),
      ]));
    }
    refreshTotal();

    return el('div', {}, [
      el('h1', { class: 'mb-2', text: `Your ${formatMonthLong(monthKey)} budget` }),
      el('p', { class: 'text-sm text-muted mb-4', text: 'Start with what you expect to earn, then share out as much or as little as you like. You can refine it any time, and copy it forward next month in one tap.' }),
      el('div', { class: 'card' }, [
        field('Expected income this month', incomeInput, { hint: 'Salary plus anything else you expect.' }),
        el('span', { class: 'field__label', text: 'A few categories to start with' }),
        rows,
        totalLine,
      ]),
      el('button', {
        class: 'btn btn--primary btn--block', type: 'button', text: 'Save and continue',
        on: {
          click: async () => {
            const income = safeParse(incomeInput.value) || 0;
            const list = [...allocations.entries()]
              .filter(([, amount]) => amount > 0)
              .map(([categoryId, amount]) => ({ categoryId, amount, carryOver: false }));
            if (income > 0 || list.length > 0) {
              await budgets.upsert({ month: monthKey, expectedIncome: income, allocations: list });
              emitChange('budgets');
              announce('Budget saved.');
            }
            go(3);
          },
        },
      }),
      skipLink('Skip — I’ll set a budget later', () => go(3)),
    ]);
  }

  /* --------------------------------------------------------- step three */

  function stepFirstTransaction() {
    return el('div', {}, [
      el('h1', { class: 'mb-2', text: 'Log your first transaction' }),
      el('p', { class: 'text-sm text-muted mb-4', text: 'Type the amount, tap a category, tap Save. The date and payment method are already filled in, so it takes about five seconds. That is the whole loop — everything else in the app is built on it.' }),
      el('div', { class: 'card', style: 'text-align:left' }, [
        el('ol', { style: 'padding-left:22px;margin:0;font-size:0.9rem;line-height:1.9' }, [
          el('li', { text: 'Tap the Add button, bottom right, from any screen.' }),
          el('li', { text: 'Type the amount — the keypad is already focused.' }),
          el('li', { text: 'Tap a category tile. The ones you use most float to the front over time.' }),
          el('li', { text: 'Save, or “Save & add another” to keep going.' }),
        ]),
      ]),
      el('button', {
        class: 'btn btn--primary btn--block', type: 'button',
        html: `${icon('plus', { size: 18 })}<span>Add a transaction now</span>`,
        disabled: store.methods.length === 0,
        on: {
          click: async () => {
            await openAddTransaction();
            await done();
          },
        },
      }),
      store.methods.length === 0
        ? el('p', { class: 'hint', style: 'margin-top:10px', text: 'Add a payment method first — you skipped that step.' })
        : null,
      skipLink('Go to the app', () => done()),
    ]);
  }

  function render() {
    clear(content);
    renderSteps();
    content.append(step === 1 ? stepMethods() : step === 2 ? stepBudget() : stepFirstTransaction());
  }

  out.append(
    el('div', { class: 'onboard__logo', html: logoSvg(76) }),
    el('p', {
      class: 'text-xs text-muted',
      style: 'letter-spacing:.08em;text-transform:uppercase;font-weight:700;margin-bottom:14px',
      text: `Welcome to ${APP_NAME}`,
    }),
    steps,
    content,
  );

  render();
  return out;
}

function safeParse(text) {
  try { return parseAmountToPaise(text); } catch { return null; }
}
