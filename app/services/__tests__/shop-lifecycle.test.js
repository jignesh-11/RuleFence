import { describe, expect, it } from "vitest";
import {
  enforceWebhookBodyLimit,
  MAX_WEBHOOK_BODY_BYTES,
  precheckWebhookRequest,
} from "../../lib/webhook-http.server.js";
import {
  handleAfterAuth,
  handleAppUninstalled,
  handleCustomerCompliance,
  handleShopRedact,
} from "../shop-lifecycle.server.js";

function makeLifecycleDb() {
  const shops = new Map();
  const sessions = new Map();
  const rules = new Map();
  const receipts = new Map();

  const findShopByDomain = (domain) => {
    for (const s of shops.values()) {
      if (s.shop === domain) return s;
    }
    return null;
  };

  const client = {
    shop: {
      findUnique: async ({ where }) => {
        if (where.id) return shops.get(where.id) ?? null;
        if (where.shop) return findShopByDomain(where.shop);
        return null;
      },
      upsert: async ({ where, create, update }) => {
        const existing = findShopByDomain(where.shop);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const created = {
          id: `shop-${shops.size + 1}`,
          lastUninstalledAt: null,
          previousCurrencyCode: null,
          currencyChangedAt: null,
          ...create,
        };
        shops.set(created.id, created);
        return created;
      },
      update: async ({ where, data }) => {
        const s = shops.get(where.id);
        Object.assign(s, data);
        return s;
      },
      delete: async ({ where }) => {
        shops.delete(where.id);
      },
    },
    session: {
      findFirst: async ({ where }) => {
        for (const sess of sessions.values()) {
          if (where.shop && sess.shop !== where.shop) continue;
          if (where.isOnline !== undefined && sess.isOnline !== where.isOnline) continue;
          if (where.createdAt?.gt && !(sess.createdAt > where.createdAt.gt)) continue;
          return sess;
        }
        return null;
      },
      updateMany: async ({ where, data }) => {
        for (const sess of sessions.values()) {
          if (sess.id === where.id && sess.isOnline === where.isOnline) {
            Object.assign(sess, data);
          }
        }
      },
      deleteMany: async ({ where }) => {
        for (const [id, sess] of sessions.entries()) {
          if (where.shop && sess.shop !== where.shop) continue;
          if (where.createdAt?.lte && !(sess.createdAt <= where.createdAt.lte)) continue;
          sessions.delete(id);
        }
      },
    },
    rule: {
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const r of rules.values()) {
          if (where.shopId && r.shopId !== where.shopId) continue;
          if (where.type && r.type !== where.type) continue;
          if (where.enabled !== undefined && r.enabled !== where.enabled) continue;
          Object.assign(r, data);
          count += 1;
        }
        return { count };
      },
      deleteMany: async ({ where }) => {
        for (const [id, r] of rules.entries()) {
          if (r.shopId === where.shopId) rules.delete(id);
        }
      },
    },
    webhookReceipt: {
      create: async ({ data }) => {
        if (receipts.has(data.webhookId)) {
          const err = new Error("Unique constraint failed");
          err.code = "P2002";
          throw err;
        }
        const rec = {
          id: `rcpt-${receipts.size + 1}`,
          receivedAt: new Date(),
          ...data,
        };
        receipts.set(data.webhookId, rec);
        return rec;
      },
      findUnique: async ({ where }) => receipts.get(where.webhookId) ?? null,
      deleteMany: async ({ where }) => {
        for (const [id, rec] of receipts.entries()) {
          if (where.shop && rec.shop !== where.shop) continue;
          if (where.receivedAt?.lt && rec.receivedAt >= where.receivedAt.lt) {
            continue;
          }
          receipts.delete(id);
        }
      },
    },
  };

  client.$transaction = async (fn) => fn(client);
  return { db: client, shops, sessions, rules, receipts };
}

describe("shop-lifecycle.server & webhook HTTP guards", () => {
  it("enforces POST-only (405), size cap (413), and missing HMAC (401)", () => {
    expect(
      precheckWebhookRequest(
        new Request("https://app.example/webhooks/compliance", { method: "GET" }),
      ).status,
    ).toBe(405);

    expect(
      precheckWebhookRequest(
        new Request("https://app.example/webhooks/compliance", {
          method: "POST",
          headers: { "content-length": "2000000", "x-shopify-hmac-sha256": "abc" },
        }),
      ).status,
    ).toBe(413);

    expect(
      precheckWebhookRequest(
        new Request("https://app.example/webhooks/compliance", {
          method: "POST",
        }),
      ).status,
    ).toBe(401);

    expect(
      precheckWebhookRequest(
        new Request("https://app.example/webhooks/compliance", {
          method: "POST",
          headers: { "x-shopify-hmac-sha256": "sig" },
        }),
      ),
    ).toBeNull();
  });

  it("rejects chunked webhook bodies exceeding 1 MiB without content-length", async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(MAX_WEBHOOK_BODY_BYTES + 1));
        controller.close();
      },
    });
    const req = new Request("https://app.example/webhooks/compliance", {
      method: "POST",
      headers: { "x-shopify-hmac-sha256": "sig" },
      body: stream,
      duplex: "half",
    });

    const res = await enforceWebhookBodyLimit(req);
    expect(res.status).toBe(413);
  });

  it("clears PII fields on offline session during afterAuth and defaults planTier to free", async () => {
    const { db, shops, sessions } = makeLifecycleDb();
    sessions.set("offline_test.myshopify.com", {
      id: "offline_test.myshopify.com",
      shop: "test.myshopify.com",
      isOnline: false,
      email: "owner@example.com",
      firstName: "Alice",
      lastName: "Smith",
      accountOwner: true,
      userId: 123n,
      createdAt: new Date("2026-12-01T10:00:00Z"),
    });

    let syncedShopId = null;
    await handleAfterAuth({
      session: {
        id: "offline_test.myshopify.com",
        shop: "test.myshopify.com",
        isOnline: false,
      },
      admin: {},
      db,
      now: new Date("2026-12-01T10:00:00Z"),
      fetchCurrencyFn: async () => "EUR",
      syncFn: async ({ shopId }) => {
        syncedShopId = shopId;
        return { ok: true, syncStatus: "synced" };
      },
    });

    const sess = sessions.get("offline_test.myshopify.com");
    expect(sess.isOnline).toBe(false);
    expect(sess.email).toBeNull();
    expect(sess.firstName).toBeNull();
    expect(sess.lastName).toBeNull();
    expect(sess.accountOwner).toBe(false);
    expect(sess.userId).toBeNull();

    const shop = [...shops.values()][0];
    expect(shop.planTier).toBe("free");
    expect(shop.currencyCode).toBe("EUR");
    expect(syncedShopId).toBe(shop.id);
  });

  it("auto-disables subtotal rules and records currency change warning when store currency changes", async () => {
    const { db, shops, rules } = makeLifecycleDb();
    shops.set("s1", {
      id: "s1",
      shop: "currency.myshopify.com",
      planTier: "free",
      currencyCode: "USD",
      lastInstalledAt: new Date("2026-12-01T08:00:00Z"),
      lastUninstalledAt: new Date("2026-12-01T09:00:00Z"),
      uninstalledAt: new Date("2026-12-01T09:00:00Z"),
    });
    rules.set("r1", {
      id: "r1",
      shopId: "s1",
      type: "order_min_max_subtotal",
      enabled: true,
      minAmountMinor: 5000,
    });

    const result = await handleAfterAuth({
      session: { id: "off-jpy", shop: "currency.myshopify.com", isOnline: false },
      admin: {},
      db,
      now: new Date("2026-12-01T14:00:00Z"),
      fetchCurrencyFn: async () => "JPY",
      syncFn: async () => ({ ok: true, syncStatus: "synced" }),
    });

    expect(result.currencyChanged).toBe(true);
    expect(result.disabledRuleCount).toBe(1);
    expect(rules.get("r1").enabled).toBe(false);
    expect(rules.get("r1").minAmountMinor).toBe(5000);
    expect(shops.get("s1").currencyCode).toBe("JPY");
    expect(shops.get("s1").previousCurrencyCode).toBe("USD");
    expect(shops.get("s1").currencyChangedAt).not.toBeNull();
    // lastUninstalledAt must remain untouched on reinstall (Option A).
    expect(shops.get("s1").lastUninstalledAt.toISOString()).toBe(
      "2026-12-01T09:00:00.000Z",
    );
  });

  it("deletes offline sessions created <= eventTime on uninstall, retains rules 48h, and deduplicates receipts", async () => {
    const { db, shops, sessions, rules } = makeLifecycleDb();
    shops.set("s1", {
      id: "s1",
      shop: "demo.myshopify.com",
      planTier: "free",
      lastInstalledAt: new Date("2026-12-01T08:00:00Z"),
      lastUninstalledAt: null,
      uninstalledAt: null,
    });
    sessions.set("off1", {
      id: "off1",
      shop: "demo.myshopify.com",
      isOnline: false,
      createdAt: new Date("2026-12-01T08:00:00Z"),
    });
    sessions.set("off-newer", {
      id: "off-newer",
      shop: "demo.myshopify.com",
      isOnline: false,
      createdAt: new Date("2026-12-01T10:00:00Z"),
    });
    rules.set("r1", { id: "r1", shopId: "s1" });

    const first = await handleAppUninstalled({
      shop: "demo.myshopify.com",
      webhookId: "wh-1",
      triggeredAt: "2026-12-01T09:00:00Z",
      db,
    });
    expect(first.ok).toBe(true);
    expect(first.duplicate).toBe(false);
    expect(sessions.has("off1")).toBe(false);
    expect(sessions.has("off-newer")).toBe(true);
    expect(rules.size).toBe(1);
    expect(shops.get("s1").uninstalledAt.toISOString()).toBe(
      "2026-12-01T09:00:00.000Z",
    );
    expect(shops.get("s1").lastUninstalledAt.toISOString()).toBe(
      "2026-12-01T09:00:00.000Z",
    );

    const dup = await handleAppUninstalled({
      shop: "demo.myshopify.com",
      webhookId: "wh-1",
      triggeredAt: "2026-12-01T09:00:00Z",
      db,
    });
    expect(dup.duplicate).toBe(true);
  });

  it("ignores app/uninstalled deterministically when X-Shopify-Triggered-At is missing or unparseable", async () => {
    const { db, shops, sessions } = makeLifecycleDb();
    shops.set("s1", {
      id: "s1",
      shop: "demo.myshopify.com",
      lastInstalledAt: new Date("2026-12-01T08:00:00Z"),
      lastUninstalledAt: null,
      uninstalledAt: null,
    });
    sessions.set("off1", {
      id: "off1",
      shop: "demo.myshopify.com",
      isOnline: false,
      createdAt: new Date("2026-12-01T08:00:00Z"),
    });

    const missing = await handleAppUninstalled({
      shop: "demo.myshopify.com",
      webhookId: "wh-missing-ts",
      triggeredAt: null,
      db,
    });
    expect(missing.ignored).toBe(true);
    expect(missing.reason).toBe("missing_triggered_at");
    expect(sessions.has("off1")).toBe(true);
    expect(shops.get("s1").uninstalledAt).toBeNull();

    const bad = await handleAppUninstalled({
      shop: "demo.myshopify.com",
      webhookId: "wh-bad-ts",
      triggeredAt: "not-a-date",
      db,
    });
    expect(bad.ignored).toBe(true);
    expect(bad.reason).toBe("missing_triggered_at");
    expect(sessions.has("off1")).toBe(true);
  });

  it("ignores delayed out-of-order uninstall arriving after a reinstall", async () => {
    const { db, shops, sessions } = makeLifecycleDb();
    shops.set("s1", {
      id: "s1",
      shop: "demo.myshopify.com",
      lastInstalledAt: new Date("2026-12-01T12:00:00Z"),
      lastUninstalledAt: new Date("2026-12-01T11:00:00Z"),
      uninstalledAt: null,
    });
    sessions.set("new-off", {
      id: "new-off",
      shop: "demo.myshopify.com",
      isOnline: false,
      createdAt: new Date("2026-12-01T12:00:00Z"),
    });

    const res = await handleAppUninstalled({
      shop: "demo.myshopify.com",
      webhookId: "wh-old",
      triggeredAt: "2026-12-01T11:00:00Z",
      db,
    });
    expect(res.ignored).toBe(true);
    expect(sessions.has("new-off")).toBe(true);
    expect(shops.get("s1").uninstalledAt).toBeNull();
  });

  it("preserves a live shop reinstalled at T=2h when delayed shop/redact arrives at T=48h (Option A)", async () => {
    const { db, shops, sessions, rules } = makeLifecycleDb();
    shops.set("s1", {
      id: "s1",
      shop: "reinstalled.myshopify.com",
      planTier: "free",
      currencyCode: "USD",
      lastInstalledAt: new Date("2026-12-01T08:00:00Z"),
      lastUninstalledAt: null,
      uninstalledAt: null,
    });
    sessions.set("old-off", {
      id: "old-off",
      shop: "reinstalled.myshopify.com",
      isOnline: false,
      createdAt: new Date("2026-12-01T08:00:00Z"),
    });
    rules.set("r1", { id: "r1", shopId: "s1", type: "order_min_max_subtotal", enabled: true });

    // T=0: uninstall
    await handleAppUninstalled({
      shop: "reinstalled.myshopify.com",
      webhookId: "wh-uninst",
      triggeredAt: "2026-12-01T09:00:00Z",
      db,
    });
    expect(sessions.size).toBe(0);

    // T=2h: reinstall with new offline session created after lastUninstalledAt
    sessions.set("new-off", {
      id: "new-off",
      shop: "reinstalled.myshopify.com",
      isOnline: false,
      createdAt: new Date("2026-12-01T11:00:00Z"),
    });
    await handleAfterAuth({
      session: { id: "new-off", shop: "reinstalled.myshopify.com", isOnline: false },
      admin: {},
      db,
      now: new Date("2026-12-01T11:00:00Z"),
      fetchCurrencyFn: async () => "USD",
      syncFn: async () => ({ ok: true }),
    });

    // T=48h: delayed shop/redact arrives
    const redactRes = await handleShopRedact({
      shop: "reinstalled.myshopify.com",
      webhookId: "wh-redact-delayed",
      triggeredAt: "2026-12-03T09:00:00Z",
      db,
    });
    expect(redactRes.redacted).toBe(false);
    expect(redactRes.reason).toBe("reinstalled_after_uninstall");
    expect(shops.has("s1")).toBe(true);
    expect(rules.has("r1")).toBe(true);
    expect(sessions.has("new-off")).toBe(true);
  });

  it("redacts shop data when app/uninstalled was dropped (uninstalledAt and lastUninstalledAt are null)", async () => {
    const { db, shops, sessions, rules } = makeLifecycleDb();
    shops.set("s1", {
      id: "s1",
      shop: "dropped-uninst.myshopify.com",
      lastInstalledAt: new Date("2026-11-20T08:00:00Z"),
      lastUninstalledAt: null,
      uninstalledAt: null,
    });
    sessions.set("stale-off", {
      id: "stale-off",
      shop: "dropped-uninst.myshopify.com",
      isOnline: false,
      createdAt: new Date("2026-11-20T08:00:00Z"),
    });
    rules.set("r1", { id: "r1", shopId: "s1" });

    const res = await handleShopRedact({
      shop: "dropped-uninst.myshopify.com",
      webhookId: "wh-redact-dropped",
      triggeredAt: "2026-12-03T09:00:00Z",
      db,
    });
    expect(res.redacted).toBe(true);
    expect(shops.size).toBe(0);
    expect(sessions.size).toBe(0);
    expect(rules.size).toBe(0);
  });

  it("redacts all shop data idempotently and handles missing shops", async () => {
    const { db, shops, sessions, rules, receipts } = makeLifecycleDb();
    shops.set("s1", {
      id: "s1",
      shop: "gone.myshopify.com",
      lastInstalledAt: new Date("2026-12-01T08:00:00Z"),
      lastUninstalledAt: new Date("2026-12-01T09:00:00Z"),
      uninstalledAt: new Date("2026-12-01T09:00:00Z"),
    });
    sessions.set("off", {
      id: "off",
      shop: "gone.myshopify.com",
      isOnline: false,
      createdAt: new Date("2026-12-01T08:00:00Z"),
    });
    rules.set("r1", { id: "r1", shopId: "s1" });

    const res = await handleShopRedact({
      shop: "gone.myshopify.com",
      webhookId: "wh-redact-1",
      triggeredAt: "2026-12-03T09:00:00Z",
      db,
    });
    expect(res.redacted).toBe(true);
    expect(shops.size).toBe(0);
    expect(sessions.size).toBe(0);
    expect(rules.size).toBe(0);
    expect(receipts.size).toBe(0);

    const missingRes = await handleShopRedact({
      shop: "never-opened.myshopify.com",
      webhookId: "wh-redact-2",
      triggeredAt: "2026-12-03T09:00:00Z",
      db,
    });
    expect(missingRes.ok).toBe(true);
    expect(missingRes.redacted).toBe(false);
  });

  it("acknowledges and deduplicates customer compliance requests with zero PII handling", async () => {
    const { db, receipts } = makeLifecycleDb();
    const first = await handleCustomerCompliance({
      shop: "cust.myshopify.com",
      webhookId: "wh-cust-1",
      topic: "CUSTOMERS_DATA_REQUEST",
      db,
    });
    expect(first).toEqual({ ok: true, acknowledged: true, duplicate: false });

    const dup = await handleCustomerCompliance({
      shop: "cust.myshopify.com",
      webhookId: "wh-cust-1",
      topic: "CUSTOMERS_DATA_REQUEST",
      db,
    });
    expect(dup).toEqual({ ok: true, acknowledged: true, duplicate: true });
    expect(receipts.size).toBe(1);
  });
});
