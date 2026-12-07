/**
 * ui/charts.js — every chart in the app, hand-written. No chart library, so
 * the offline bundle stays dependency-free.
 *
 * Forms are chosen by the job the data does, not by decoration:
 *   magnitude by category      → ranked horizontal bars, one hue
 *   several ratios vs a limit  → meter list (one bar per named row)
 *   one whole split into parts → thin segmented bar above a list that
 *                                already carries each part's name and amount
 *   change over time           → grouped columns, two series, one axis
 *
 * Rules held to throughout:
 *   • one axis, never two scales
 *   • colour follows the entity, never its rank
 *   • a legend whenever there are two series; no legend box for one
 *   • labels wear text tokens, never the series colour
 *   • 2px surface gap between touching marks; 4px rounded data-ends
 *   • every chart has a table view, so nothing is gated behind colour
 *   • zero data renders an empty state, never NaN
 */

import { el, frag, icon, emptyState, tintStyle } from './dom.js';
import { formatPaise, formatPaiseCompact, percentOf } from '../money.js';
import { formatMonthShort } from '../dates.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    node.setAttribute(k, String(v));
  }
  for (const c of [].concat(children)) {
    if (c == null || c === false) continue;
    node.append(typeof c === 'string' || typeof c === 'number' ? String(c) : c);
  }
  return node;
}

/** Native tooltip plus an accessible name for one mark. */
function withTitle(node, text) {
  node.append(svgEl('title', {}, text));
  return node;
}

/* ------------------------------------------------------- the table view */

/**
 * The table that backs every chart. Always rendered, collapsed by default,
 * so a reader who cannot use the colours still has every number.
 */
export function tableView(caption, head, rows) {
  const table = el('table', {
    style: 'width:100%;border-collapse:collapse;font-size:0.84rem;margin-top:12px',
  }, [
    el('caption', { class: 'visually-hidden', text: caption }),
    el('thead', {}, [
      el('tr', {}, head.map((h, i) => el('th', {
        scope: 'col',
        style: `text-align:${i === 0 ? 'left' : 'right'};padding:6px 8px;border-bottom:1px solid var(--border);color:var(--text-muted);font-size:0.76rem;font-weight:650`,
        text: h,
      }))),
    ]),
    el('tbody', {}, rows.map((r) => el('tr', {}, r.map((cell, i) => el(i === 0 ? 'th' : 'td', {
      scope: i === 0 ? 'row' : null,
      style: `text-align:${i === 0 ? 'left' : 'right'};padding:6px 8px;border-bottom:1px solid var(--border);font-weight:${i === 0 ? '550' : '400'};${i > 0 ? 'font-variant-numeric:tabular-nums;' : ''}`,
      text: cell,
    }))))),
  ]);

  return el('details', { style: 'margin-top:4px' }, [
    el('summary', {
      style: 'cursor:pointer;font-size:0.8rem;color:var(--text-muted);font-weight:600;min-height:32px;display:flex;align-items:center',
      text: 'Show the numbers',
    }),
    table,
  ]);
}

/* ------------------------------------------------- ranked horizontal bars */

/**
 * Ranked horizontal bars — the form for "compare magnitude by category".
 * One hue, largest first, the value labelled at the tip of each bar.
 * No legend: there is only one series, and the card title says what it is.
 *
 * @param {object} args
 * @param {{label:string, value:number, icon?:string, colour?:string, meta?:string}[]} args.items
 * @param {string} [args.hue]  CSS colour for the bars (one hue for all)
 * @param {number} [args.max]  scale maximum; defaults to the largest value
 * @param {boolean} [args.useItemColour]  paint each bar in its own entity colour
 */
export function rankedBars({ items, hue = 'var(--viz-1)', max = null, useItemColour = false, caption = 'Breakdown', unitLabel = 'Amount' }) {
  const data = items.filter((d) => d.value > 0).sort((a, b) => b.value - a.value);
  if (data.length === 0) return null;

  const scale = max || data[0].value;
  const total = data.reduce((n, d) => n + d.value, 0);

  const bars = data.map((d) => {
    const pct = scale > 0 ? Math.max(1.5, (d.value * 100) / scale) : 0;
    const share = percentOf(d.value, total);
    return el('div', {}, [
      el('div', { class: 'bar__top' }, [
        el('span', { class: 'bar__name' }, [
          d.icon
            ? el('span', {
              style: `width:20px;height:20px;border-radius:6px;display:grid;place-items:center;font-size:0.72rem;flex:0 0 auto;${tintStyle(d.colour || '#6B6459')}`,
              text: d.icon,
              'aria-hidden': 'true',
            })
            : el('span', { class: 'chart-legend__swatch', style: `background:${useItemColour ? (d.colour || hue) : hue}` }),
          el('span', { text: d.label }),
        ]),
        // One number at the tip: the amount. The share lives in the table.
        el('span', { class: 'bar__val', text: formatPaise(d.value, { decimals: false }) }),
      ]),
      el('div', { class: 'bar__track' }, [
        el('div', {
          class: 'bar__fill',
          style: `width:${pct}%;background:${useItemColour ? (d.colour || hue) : hue};border-radius:0 4px 4px 0`,
          role: 'img',
          'aria-label': `${d.label}: ${formatPaise(d.value)}${share != null ? `, ${share}% of the total` : ''}`,
        }),
      ]),
    ]);
  });

  return el('div', {}, [
    el('div', { class: 'bars' }, bars),
    tableView(caption, ['Category', unitLabel, 'Share'],
      data.map((d) => [d.label, formatPaise(d.value), `${percentOf(d.value, total) ?? 0}%`])),
  ]);
}

/* ------------------------------------------------------------ meter list */

/**
 * Meter list — several ratios, one per named row, each against its own limit.
 * This is the budget-vs-actual form. State is carried by a word as well as a
 * colour, so it never depends on hue.
 *
 * @param {object[]} rows  output of budget.monthSummary().rows
 * @param {(row:object)=>void} [onRowClick]
 */
export function meterList(rows, onRowClick = null, { stateLabel }) {
  if (rows.length === 0) return null;

  const items = rows.map((r) => {
    const pct = r.budgeted > 0 ? Math.min(100, (r.actual * 100) / r.budgeted) : 0;
    const fillClass = r.state === 'over' ? 'meter__fill meter__fill--over'
      : r.state === 'warn' ? 'meter__fill meter__fill--warn'
        : r.state === 'none' ? 'meter__fill meter__fill--none'
          : 'meter__fill';

    const amountLine = r.hasBudget
      ? `${formatPaise(r.actual, { decimals: false })} of ${formatPaise(r.budgeted, { decimals: false })}`
      : `${formatPaise(r.actual, { decimals: false })} spent · no budget set`;

    const diffLine = r.hasBudget
      ? (r.difference >= 0
        ? `${formatPaise(r.difference, { decimals: false })} left`
        : `${formatPaise(-r.difference, { decimals: false })} over`)
      : '—';

    const content = el('div', { style: 'width:100%' }, [
      el('div', { class: 'bar__top' }, [
        el('span', { class: 'bar__name' }, [
          el('span', {
            style: `width:26px;height:26px;border-radius:8px;display:grid;place-items:center;font-size:0.85rem;flex:0 0 auto;${tintStyle(r.colour)}`,
            text: r.icon,
            'aria-hidden': 'true',
          }),
          el('span', { text: r.name }),
        ]),
        el('span', {
          class: r.difference < 0 && r.hasBudget ? 'bar__val num--over' : 'bar__val',
          text: diffLine,
        }),
      ]),
      el('div', { class: 'meter', role: 'img', 'aria-label': `${r.name}: ${amountLine}. ${stateLabel(r.state)}.` }, [
        el('div', { class: fillClass, style: `width:${pct}%` }),
      ]),
      el('div', { class: 'flex-between', style: 'margin-top:5px' }, [
        el('span', { class: 'text-xs text-muted', text: amountLine }),
        el('span', {
          class: `state-badge state-badge--${r.state}`,
          text: r.pctUsed != null ? `${r.pctUsed}% · ${stateLabel(r.state)}` : stateLabel(r.state),
        }),
      ]),
    ]);

    if (!onRowClick) return el('li', { style: 'padding:14px 16px;border-bottom:1px solid var(--border)' }, [content]);

    return el('li', { style: 'border-bottom:1px solid var(--border)' }, [
      el('button', {
        type: 'button',
        style: 'width:100%;text-align:left;background:none;border:0;padding:14px 16px;font:inherit;color:inherit;cursor:pointer;min-height:44px',
        on: { click: () => onRowClick(r) },
      }, [content]),
    ]);
  });

  return el('ul', { class: 'list' }, items);
}

/* -------------------------------------------------- thin segmented bar */

/**
 * Thin segmented bar — one whole split into parts, sitting above a list that
 * carries each part's name and amount. No text on the bar: the list has the
 * figures, and a swatch on each row replaces the legend.
 *
 * 2px surface gaps separate the segments, so neighbours read as distinct
 * without a stroke.
 *
 * @param {{label:string, value:number, colour:string, icon?:string}[]} parts
 */
export function segmentedBar(parts, { height = 14, caption = 'Split', unitLabel = 'Amount' } = {}) {
  const data = parts.filter((p) => p.value > 0).sort((a, b) => b.value - a.value);
  const total = data.reduce((n, p) => n + p.value, 0);
  if (total <= 0) return null;

  const width = 1000;              // viewBox units; scales to any container
  const gap = 3;                   // ≈2px once scaled down
  const usable = width - gap * Math.max(0, data.length - 1);

  const svg = svgEl('svg', {
    class: 'chart',
    viewBox: `0 0 ${width} ${height}`,
    height,
    preserveAspectRatio: 'none',
    role: 'img',
    'aria-label': `${caption}: ${data.map((p) => `${p.label} ${formatPaise(p.value)}`).join(', ')}`,
  });

  let x = 0;
  for (const p of data) {
    const w = Math.max(4, (p.value / total) * usable);
    svg.append(withTitle(
      svgEl('rect', {
        x: x.toFixed(2), y: 0, width: w.toFixed(2), height,
        rx: 3, fill: p.colour,
      }),
      `${p.label}: ${formatPaise(p.value)} (${percentOf(p.value, total)}%)`,
    ));
    x += w + gap;
  }

  const list = el('ul', { class: 'list', style: 'margin-top:14px' }, data.map((p) => el('li', {
    class: 'flex-between',
    style: 'padding:8px 0;border-bottom:1px solid var(--border)',
  }, [
    el('span', { class: 'flex', style: 'gap:9px;min-width:0' }, [
      el('span', { class: 'chart-legend__swatch', style: `background:${p.colour}`, 'aria-hidden': 'true' }),
      el('span', { class: 'truncate text-sm', text: p.icon ? `${p.icon} ${p.label}` : p.label }),
    ]),
    el('span', { class: 'num text-sm' }, [
      formatPaise(p.value, { decimals: false }),
      el('span', { class: 'text-muted', text: `  ${percentOf(p.value, total)}%` }),
    ]),
  ])));

  return el('div', {}, [
    svg,
    list,
    tableView(caption, ['Part', unitLabel, 'Share'],
      data.map((p) => [p.label, formatPaise(p.value), `${percentOf(p.value, total)}%`])),
  ]);
}

/* -------------------------------------------------------- grouped columns */

/**
 * Month-on-month trend. Two series — spent and income — in the same unit on
 * ONE axis (never a second scale). Legend always present; only the latest
 * month is directly labelled, so the labels stay readable.
 *
 * @param {{monthKey:string, spent:number, income:number}[]} months  oldest first
 */
export function trendColumns(months, { showIncome = true } = {}) {
  const data = months || [];
  if (data.length === 0 || data.every((m) => m.spent === 0 && m.income === 0)) return null;

  const peak = Math.max(1, ...data.map((m) => Math.max(m.spent, showIncome ? m.income : 0)));
  const niceMax = niceCeil(peak);

  const W = 720;
  const H = 240;
  const padL = 56;
  const padR = 12;
  const padT = 18;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const svg = svgEl('svg', {
    class: 'chart',
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': `Spending by month. ${data.map((m) => `${formatMonthShort(m.monthKey)}: spent ${formatPaise(m.spent)}${showIncome ? `, income ${formatPaise(m.income)}` : ''}`).join('. ')}`,
  });

  // Gridlines + y ticks: hairline, solid, recessive. They carry the values
  // that are not directly labelled.
  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const value = (niceMax / ticks) * i;
    const y = padT + plotH - (plotH * i) / ticks;
    svg.append(svgEl('line', {
      x1: padL, x2: W - padR, y1: y.toFixed(1), y2: y.toFixed(1),
      stroke: 'var(--viz-grid)', 'stroke-width': 1,
    }));
    svg.append(svgEl('text', {
      x: padL - 8, y: (y + 4).toFixed(1),
      'text-anchor': 'end', class: 'chart__label', 'font-size': 11,
    }, formatPaiseCompact(value)));
  }

  const bandW = plotW / data.length;
  const gap = 2;                                    // the 2px surface gap
  const barW = Math.min(24, (bandW - 18 - gap) / (showIncome ? 2 : 1));

  data.forEach((m, i) => {
    const groupW = showIncome ? barW * 2 + gap : barW;
    const x0 = padL + bandW * i + (bandW - groupW) / 2;
    const isLast = i === data.length - 1;

    const column = (value, colour, offset, name) => {
      const h = niceMax > 0 ? (value / niceMax) * plotH : 0;
      if (h <= 0) return;
      const y = padT + plotH - h;
      // 4px rounded data-end, square at the baseline: a rect with a top
      // radius, plus a small square patch over the bottom corners.
      const r = Math.min(4, h);
      svg.append(withTitle(svgEl('path', {
        d: `M${(x0 + offset).toFixed(1)} ${(y + r).toFixed(1)}
            a${r} ${r} 0 0 1 ${r} ${-r}
            h${(barW - 2 * r).toFixed(1)}
            a${r} ${r} 0 0 1 ${r} ${r}
            V${(padT + plotH).toFixed(1)}
            h${-barW.toFixed(1)} Z`.replace(/\s+/g, ' '),
        fill: colour,
      }), `${formatMonthShort(m.monthKey)} ${name}: ${formatPaise(value)}`));

      // Label only the most recent column, on its cap.
      if (isLast) {
        svg.append(svgEl('text', {
          x: (x0 + offset + barW / 2).toFixed(1),
          y: Math.max(padT + 9, y - 6).toFixed(1),
          'text-anchor': 'middle', 'font-size': 11, 'font-weight': 650,
          fill: 'var(--text)',
        }, formatPaiseCompact(value)));
      }
    };

    column(m.spent, 'var(--viz-1)', 0, 'spent');
    if (showIncome) column(m.income, 'var(--viz-2)', barW + gap, 'income');

    svg.append(svgEl('text', {
      x: (padL + bandW * i + bandW / 2).toFixed(1),
      y: H - 10,
      'text-anchor': 'middle', class: 'chart__label', 'font-size': 11,
      'font-weight': isLast ? 650 : 400,
      fill: isLast ? 'var(--text)' : 'var(--text-muted)',
    }, formatMonthShort(m.monthKey)));
  });

  // Baseline.
  svg.append(svgEl('line', {
    x1: padL, x2: W - padR, y1: padT + plotH, y2: padT + plotH,
    stroke: 'var(--border-strong)', 'stroke-width': 1,
  }));

  const legend = showIncome
    ? el('div', { class: 'chart-legend' }, [
      el('span', { class: 'chart-legend__item' }, [
        el('span', { class: 'chart-legend__swatch', style: 'background:var(--viz-1)' }), 'Spent',
      ]),
      el('span', { class: 'chart-legend__item' }, [
        el('span', { class: 'chart-legend__swatch', style: 'background:var(--viz-2)' }), 'Income',
      ]),
    ])
    : null;

  return el('div', {}, [
    svg,
    legend,
    tableView('Spending and income by month',
      showIncome ? ['Month', 'Spent', 'Income'] : ['Month', 'Spent'],
      data.map((m) => showIncome
        ? [formatMonthShort(m.monthKey), formatPaise(m.spent), formatPaise(m.income)]
        : [formatMonthShort(m.monthKey), formatPaise(m.spent)])),
  ]);
}

/* ------------------------------------------------------------- sparkline */

/** A small trend line for a stat tile. One series, 2px, round caps. */
export function sparkline(values, { width = 120, height = 34, colour = 'var(--viz-1)' } = {}) {
  const data = (values || []).map((v) => Math.max(0, Math.trunc(v || 0)));
  if (data.length < 2) return null;

  const peak = Math.max(1, ...data);
  const stepX = width / (data.length - 1);
  const points = data.map((v, i) => [i * stepX, height - 3 - ((v / peak) * (height - 6))]);

  const svg = svgEl('svg', {
    class: 'chart', viewBox: `0 0 ${width} ${height}`, width, height,
    'aria-hidden': 'true', focusable: 'false',
  });

  svg.append(svgEl('polyline', {
    points: points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' '),
    fill: 'none', stroke: colour, 'stroke-width': 2,
    'stroke-linejoin': 'round', 'stroke-linecap': 'round',
  }));

  // End marker: ≥8px, with a 2px surface ring so it stays legible.
  const [lx, ly] = points[points.length - 1];
  svg.append(svgEl('circle', {
    cx: lx.toFixed(1), cy: ly.toFixed(1), r: 4,
    fill: colour, stroke: 'var(--viz-surface)', 'stroke-width': 2,
  }));

  return svg;
}

/* -------------------------------------------------------------- helpers */

/** Round a maximum up to a clean axis number. */
function niceCeil(value) {
  if (value <= 0) return 1;
  const mag = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10]) {
    if (value <= mag * step) return mag * step;
  }
  return mag * 10;
}

/** Shared "no data yet" block for a chart card. */
export function chartEmpty(message) {
  return el('p', { class: 'center-pad text-sm', style: 'padding:24px 8px', text: message });
}

export { emptyState, icon, frag };
