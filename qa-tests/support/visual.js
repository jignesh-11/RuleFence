/* Screenshot capture for the AI-vision semantic-diff layer (the capture is FREE/deterministic; the DIFF is done by
 * a vision model — interactively in Claude Code, or via a metered API in CI). Captures a single component to
 * reports/visual/ so a vision model can compare it against a reference (Figma export or an approved baseline).
 * Mask dynamic regions (names/dates) so the diff focuses on design, not content. See VISUAL-AI.md. */
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'reports', 'visual');

async function captureComponent(page, selector, fileName, opts = {}) {
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, fileName);
  const loc = page.locator(selector).first();
  await loc.screenshot({ path: file, mask: (opts.mask || []).map((s) => page.locator(s)) });
  return file;
}

module.exports = { captureComponent, OUT };
