/**
 * dates.js — local-date helpers. No timezone games.
 *
 * A transaction date is a plain 'YYYY-MM-DD' string representing the user's
 * local calendar day. We never build a Date from it without forcing local
 * noon, because `new Date('2026-03-01')` parses as UTC midnight and can shift
 * the day backwards in IST.
 */

export const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
export const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const pad = (n) => String(n).padStart(2, '0');

/** Today as 'YYYY-MM-DD' in local time. */
export function todayISO(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Parse 'YYYY-MM-DD' to a local Date at noon (safe from DST/UTC shifts). */
export function parseISO(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}

/** Date -> 'YYYY-MM-DD' using local fields. */
export function toISO(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function isValidISO(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return false;
  const d = parseISO(iso);
  return toISO(d) === iso;
}

/** 'YYYY-MM-DD' -> 'DD/MM/YYYY' */
export function formatDMY(iso) {
  if (!isValidISO(iso)) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

/** 'YYYY-MM-DD' -> '7 Dec 2026' */
export function formatLong(iso) {
  if (!isValidISO(iso)) return '';
  const d = parseISO(iso);
  return `${d.getDate()} ${MONTH_SHORT[d.getMonth()]} ${d.getFullYear()}`;
}

/** Friendly day heading: 'Today', 'Yesterday', or 'Mon, 7 Dec'. */
export function formatDayHeading(iso, today = todayISO()) {
  if (iso === today) return 'Today';
  if (iso === addDays(today, -1)) return 'Yesterday';
  const d = parseISO(iso);
  const sameYear = d.getFullYear() === parseISO(today).getFullYear();
  const base = `${DAY_SHORT[d.getDay()]}, ${d.getDate()} ${MONTH_SHORT[d.getMonth()]}`;
  return sameYear ? base : `${base} ${d.getFullYear()}`;
}

export function addDays(iso, n) {
  const d = parseISO(iso);
  d.setDate(d.getDate() + n);
  return toISO(d);
}

/** Days from `fromISO` to `toISO` inclusive of neither end (plain difference). */
export function daysBetween(fromISO, toISO_) {
  const a = parseISO(fromISO).getTime();
  const b = parseISO(toISO_).getTime();
  return Math.round((b - a) / 86400000);
}

/* ---------------------------------------------------------------- months */

/** 'YYYY-MM' key for a date string. Note: this is the *calendar* month. */
export function calendarMonthKey(iso) {
  return String(iso).slice(0, 7);
}

export function isValidMonthKey(key) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(key || ''));
}

/** 'YYYY-MM' + n months -> 'YYYY-MM' */
export function addMonths(monthKey, n) {
  const [y, m] = monthKey.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12 + 12) % 12;
  return `${ny}-${pad(nm + 1)}`;
}

export function currentMonthKey(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
}

/** Number of days in the calendar month of 'YYYY-MM'. */
export function daysInCalendarMonth(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

/**
 * Inclusive date bounds of a budget month.
 *
 * monthStartDay = 1 (the default, and what this build is configured for)
 * gives the plain calendar month: 2026-03 -> 2026-03-01 .. 2026-03-31.
 *
 * monthStartDay = 28 gives a salary-style cycle where the month labelled
 * 2026-03 runs 2026-02-28 .. 2026-03-27. A start day past the end of a short
 * month is clamped to that month's last day (so 31 behaves sanely in Feb).
 *
 * @param {string} monthKey 'YYYY-MM'
 * @param {number} monthStartDay 1..28 (values above 28 are clamped per month)
 * @returns {{from:string, to:string, days:number}}
 */
export function monthBounds(monthKey, monthStartDay = 1) {
  const startDay = Math.max(1, Math.min(31, Math.trunc(monthStartDay) || 1));

  if (startDay === 1) {
    const [y, m] = monthKey.split('-').map(Number);
    const last = new Date(y, m, 0).getDate();
    return { from: `${monthKey}-01`, to: `${monthKey}-${pad(last)}`, days: last };
  }

  // Cycle starts in the *previous* calendar month and ends the day before
  // the start day of this labelled month.
  const prev = addMonths(monthKey, -1);
  const fromDay = Math.min(startDay, daysInCalendarMonth(prev));
  const from = `${prev}-${pad(fromDay)}`;

  const thisDay = Math.min(startDay, daysInCalendarMonth(monthKey));
  const to = addDays(`${monthKey}-${pad(thisDay)}`, -1);

  return { from, to, days: daysBetween(from, to) + 1 };
}

/** Which budget month does a date fall in, given monthStartDay? */
export function monthKeyForDate(iso, monthStartDay = 1) {
  if (Math.trunc(monthStartDay || 1) === 1) return calendarMonthKey(iso);
  const cal = calendarMonthKey(iso);
  // A date on/after the start day belongs to the *next* labelled month.
  const day = Number(iso.slice(8, 10));
  const startDay = Math.min(Math.trunc(monthStartDay), daysInCalendarMonth(cal));
  return day >= startDay ? addMonths(cal, 1) : cal;
}

/** 'YYYY-MM' -> 'March 2026' */
export function formatMonthLong(monthKey) {
  if (!isValidMonthKey(monthKey)) return '';
  const [y, m] = monthKey.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

/** 'YYYY-MM' -> 'Mar 26' */
export function formatMonthShort(monthKey) {
  if (!isValidMonthKey(monthKey)) return '';
  const [y, m] = monthKey.split('-').map(Number);
  return `${MONTH_SHORT[m - 1]} ${String(y).slice(2)}`;
}

/** The last `n` month keys ending at `endKey`, oldest first. */
export function lastNMonths(endKey, n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(addMonths(endKey, -i));
  return out;
}

/**
 * Progress through a budget month as of `today`.
 * Clamps correctly for past months (fully elapsed) and future months (not started).
 * @returns {{daysTotal:number, daysElapsed:number, daysLeft:number, inProgress:boolean}}
 */
export function monthProgress(monthKey, monthStartDay = 1, today = todayISO()) {
  const { from, to, days } = monthBounds(monthKey, monthStartDay);
  if (today < from) return { daysTotal: days, daysElapsed: 0, daysLeft: days, inProgress: false };
  if (today > to) return { daysTotal: days, daysElapsed: days, daysLeft: 0, inProgress: false };
  const elapsed = daysBetween(from, today) + 1;
  return { daysTotal: days, daysElapsed: elapsed, daysLeft: days - elapsed, inProgress: true };
}

export function nowISOStamp() {
  return new Date().toISOString();
}
