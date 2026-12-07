/**
 * money.js — exact integer money handling.
 *
 * RULE: every amount in this app is an integer number of paise.
 *   ₹1,250.50  ->  125050
 *   ₹0.01      ->       1
 * Floats are never used for money. Parsing and formatting are done with
 * string arithmetic so there is no rounding drift anywhere, ever.
 * Division (averages, percentages) rounds explicitly and only at the
 * display boundary.
 */

export const MAX_PAISE = 9_007_199_254_740_990; // stays inside Number.MAX_SAFE_INTEGER

/** Thrown for input that is not a valid money string. */
export class MoneyParseError extends Error {}

/**
 * Parse a user-typed amount into integer paise, exactly.
 * Accepts: "1250.5", "1,250.50", "₹ 1,250.50", "1250", ".5", "1250.", "-5"
 * Rejects: "", "abc", "1.234" (more than 2 decimals), "1.2.3"
 * @param {string|number} input
 * @returns {number} integer paise (may be negative if input was negative)
 */
export function parseAmountToPaise(input) {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new MoneyParseError('Not a finite number');
    // A number input is treated as rupees; go via string to avoid float drift.
    input = input.toFixed(2);
  }
  if (typeof input !== 'string') throw new MoneyParseError('Not a string');

  let s = input.trim().replace(/[₹\s,_]/g, '');
  if (s === '') throw new MoneyParseError('Empty amount');

  let negative = false;
  if (s[0] === '-') { negative = true; s = s.slice(1); }
  else if (s[0] === '+') { s = s.slice(1); }

  if (!/^\d*\.?\d*$/.test(s) || s === '' || s === '.') {
    throw new MoneyParseError(`Not a valid amount: "${input}"`);
  }

  let [intPart, fracPart = ''] = s.split('.');
  if (fracPart.length > 2) throw new MoneyParseError('More than 2 decimal places');

  intPart = intPart === '' ? '0' : intPart;
  fracPart = (fracPart + '00').slice(0, 2);

  // String concat then one integer parse: no float multiplication involved.
  const digits = (intPart + fracPart).replace(/^0+(?=\d)/, '');
  const paise = Number(digits);
  if (!Number.isSafeInteger(paise)) throw new MoneyParseError('Amount too large');

  return negative ? -paise : paise;
}

/**
 * Split integer paise into its rupee and paise digit strings, exactly.
 * @param {number} paise
 * @returns {{negative:boolean, rupees:string, paise:string}}
 */
export function splitPaise(paise) {
  if (!Number.isInteger(paise)) throw new MoneyParseError('paise must be an integer');
  const negative = paise < 0;
  const s = String(Math.abs(paise)).padStart(3, '0');
  return { negative, rupees: s.slice(0, -2), paise: s.slice(-2) };
}

/**
 * Group a digit string with Indian digit grouping: 1234567 -> "12,34,567".
 * Last three digits, then groups of two.
 * @param {string} digits
 */
export function groupIndian(digits) {
  if (digits.length <= 3) return digits;
  const head = digits.slice(0, -3);
  const tail = digits.slice(-3);
  const groups = [];
  let i = head.length;
  while (i > 2) { groups.unshift(head.slice(i - 2, i)); i -= 2; }
  if (i > 0) groups.unshift(head.slice(0, i));
  return groups.join(',') + ',' + tail;
}

/**
 * Format integer paise as INR for display.
 * @param {number} paise
 * @param {object} [opts]
 * @param {boolean} [opts.symbol=true]      prefix with ₹
 * @param {boolean} [opts.decimals=true]    show .00
 * @param {'auto'|'always'|'never'} [opts.sign='auto']
 * @returns {string} e.g. "₹1,25,000.00"
 */
export function formatPaise(paise, opts = {}) {
  const { symbol = true, decimals = true, sign = 'auto' } = opts;
  if (paise == null || !Number.isFinite(paise)) paise = 0;
  const p = Math.trunc(paise);
  const { negative, rupees, paise: frac } = splitPaise(p);

  // `decimals: false` is for compact lists, but it must never turn a real
  // amount into "₹0" — a 1-paisa transaction has to look like money. Below a
  // rupee, the paise are the whole value, so they are always shown.
  const showDecimals = decimals || (p !== 0 && Math.abs(p) < 100);

  let out = groupIndian(rupees);
  if (showDecimals) out += '.' + frac;
  if (symbol) out = '₹' + out;

  if (negative) out = '-' + out;
  else if (sign === 'always' && p !== 0) out = '+' + out;

  return out;
}

/**
 * Compact display for charts and tiles: ₹1.2L, ₹45.3k, ₹820.
 * Still derived from integer paise; only the label is approximate.
 */
export function formatPaiseCompact(paise) {
  const p = Math.abs(Math.trunc(paise || 0));
  const sign = (paise || 0) < 0 ? '-' : '';
  const rupees = Math.trunc(p / 100);
  if (rupees >= 10_000_000) return `${sign}₹${(rupees / 10_000_000).toFixed(rupees % 10_000_000 === 0 ? 0 : 1)}Cr`;
  if (rupees >= 100_000) return `${sign}₹${(rupees / 100_000).toFixed(rupees % 100_000 === 0 ? 0 : 1)}L`;
  if (rupees >= 1_000) return `${sign}₹${(rupees / 1_000).toFixed(rupees % 1_000 === 0 ? 0 : 1)}k`;
  return `${sign}${formatPaise(p, { decimals: false })}`;
}

/** Sum a list of integers safely. */
export function sum(list) {
  let t = 0;
  for (const n of list) t += Math.trunc(n || 0);
  return t;
}

/**
 * Percentage of `part` out of `whole`, rounded to an integer.
 * Returns null when `whole` is 0 (no budget) so callers must handle it
 * explicitly rather than rendering NaN or Infinity.
 */
export function percentOf(part, whole) {
  if (!whole) return null;
  return Math.round((Math.trunc(part) * 100) / Math.trunc(whole));
}

/**
 * Divide paise into `n` parts, rounding explicitly. Used for averages only.
 * @returns {number} integer paise
 */
export function dividePaise(paise, n) {
  if (!n) return 0;
  return Math.round(Math.trunc(paise) / n);
}
