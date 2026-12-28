/* Scaffold smoke test — tech-agnostic. Proves the QA harness is wired: the configured test site is reachable
 * and the authenticated session works. Real generated suites live under qa-tests/<capability>/. */
const { test, expect } = require('../support/fixtures');

test('QA-SMOKE-001 the configured test site is reachable @p1 @smoke @ui', async ({ page, baseUrl }) => {
  const res = await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  expect(res, 'navigation response').toBeTruthy();
  expect(res.status(), `GET ${baseUrl} should be < 400`).toBeLessThan(400);
});
