/* Step definitions for the 3 @browser scenarios in rules-management-sync/spec.md. */
const { Given, When, Then, AfterAll } = require("@cucumber/cucumber");
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { RulesPage } = require("../support/pages/rules.page");
const shopDb = require("../support/shop-db");

const TEST_RULE_NAME = "Acceptance Min Order";
const AUTH_STATE_PATH = path.join(__dirname, "..", ".auth", "state.json");

function hasSavedAuthSession() {
  return fs.existsSync(AUTH_STATE_PATH);
}

AfterAll(async function () {
  await shopDb.disconnect().catch(() => {});
});

Given("a newly installed `Free` Shop has no Rules configured", async function () {
  const shop = await shopDb.resolveShop();
  assert.strictEqual(shop.planTier, "free", `expected shop planTier to be "free", got "${shop.planTier}"`);
  const count = await shopDb.getRuleCountForShop(shop.id);
  assert.strictEqual(
    count,
    0,
    `expected 0 rules on ${shop.shop} for the empty-state scenario, found ${count}`,
  );
  this.shop = shop;
});

When("the Merchant opens the Embedded App home screen", async function () {
  this.rulesPage = new RulesPage(this.page, this.baseUrl);
  await this.rulesPage.openHome(this.shop?.shop);
});

Then(
  "Polaris displays an empty state with a primary Create Rule action and a `Free` Plan Tier badge",
  async function () {
    await this.rulesPage.assertEmptyStateAndFreeBadge();
  },
);

Given("a Merchant is on the Embedded App home screen", async function () {
  if (!this.shop) this.shop = await shopDb.resolveShop();
  this.rulesPage = new RulesPage(this.page, this.baseUrl);
  await this.rulesPage.openHome(this.shop.shop);
});

When(
  "the Merchant creates an active Order Subtotal Rule \\(`min: 50.00`\\), toggles it off, edits it to `75.00`, and later deletes it after confirming the dialog",
  async function () {
    await this.rulesPage.startCreateRuleFromEmptyOrHeader();
    await this.rulesPage.createOrderSubtotalRule({ name: TEST_RULE_NAME, minAmount: "50.00" });
    await this.rulesPage.backToRulesList();
    await this.rulesPage.assertRuleVisibleWithBadge(TEST_RULE_NAME, "Active", "50.00");

    await this.rulesPage.toggleRuleFromList(TEST_RULE_NAME, "Disable");
    await this.rulesPage.assertRuleVisibleWithBadge(TEST_RULE_NAME, "Draft", "50.00");

    await this.rulesPage.editRuleMinAmount(TEST_RULE_NAME, "75.00");
    await this.rulesPage.assertRuleVisibleWithBadge(TEST_RULE_NAME, "Draft", "75.00");

    await this.rulesPage.deleteRuleWithConfirmation(TEST_RULE_NAME);
  },
);

Then("the rendered rule list reflects each updated state", async function () {
  const root = await this.rulesPage.appRoot();
  await root.locator('s-section[heading="No rules configured yet"]').waitFor({ state: "visible" });
});

Then("shows `synced` when Shopify accepts the Rule Metafield", async function () {
  await this.rulesPage.assertSyncBadge("Synced");
});

Given("a Shop's Sync Status is `out_of_sync` after a transient Shopify API failure", async function () {
  if (!hasSavedAuthSession() && !process.env.ACCEPTANCE_SKIP_AUTH_GUARD) {
    throw new Error(
      "[acceptance] Missing acceptance-tests/.auth/state.json — refusing to set Shop syncStatus to out_of_sync before authenticating. " +
        "Run `cd acceptance-tests && ACCEPTANCE_BASE_URL=https://admin.shopify.com/store/<store>/apps/rulefence npm run auth` first.",
    );
  }
  const shop = await shopDb.resolveShop();
  await shopDb.setShopSyncStatus(shop.id, "out_of_sync", "Simulated transient Shopify API failure for acceptance test.");
  this.shop = shop;
});

When("the Merchant views the Embedded App home screen", async function () {
  this.rulesPage = new RulesPage(this.page, this.baseUrl);
  await this.rulesPage.openHome(this.shop?.shop);
});

Then(
  "a warning banner displays with a working Retry Sync button that re-runs Rule Sync Service and clears the banner on success",
  async function () {
    await this.rulesPage.assertOutOfSyncBannerAndRetry();
  },
);
