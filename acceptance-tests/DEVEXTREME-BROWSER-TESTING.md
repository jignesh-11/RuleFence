# DevExtreme / UI browser-testing standard (new features)

A backend can be 100% correct while the **DevExtreme widget is broken** — data loaded on the wrong event, the
grid not reloaded after a filter, a `confirm()` dialog missing, column state not applied. An HTTP+cheerio test
calls the endpoint directly and **passes on the server response while the UI is broken** — a false green. So for
every NEW feature, UI behavior MUST be verified at the **widget level, in a real browser**.

## The rule (enforced by `check-scenario-mechanism.cjs` in the scenario-test gate)
- Any scenario whose steps describe **client-side behavior** — click / double-click / toggle / drag / resize /
  paste / checkbox / dropdown / dialog / confirm / grid reload-render / column chooser / pager / "is visible" /
  scheduler / appointment — MUST be tagged **`@browser`**.
- A non-`@browser` scenario that matches those signals **fails the gate**. Fix it by making it `@browser` (below),
  or tag it **`@server-only`** to state on the record that it is deliberately a back-end check (e.g. the raw
  `POST /…/Delete` action, not the calendar affordance).

## How to assert a DevExtreme widget CORRECTLY
Do the REAL user action, wait for the widget's OWN readiness (not `networkidle` — DevExtreme polls forever), then
assert on the **widget instance state**, not the endpoint or a DOM shell:

```js
// 1. real user action
await page.locator('#btnSLA').click();
// 2. wait for the widget itself — its data controller finished loading
await page.waitForFunction(() => {
  const g = window.jQuery('#grid').dxDataGrid('instance');
  return g && !g.getController('data').isLoading();
}, null, { timeout: 8000 });
// 3. assert the RENDERED widget state
const rows = await page.evaluate(() => window.jQuery('#grid').dxDataGrid('instance').getVisibleRows().length);
const total = await page.evaluate(() => window.jQuery('#grid').dxDataGrid('instance').getDataSource().totalCount());
expect(rows).toBeGreaterThan(0);        // the grid actually re-rendered rows after the click
// and, for a filter, that the rows are genuinely the filtered set:
const allMatch = await page.evaluate(() => window.jQuery('#grid').dxDataGrid('instance')
  .getVisibleRows().every((r) => r.data.IsSla === true));
expect(allMatch).toBe(true);
```

This catches "data loaded at the wrong event": if the reload never fires, `getVisibleRows()` stays stale/empty and
the assertion fails — exactly as a user would experience it.

## Widget instance handles (reference)
| Widget | instance | key introspection |
|---|---|---|
| Data grid | `$('#g').dxDataGrid('instance')` | `getVisibleRows()`, `getDataSource().totalCount()`, `getController('data').isLoading()`, `pageIndex()`, `columnOption(i,'visible')` |
| Scheduler | `$('#s').dxScheduler('instance')` | `getDataSource().items()`, `option('currentDate')`, `.dx-scheduler-appointment` count |
| Accordion | `$('#a').dxAccordion('instance')` | `option('selectedIndex')`, `.dx-accordion-item-opened` count |
| Any | `$('#w').dxWIDGET('instance').option(...)` | the option/state the scenario asserts |

## Do / Don't
- ✅ Drive the real control → wait for the widget's load/ready → assert `getVisibleRows()`/`totalCount()`/actual cell values.
- ✅ For genuine visual/render correctness (looks-right, cramped, empty-but-styled) add a `@visual` QA-lane case.
- ❌ Assert only "the endpoint fired" or "an element exists in the HTML" for a UI scenario — that passes while the widget is broken.
- ❌ Use `waitForTimeout(...)` fixed sleeps or `networkidle` (DevExtreme never idles).

## Escape hatch, used honestly
`@server-only` is for scenarios that truly have no browser dimension (a raw server action, an email, a calculation).
It is a documented decision, checked in review — not a way to dodge writing browser glue for real UI behavior.
