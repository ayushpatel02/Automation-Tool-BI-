/**
 * constants.js — fixed identifiers and the seed data set.
 *
 * System category IDs are hard-coded (not random UUIDs) so that transfer and
 * uncategorised semantics survive export/import between installs.
 */

export const SCHEMA_VERSION = 1;
export const DB_NAME = 'unfold';
export const DB_VERSION = 1;
export const APP_NAME = 'Unfold';

export const CAT_TRANSFER = 'sys-transfer';
export const CAT_UNCATEGORISED = 'sys-uncategorised';
export const SYSTEM_CATEGORY_IDS = [CAT_TRANSFER, CAT_UNCATEGORISED];

export const PAYMENT_TYPES = [
  { value: 'bank', label: 'Bank account', tracksBalance: true },
  { value: 'credit_card', label: 'Credit card', tracksBalance: false },
  { value: 'upi', label: 'UPI app', tracksBalance: true },
  { value: 'cash', label: 'Cash', tracksBalance: true },
  { value: 'wallet', label: 'Wallet', tracksBalance: true },
  { value: 'prepaid', label: 'Prepaid card', tracksBalance: true },
];

export function paymentTypeLabel(type) {
  return (PAYMENT_TYPES.find((t) => t.value === type) || {}).label || type;
}

/** The accent swatches offered for categories and payment methods. */
export const SWATCHES = [
  '#1F6F54', '#2E7D6B', '#36707F', '#3A6EA5', '#5B5FA8',
  '#7A4F9E', '#9C4A7A', '#B2475A', '#B9542E', '#A8731C',
  '#8A7A1E', '#5F7A2E', '#6B6459', '#4A5568',
];

/* ------------------------------------------------------------------ seeds */

/**
 * Seed categories. `key` is a stable slug used only to build deterministic
 * ids at seed time; the user can rename, recolour, archive or delete any of
 * these afterwards.
 *
 * Icons are single characters/emoji so the bundle needs no icon font and no
 * network request.
 */
export const SEED_CATEGORIES = [
  // --- system -------------------------------------------------------------
  { id: CAT_TRANSFER, name: 'Transfer', kind: 'expense', icon: '⇄', colour: '#6B6459', isSystem: true },
  { id: CAT_UNCATEGORISED, name: 'Uncategorised', kind: 'expense', icon: '•', colour: '#6B6459', isSystem: true },

  // --- expense ------------------------------------------------------------
  { key: 'rent', name: 'Rent', kind: 'expense', icon: '🏠', colour: '#3A6EA5' },
  { key: 'groceries', name: 'Groceries', kind: 'expense', icon: '🧺', colour: '#5F7A2E' },
  { key: 'food', name: 'Food & Dining', kind: 'expense', icon: '🍽️', colour: '#B9542E',
    children: [
      { key: 'food-eatout', name: 'Eating out', icon: '🍴' },
      { key: 'food-delivery', name: 'Delivery', icon: '🛵' },
      { key: 'food-chai', name: 'Chai & snacks', icon: '☕' },
    ] },
  { key: 'transport', name: 'Transport & Fuel', kind: 'expense', icon: '🚕', colour: '#36707F',
    children: [
      { key: 'transport-fuel', name: 'Fuel', icon: '⛽' },
      { key: 'transport-cab', name: 'Cab & auto', icon: '🚖' },
      { key: 'transport-metro', name: 'Metro & bus', icon: '🚇' },
    ] },
  { key: 'bills', name: 'Bills & Utilities', kind: 'expense', icon: '💡', colour: '#A8731C',
    children: [
      { key: 'bills-electricity', name: 'Electricity', icon: '⚡' },
      { key: 'bills-water', name: 'Water', icon: '💧' },
      { key: 'bills-gas', name: 'Gas', icon: '🔥' },
      { key: 'bills-internet', name: 'Internet', icon: '🌐' },
      { key: 'bills-mobile', name: 'Mobile', icon: '📱' },
    ] },
  { key: 'health', name: 'Health & Medical', kind: 'expense', icon: '🩺', colour: '#B2475A' },
  { key: 'shopping', name: 'Shopping', kind: 'expense', icon: '🛍️', colour: '#9C4A7A' },
  { key: 'education', name: 'Education', kind: 'expense', icon: '📚', colour: '#5B5FA8' },
  { key: 'entertainment', name: 'Entertainment & Subscriptions', kind: 'expense', icon: '🎬', colour: '#7A4F9E' },
  { key: 'travel', name: 'Travel', kind: 'expense', icon: '✈️', colour: '#2E7D6B' },
  { key: 'investments', name: 'Investments & SIP', kind: 'expense', icon: '📈', colour: '#1F6F54' },
  { key: 'insurance', name: 'Insurance', kind: 'expense', icon: '🛡️', colour: '#4A5568' },
  { key: 'emi', name: 'EMI & Loans', kind: 'expense', icon: '🏦', colour: '#8A7A1E' },
  { key: 'family', name: 'Family & Gifts', kind: 'expense', icon: '🎁', colour: '#B2475A' },
  { key: 'personal', name: 'Personal Care', kind: 'expense', icon: '✂️', colour: '#9C4A7A' },
  { key: 'household', name: 'Household Help', kind: 'expense', icon: '🧹', colour: '#6B6459' },
  { key: 'fees', name: 'Fees & Charges', kind: 'expense', icon: '🧾', colour: '#4A5568' },
  { key: 'misc', name: 'Miscellaneous', kind: 'expense', icon: '📦', colour: '#6B6459' },

  // --- income -------------------------------------------------------------
  { key: 'salary', name: 'Salary', kind: 'income', icon: '💼', colour: '#1F6F54' },
  { key: 'freelance', name: 'Freelance', kind: 'income', icon: '🧑‍💻', colour: '#2E7D6B' },
  { key: 'reimbursement', name: 'Reimbursement', kind: 'income', icon: '↩️', colour: '#36707F' },
  { key: 'interest', name: 'Interest & Dividends', kind: 'income', icon: '🪙', colour: '#A8731C' },
  { key: 'refund', name: 'Refund', kind: 'income', icon: '🔄', colour: '#5F7A2E' },
  { key: 'other-income', name: 'Other Income', kind: 'income', icon: '➕', colour: '#6B6459' },
];

/** Suggested payment methods offered during first-run setup. */
export const SUGGESTED_METHODS = [
  { name: 'Cash', type: 'cash', icon: '💵', colour: '#5F7A2E' },
  { name: 'UPI', type: 'upi', icon: '📲', colour: '#3A6EA5' },
  { name: 'Bank account', type: 'bank', icon: '🏦', colour: '#1F6F54' },
  { name: 'Credit card', type: 'credit_card', icon: '💳', colour: '#9C4A7A' },
  { name: 'Wallet', type: 'wallet', icon: '👛', colour: '#A8731C' },
];

export const DEFAULT_SETTINGS = Object.freeze({
  key: 'app',
  currency: 'INR',
  locale: 'en-IN',
  monthStartDay: 1,
  theme: 'system',
  pinEnabled: false,
  pinHash: null,
  pinSalt: null,
  pinIterations: 250000,
  lastExportAt: null,
  schemaVersion: SCHEMA_VERSION,
  onboardingDone: false,
  evictionNoticeSeen: false,
  lastRecurringRunOn: null,
  defaultPaymentMethodId: null,
});
