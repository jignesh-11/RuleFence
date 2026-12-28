/* Capture a component twice for the AI-vision semantic-diff demo:
 *   welcome-panel.reference.png  — the clean, approved render (stand-in for a Figma export)
 *   welcome-panel.render.png     — the SAME component with a visual regression injected at runtime (no source
 *                                  change): recolored + vertically shifted title, letter-spacing, squeezed padding.
 * A vision model then compares the two and emits a structured design-gap list (see VISUAL-AI.md).
 *   node qa-tests/visual-capture.cjs
 */
const { chromium } = require('@playwright/test');
const { loadQaConfig } = require('./support/qa-config');
const { captureComponent } = require('./support/visual');

(async () => {
  const qa = loadQaConfig();
  const b = await chromium.launch();
  const ctx = await b.newContext({ storageState: qa.auth.sessions.superadmin, baseURL: qa.base_url });
  const page = await ctx.newPage();
  await page.goto('/Dashboard/Index', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#dashboardWelcomeAccordion .dx-accordion-item-title', { timeout: 8000 });
  await page.waitForTimeout(600);

  const sel = '#dashboardWelcomeAccordion';
  console.log('reference:', await captureComponent(page, sel, 'welcome-panel.reference.png'));

  // Inject a visual regression WITHOUT touching source — this stands in for a bad implementation vs the design.
  await page.addStyleTag({ content: `
    .dashboard-welcome-title { color: #c0392b !important; position: relative; top: 9px !important; letter-spacing: 2.5px !important; }
    #dashboardWelcomeAccordion .dx-accordion-item-title { padding-left: 2px !important; }
  `});
  await page.waitForTimeout(300);
  console.log('render:   ', await captureComponent(page, sel, 'welcome-panel.render.png'));

  await b.close();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
