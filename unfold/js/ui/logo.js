/**
 * ui/logo.js — the Unfold mark, as inline SVG.
 *
 * The mark is a "U" whose top edge is a fold being opened — the name, drawn —
 * with three ascending bars resting in the bowl for the budget being shared
 * out. Two strokes and three rounded rects: no gradients, no detail that
 * disappears, so it holds up at 16px in a browser tab and at 512px on a home
 * screen.
 *
 * Colours are literal rather than CSS variables, because the same markup is
 * rasterised into the PWA icons (see tools/make-icons.mjs), where no
 * stylesheet is loaded.
 */

export const BRAND = {
  green: '#1F6F54',
  greenDeep: '#174F3C',
  cream: '#F7F4EF',
  creamDim: '#9EC6B4',
};

/**
 * The full mark on its rounded tile — used for the app icon and onboarding.
 * @param {number} size rendered px
 * @param {object} [opts]
 * @param {boolean} [opts.maskable] pad the mark into the safe zone (iOS/Android
 *   maskable icons may crop to a circle of 80% of the canvas)
 * @param {boolean} [opts.tile] draw the green tile behind the mark
 */
export function logoSvg(size = 64, { maskable = false, tile = true } = {}) {
  // Mark geometry is authored on a 128×128 grid.
  const scale = maskable ? 0.74 : 1;
  const offset = (128 - 128 * scale) / 2;

  return `<svg viewBox="0 0 128 128" width="${size}" height="${size}" role="img"
  aria-label="Unfold" xmlns="http://www.w3.org/2000/svg">
  <title>Unfold</title>
  ${tile
    ? `<rect width="128" height="128" rx="${maskable ? 0 : 30}" fill="${BRAND.green}"/>`
    : ''}
  <g transform="translate(${offset} ${offset}) scale(${scale})">
    <!-- the U -->
    <path d="M36 32v38a28 28 0 0 0 56 0V32"
      fill="none" stroke="${BRAND.cream}" stroke-width="13" stroke-linecap="round"/>
    <!-- its top edge, folded open -->
    <path d="M36 30 64 46l28-16"
      fill="none" stroke="${BRAND.creamDim}" stroke-width="9.5"
      stroke-linecap="round" stroke-linejoin="round"/>
    <!-- the budget, shared out -->
    <rect x="50" y="68" width="8" height="9" rx="4" fill="${BRAND.cream}"/>
    <rect x="60" y="62" width="8" height="15" rx="4" fill="${BRAND.cream}"/>
    <rect x="70" y="56" width="8" height="21" rx="4" fill="${BRAND.cream}"/>
  </g>
</svg>`;
}

/**
 * The flat mark with no tile, for use on a coloured header where the tile
 * would be redundant. Inherits currentColor for the body.
 */
export function logoMarkSvg(size = 28) {
  return `<svg viewBox="0 0 128 128" width="${size}" height="${size}"
  aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">
  <path d="M36 32v38a28 28 0 0 0 56 0V32" fill="none" stroke="currentColor"
    stroke-width="13" stroke-linecap="round"/>
  <path d="M36 30 64 46l28-16" fill="none" stroke="currentColor" stroke-width="9.5"
    stroke-linecap="round" stroke-linejoin="round" opacity=".5"/>
  <rect x="50" y="68" width="8" height="9" rx="4" fill="currentColor"/>
  <rect x="60" y="62" width="8" height="15" rx="4" fill="currentColor"/>
  <rect x="70" y="56" width="8" height="21" rx="4" fill="currentColor"/>
</svg>`;
}
