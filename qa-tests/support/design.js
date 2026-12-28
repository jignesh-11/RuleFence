/* Deterministic, FREE design-conformance checks (no AI, no tokens billed). Two kinds:
 *   - assertStyles: computed CSS must equal the design tokens (padding/color/font/radius…) — exact by value.
 *   - geometry (assertVerticallyCentered / assertGap / assertAlignedLeft): compares element bounding boxes, so it
 *     catches alignment/spacing gaps tolerant to font antialiasing (unlike raw pixel diffing).
 * Failures read like a design-gap report. Pair with a Figma/token spec (see <capability>/design/*.tokens.json). */
const { expect } = require('@playwright/test');

async function box(locator, label = 'element') {
  const b = await locator.boundingBox();
  if (!b) throw new Error(`${label}: no bounding box (not visible)`);
  return b;
}

// Computed CSS must match the token spec, prop by prop (e.g. { 'padding-left': '12px', color: 'rgb(51, 51, 51)' }).
async function assertStyles(locator, spec, label = 'element') {
  for (const [prop, value] of Object.entries(spec)) {
    await expect(locator, `DESIGN GAP — ${label}: ${prop} should be "${value}" (design token)`).toHaveCSS(prop, value);
  }
}

// `inner` is vertically centered within `outer` (alignment), within `tol` px.
async function assertVerticallyCentered(inner, outer, tol = 2, label = 'element') {
  const i = await box(inner, label); const o = await box(outer, `${label} container`);
  const delta = (i.y + i.height / 2) - (o.y + o.height / 2);
  expect(Math.abs(delta), `DESIGN GAP — ${label}: vertical center should align within ${tol}px (off by ${delta.toFixed(1)}px)`).toBeLessThanOrEqual(tol);
}

// Left edges of two elements should align within `tol` px.
async function assertAlignedLeft(a, b, tol = 2, label = 'elements') {
  const ba = await box(a, `${label} a`); const bb = await box(b, `${label} b`);
  const delta = ba.x - bb.x;
  expect(Math.abs(delta), `DESIGN GAP — ${label}: left edges should align within ${tol}px (off by ${delta.toFixed(1)}px)`).toBeLessThanOrEqual(tol);
}

// Gap between two elements along axis 'x' (a left of b) or 'y' (a above b) should equal `expected` within `tol`.
async function assertGap(a, b, axis, expected, tol = 2, label = 'gap') {
  const ba = await box(a, `${label} a`); const bb = await box(b, `${label} b`);
  const gap = axis === 'x' ? bb.x - (ba.x + ba.width) : bb.y - (ba.y + ba.height);
  expect(Math.abs(gap - expected), `DESIGN GAP — ${label}: ${axis}-gap should be ${expected}px within ${tol}px (got ${gap.toFixed(1)}px)`).toBeLessThanOrEqual(tol);
}

module.exports = { box, assertStyles, assertVerticallyCentered, assertAlignedLeft, assertGap };
