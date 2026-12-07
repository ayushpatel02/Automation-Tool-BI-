<div align="center">

<img src="icons/icon-192.png" width="96" height="96" alt="">

# Unfold

**Budget & Transaction Tracking — offline-first, no account, no server.**

Log a transaction in under ten seconds and watch the matching budget envelope
move. Built for daily spending in India: rupees, paise, `DD/MM/YYYY`,
`₹1,25,000.00`.

</div>

---

## What it is

A single-user personal finance app that runs entirely in your browser and
keeps everything on your device. It is installable to the iOS Home Screen and
works with the network switched off — not "degrades gracefully offline", but
**makes zero network requests at runtime**, by design.

The core loop:

> **log a transaction in under 10 seconds → see instantly how it moved the
> relevant budget envelope.**

### What it does

| | |
|---|---|
| **Fast logging** | Amount field focused on open, numeric keypad, today's date and last-used method prefilled, a visual grid of your most-used categories. A typical expense is **3 taps**. |
| **Budgets** | Per-category envelopes **and** an overall cap from expected income, with a live unallocated figure. Budget / actual / difference / % used per category. |
| **Carry-over** | Off by default, switchable per category. Carried amounts show as their own line, never silently folded in. |
| **Copy forward** | Copy last month's budget into this one in a tap. |
| **Transfers** | Between your own methods — cash withdrawal, wallet top-up, credit-card bill. Two linked legs, counted as neither income nor expense. |
| **Credit cards** | A purchase hits the budget on its **transaction date**, not when the bill is paid. Outstanding, available limit, statement day. |
| **Splits** | One transaction across several categories, with parts that must sum exactly to the total. |
| **Recurring** | Rent, EMI, subscriptions — generated on open, correctly dated even after a gap. |
| **Insights** | Where it went, daily burn rate vs safe-to-spend, month-on-month trend, how you paid, top merchants. |
| **Your data** | JSON export and import from day one, CSV as a secondary export, and a reset that asks you to type the word. |
| **Optional PIN** | Off by default. PBKDF2 via WebCrypto; the digits are never stored. |

### What it deliberately does not do

No bank or SMS integration, no statement import, no cloud sync, no accounts,
no multi-currency, no OCR, no analytics, no third-party anything. There is no
server component to run, and nothing to sign up for.

---

## Running it

It is plain HTML, CSS and ES modules. **There is no build step.** You need a
static file server only because ES modules and service workers do not load
from `file://`.

From the folder that holds `index.html`:

```bash
python3 -m http.server 8080
```

Then open <http://127.0.0.1:8080>. Any static server works equally well:

```bash
npx serve .
```

### Tests

The money and budget arithmetic lives in pure functions with no DOM or
IndexedDB dependency, so it is tested directly in Node — no browser, no
framework, no dependencies:

```bash
node tests/run.mjs
```

### Regenerating the icon

Only needed if you change the mark in `js/ui/logo.js`. The generated PNGs are
committed, so the app never needs this at runtime:

```bash
node tools/make-icons.mjs
```

---

## Deploying

The output **is** the source — copy the directory to any static host.

### Cloudflare Pages / Workers

```bash
npx wrangler pages deploy . --project-name unfold
```

Or connect the repository in the Cloudflare dashboard with:

- **Build command:** *(leave empty)*
- **Build output directory:** `/`

### Anywhere else

GitHub Pages, Netlify, S3, nginx, a USB stick — it is static files with
relative paths throughout, so it works from a subdirectory as happily as from
a domain root.

Two things the host must get right:

1. **Serve `.js` as `text/javascript`.** ES modules are refused otherwise.
2. **Serve over HTTPS** (or `localhost`). Service workers, and therefore
   offline mode and installation, require a secure context.

### Installing on iOS

Open it in Safari → Share → **Add to Home Screen**. It launches standalone
with no browser chrome and respects the notch and home indicator.

---

## How it is built

```
index.html              the shell — markup only
manifest.webmanifest    PWA manifest (192, 512, 512-maskable)
sw.js                   service worker: precache the shell, serve cache-first
css/styles.css          the whole design system; one palette, two themes
icons/                  generated PNGs + an SVG favicon

js/
  money.js              integer-paise arithmetic, INR formatting   ← pure
  dates.js              local dates, budget-month boundaries       ← pure
  budget.js             actuals, envelopes, carry-over, burn rate  ← pure
  constants.js          ids, seed categories, defaults
  db.js                 the only module that touches IndexedDB
  repo.js               the data layer: every read and write
  store.js              app state + the small cached tables
  pin.js                PBKDF2 app lock
  app.js                boot, router, header, nav, lock screen
  ui/
    dom.js              element helpers, icons, toasts, dialogs
    charts.js           every chart, hand-written SVG
    logo.js             the mark
    add-transaction.js  the fast-entry sheet
    screen-*.js         one module per screen
    onboarding.js       the first run

tests/run.mjs           103 unit tests over the pure modules
tools/make-icons.mjs    build-time icon rasteriser
```

### The rules this code holds itself to

**Money is never a float.** Every amount is an integer number of paise.
`₹1,250.50` is `125050`. Parsing and formatting are string operations, so
there is no rounding drift anywhere — `₹0.01` added ten thousand times is
exactly `₹100.00`, and `₹12,34,567.89` round-trips byte-for-byte. Division
(averages, percentages) rounds explicitly, and only at the display boundary.

**The maths is pure.** `money.js`, `dates.js` and `budget.js` take data and
return numbers. No DOM, no storage, no globals. That is what makes
`tests/run.mjs` possible, and it is where the budget rules actually live.

**One data layer.** Every read and write goes through `repo.js`, which is the
only caller of `db.js`, which is the only caller of IndexedDB. The invariants
— positive integer amounts, splits summing exactly, transfers always being
two legs, categories never orphaning transactions — are enforced there, not
in the UI, so they hold however the record was created.

**Compute, don't cache.** Balances, totals and budget actuals are always
recomputed from the transactions store. The one deliberate exception is the
merchant autocomplete index, and `merchants.rebuild()` can reconstruct it from
the transactions at any time.

**Colour is never the only signal.** Every budget state carries a word as well
as a hue ("Over budget", "Almost used up"), the over-budget meter is hatched
as well as red, and every chart has a table view behind it.

### Why these numbers are trustworthy

A transaction counts towards a category's actual when **all** of: it is a
debit; it is not excluded from budgets; it is not a transfer leg; its date is
inside the budget month. A split lands in its own categories instead of the
parent's. A reimbursement linked to an expense reduces that expense rather
than counting as income — so the money is never counted twice.

Those rules are stated once, in `budget.js`, and checked against a
hand-calculated month in the test suite.

---

## Known limitations

Worth knowing before you rely on it:

- **An export is the only backup.** Everything lives in this browser's storage
  on this device. Clearing site data deletes it. **iOS can evict browser
  storage on its own** when the device is short of space, and there is no
  warning when it does. Export regularly; the app nags you after 14 days.
- **One device.** There is no sync, by design. Moving to another device means
  exporting a JSON file and importing it there.
- **The PIN is a curtain, not a safe.** It hides the UI. It does not encrypt
  the database — anyone with the unlocked device and a browser console can
  still read it. It can always be removed from the lock screen, because being
  locked out of your own offline data would be worse than the privacy it buys.
- **Balances are computed, not fetched.** They are your opening balance plus
  what you have logged. If you don't log something, it isn't there.
- **Credit-card handling is deliberately simple.** Outstanding is everything
  charged minus everything paid to the card. There is no statement
  reconciliation, and no minimum-due or interest modelling.
- **Changing the budget cycle re-buckets history.** Switching from calendar
  months to a salary cycle changes which month past transactions fall in, and
  therefore what old budgets compare against. No transaction is modified.
- **Recurring rules generate on open.** If you don't open the app for two
  months, the transactions appear — correctly dated — the next time you do.
  A rule generates at most 120 occurrences per run.

---

## Licence

MIT. See [LICENSE](LICENSE).
