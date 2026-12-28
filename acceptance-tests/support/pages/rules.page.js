/* Page Object for the RuleFence embedded Shopify Admin UI (Polaris web components).
 * Supports both embedded execution inside admin.shopify.com (`iframe[name="app-iframe"]`)
 * and direct execution against an authenticated local app URL.
 */

function resolveEmbeddedAppUrl(baseUrl, shopDomain) {
  const explicit = (process.env.ACCEPTANCE_APP_URL || "").trim();
  if (explicit) return explicit;

  const cleanBase = String(baseUrl || "").replace(/\/$/, "");
  if (cleanBase.includes("admin.shopify.com")) return cleanBase;

  if (shopDomain) {
    const storeSlug = shopDomain.replace(/\.myshopify\.com$/i, "");
    return `https://admin.shopify.com/store/${storeSlug}/apps/rulefence`;
  }
  return `${cleanBase}/app`;
}

class RulesPage {
  constructor(page, baseUrl) {
    this.page = page;
    this.baseUrl = baseUrl;
  }

  async openHome(shopDomain) {
    const targetUrl = resolveEmbeddedAppUrl(this.baseUrl, shopDomain);
    await this.page.goto(targetUrl, { waitUntil: "domcontentloaded" });
    const url = this.page.url();
    if (/accounts\.shopify\.com|\/login|\/auth\/login/i.test(url)) {
      throw new Error(
        `[RulesPage] Not authenticated with Shopify Admin (redirected to ${url}). ` +
          "Run `cd acceptance-tests && npm run auth` with ACCEPTANCE_BASE_URL set to your Shopify Admin app URL first.",
      );
    }
    const root = await this.appRoot();
    await root.locator("s-page").first().waitFor({ state: "visible", timeout: 30000 });
    return root;
  }

  async appRoot() {
    const iframe = this.page.locator('iframe[name="app-iframe"]');
    const isAdminHost = this.page.url().includes("admin.shopify.com");
    if (isAdminHost || (await iframe.count()) > 0) {
      await iframe.first().waitFor({ state: "attached", timeout: 30000 });
      return iframe.first().contentFrame();
    }
    return this.page;
  }

  async assertEmptyStateAndFreeBadge() {
    const root = await this.appRoot();
    await root.locator("s-badge", { hasText: /Free plan/i }).first().waitFor({ state: "visible" });
    await root.locator('s-section[heading="No rules configured yet"]').waitFor({ state: "visible" });
    await root.locator('s-button[href="/app/rules/new"]', { hasText: /Create rule/i }).waitFor({ state: "visible" });
  }

  async startCreateRuleFromEmptyOrHeader() {
    const root = await this.appRoot();
    const emptyBtn = root.locator('s-button[href="/app/rules/new"]', { hasText: /Create rule/i });
    if ((await emptyBtn.count()) > 0 && (await emptyBtn.first().isVisible())) {
      await emptyBtn.first().click();
    } else {
      await root.locator('s-link[href="/app/rules/new"]', { hasText: /Create rule/i }).first().click();
    }
    await root.locator('s-page[heading="Create Order Subtotal Rule"]').waitFor({ state: "visible" });
  }

  async fillFieldByName(root, name, value) {
    const field = root.locator(`s-text-field[name="${name}"]`);
    const innerInput = field.locator("input, textarea").first();
    await innerInput.waitFor({ state: "visible" });
    await innerInput.fill(String(value));
  }

  async createOrderSubtotalRule({ name, minAmount }) {
    const root = await this.appRoot();
    await this.fillFieldByName(root, "name", name);
    await this.fillFieldByName(root, "minAmount", minAmount);
    await root.locator('s-button[type="submit"]', { hasText: /Create rule/i }).first().click();
    await root.locator("s-page").filter({ hasText: new RegExp(`Edit rule: ${escapeRegExp(name)}`, "i") })
      .or(root.locator(`s-page[heading="Edit rule: ${name}"]`))
      .first()
      .waitFor({ state: "visible" });
  }

  async backToRulesList() {
    const root = await this.appRoot();
    await root.locator('s-link[href="/app"]', { hasText: /^Rules$/i }).first().click();
    await root.locator('s-page[heading="RuleFence: Order & Cart Limits"]').waitFor({ state: "visible" });
  }

  ruleCard(root, name) {
    return root.locator("s-box").filter({ has: root.locator("s-heading", { hasText: name }) }).first();
  }

  async assertRuleVisibleWithBadge(name, badgeText, expectedAmountSubstring) {
    const root = await this.appRoot();
    const card = this.ruleCard(root, name);
    await card.waitFor({ state: "visible" });
    await card.locator("s-badge", { hasText: new RegExp(escapeRegExp(badgeText), "i") }).first().waitFor({ state: "visible" });
    if (expectedAmountSubstring) {
      await card.getByText(expectedAmountSubstring, { exact: false }).first().waitFor({ state: "visible" });
    }
  }

  async assertSyncBadge(label) {
    const root = await this.appRoot();
    await root.locator("s-badge", { hasText: new RegExp(`^${escapeRegExp(label)}$`, "i") }).first().waitFor({ state: "visible" });
  }

  async toggleRuleFromList(name, actionLabel) {
    const root = await this.appRoot();
    const card = this.ruleCard(root, name);
    await card.locator('s-button[type="submit"]', { hasText: new RegExp(`^${escapeRegExp(actionLabel)}$`, "i") }).first().click();
    const expectedBadge = actionLabel.toLowerCase() === "disable" ? "Draft" : "Active";
    await card.locator("s-badge", { hasText: new RegExp(`^${expectedBadge}$`, "i") }).first().waitFor({ state: "visible" });
  }

  async editRuleMinAmount(name, minAmount) {
    const root = await this.appRoot();
    const card = this.ruleCard(root, name);
    await card.locator("s-link", { hasText: /^Edit$/i }).first().click();
    await root.locator(`s-page[heading="Edit rule: ${name}"]`).waitFor({ state: "visible" });
    await this.fillFieldByName(root, "minAmount", minAmount);
    await root.locator('s-button[type="submit"]', { hasText: /Save changes/i }).first().click();
    await root.locator("s-banner", { hasText: /Rule saved and synced|Saved/i }).first().waitFor({ state: "visible" });
    await this.backToRulesList();
  }

  async deleteRuleWithConfirmation(name) {
    const root = await this.appRoot();
    const card = this.ruleCard(root, name);
    await card.locator("s-button", { hasText: /^Delete$/i }).first().click();
    const confirmBanner = root.locator('s-banner[heading="Confirm rule deletion"]');
    await confirmBanner.waitFor({ state: "visible" });
    await confirmBanner.locator('s-button[type="submit"]', { hasText: /Confirm delete/i }).first().click();
    await root.locator('s-section[heading="No rules configured yet"]').waitFor({ state: "visible" });
  }

  async assertOutOfSyncBannerAndRetry() {
    const root = await this.appRoot();
    const banner = root.locator('s-banner[heading="Shopify sync required"]');
    await banner.waitFor({ state: "visible" });
    const retryBtn = banner.locator('s-button[type="submit"]', { hasText: /Retry Sync/i }).first();
    await retryBtn.waitFor({ state: "visible" });
    await retryBtn.click();
    await banner.waitFor({ state: "hidden", timeout: 30000 });
    await this.assertSyncBadge("Synced");
  }
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

module.exports = { RulesPage, resolveEmbeddedAppUrl };
