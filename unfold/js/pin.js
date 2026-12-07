/**
 * pin.js — the optional app lock.
 *
 * The PIN is never stored. What is stored is PBKDF2-SHA256 over the PIN with
 * a random 16-byte salt, via WebCrypto. Verification re-derives and compares
 * in constant time.
 *
 * This is a privacy screen over data that is already on the device, not
 * encryption of that data: anyone with the unlocked device and devtools can
 * read IndexedDB regardless. It is off by default, and a forgotten PIN can
 * always be cleared (which is why clearing it is offered rather than hidden).
 */

const ITERATIONS = 250000;
const KEY_LENGTH = 32;

function toBase64(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function pinSupported() {
  return typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.getRandomValues === 'function';
}

async function derive(pin, salt, iterations = ITERATIONS) {
  const base = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(String(pin)), 'PBKDF2', false, ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base, KEY_LENGTH * 8,
  );
  return new Uint8Array(bits);
}

/**
 * Hash a new PIN.
 * @returns {Promise<{pinHash:string, pinSalt:string, pinIterations:number}>}
 */
export async function hashPin(pin) {
  if (!pinSupported()) throw new Error('This browser cannot store a PIN securely.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(pin, salt, ITERATIONS);
  return { pinHash: toBase64(hash), pinSalt: toBase64(salt), pinIterations: ITERATIONS };
}

/** Verify a PIN against the stored hash. Constant-time comparison. */
export async function verifyPin(pin, settings) {
  if (!settings || !settings.pinHash || !settings.pinSalt) return false;
  const salt = fromBase64(settings.pinSalt);
  const expected = fromBase64(settings.pinHash);
  const actual = await derive(pin, salt, settings.pinIterations || ITERATIONS);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

export function isValidPin(pin) {
  return /^\d{4,6}$/.test(String(pin || ''));
}
