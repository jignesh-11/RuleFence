import { describe, expect, it } from "vitest";
import {
  assertCanRetrySync,
  assertCanSaveRule,
  MAX_TOTAL_RULES_PER_SHOP,
} from "../entitlements.server.js";
import {
  createRule,
  deleteRule,
  getRuleById,
  retryShopSync,
  ServiceError,
  toggleRule,
  updateRule,
} from "../rules.server.js";

function createInMemoryDb(initialShops = [], initialRules = []) {
  const shops = new Map(initialShops.map((s) => [s.id, { ...s }]));
  const rules = new Map(initialRules.map((r) => [r.id, { ...r }]));
  let ruleSeq = initialRules.length + 1;
  let txChain = Promise.resolve();

  const findShop = (where) => {
    if (where.id) return shops.get(where.id) ?? null;
    if (where.shop) {
      for (const s of shops.values()) {
        if (s.shop === where.shop) return s;
      }
    }
    return null;
  };

  const applySelect = (obj, select) => {
    if (!obj || !select) return obj ? { ...obj } : null;
    const out = {};
    for (const key of Object.keys(select)) {
      if (select[key]) out[key] = obj[key];
    }
    return out;
  };

  const makeClient = () => ({
    shop: {
      findUnique: async ({ where, select }) =>
        applySelect(findShop(where), select),
      update: async ({ where, data, select }) => {
        const s = findShop(where);
        if (!s) throw new Error("Shop not found");
        Object.assign(s, data);
        return applySelect(s, select);
      },
    },
    rule: {
      count: async ({ where }) => {
        let count = 0;
        for (const r of rules.values()) {
          if (where.shopId && r.shopId !== where.shopId) continue;
          count += 1;
        }
        return count;
      },
      findUnique: async ({ where, select }) => {
        if (where.id_shopId) {
          const r = rules.get(where.id_shopId.id);
          if (!r || r.shopId !== where.id_shopId.shopId) return null;
          return applySelect(r, select);
        }
        return applySelect(rules.get(where.id) ?? null, select);
      },
      findMany: async ({ where, select }) => {
        const out = [];
        for (const r of rules.values()) {
          if (where?.shopId && r.shopId !== where.shopId) continue;
          if (where?.enabled !== undefined && r.enabled !== where.enabled) continue;
          if (where?.id?.not && r.id === where.id.not) continue;
          out.push(applySelect(r, select));
        }
        return out;
      },
      create: async ({ data, select }) => {
        const id = `rule-${ruleSeq}`;
        ruleSeq += 1;
        const created = {
          id,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        rules.set(id, created);
        return applySelect(created, select);
      },
      update: async ({ where, data, select }) => {
        const id = where.id_shopId ? where.id_shopId.id : where.id;
        const shopId = where.id_shopId ? where.id_shopId.shopId : undefined;
        const r = rules.get(id);
        if (!r || (shopId && r.shopId !== shopId)) {
          throw new Error("Rule not found");
        }
        Object.assign(r, data, { updatedAt: new Date() });
        return applySelect(r, select);
      },
      delete: async ({ where }) => {
        const id = where.id_shopId ? where.id_shopId.id : where.id;
        const shopId = where.id_shopId ? where.id_shopId.shopId : undefined;
        const r = rules.get(id);
        if (!r || (shopId && r.shopId !== shopId)) {
          throw new Error("Rule not found");
        }
        rules.delete(id);
        return r;
      },
    },
  });

  const db = makeClient();
  db.$transaction = async (fn) => {
    const run = txChain.then(() => fn(makeClient()));
    txChain = run.catch(() => undefined);
    return run;
  };
  db._rules = rules;
  db._shops = shops;
  return db;
}

function createOkAdmin() {
  return {
    graphql: async (query) => {
      if (query.includes("RuleFenceValidations")) {
        return {
          json: async () => ({
            data: {
              validations: {
                nodes: [
                  {
                    id: "gid://shopify/Validation/1",
                    enabled: true,
                    shopifyFunction: { handle: "rulefence-validator" },
                    metafield: { compareDigest: "d1" },
                  },
                ],
              },
            },
          }),
        };
      }
      if (query.includes("RuleFenceMetafieldsSet")) {
        return {
          json: async () => ({
            data: {
              metafieldsSet: {
                metafields: [{ compareDigest: "d2" }],
                userErrors: [],
              },
            },
          }),
        };
      }
      return { json: async () => ({ data: {} }) };
    },
  };
}

describe("entitlements.server", () => {
  it("enforces Free active cap while allowing disabled drafts", () => {
    expect(
      assertCanSaveRule({
        planTier: "free",
        ruleType: "order_min_max_subtotal",
        targetEnabled: true,
        activeOrderSubtotalCountExcludingSelf: 1,
        totalRuleCount: 1,
        isCreate: true,
      }).ok,
    ).toBe(false);

    expect(
      assertCanSaveRule({
        planTier: "free",
        ruleType: "order_min_max_subtotal",
        targetEnabled: false,
        activeOrderSubtotalCountExcludingSelf: 1,
        totalRuleCount: 1,
        isCreate: true,
      }).ok,
    ).toBe(true);
  });

  it("blocks deferred rule types on Free plan and allows on Starter/Pro", () => {
    expect(
      assertCanSaveRule({
        planTier: "free",
        ruleType: "quantity_min_max",
        targetEnabled: true,
        activeOrderSubtotalCountExcludingSelf: 0,
        totalRuleCount: 0,
        isCreate: true,
      }).ok,
    ).toBe(false);

    expect(
      assertCanSaveRule({
        planTier: "free",
        ruleType: "case_pack_multiple",
        targetEnabled: true,
        activeOrderSubtotalCountExcludingSelf: 0,
        totalRuleCount: 0,
        isCreate: true,
      }).ok,
    ).toBe(false);

    expect(
      assertCanSaveRule({
        planTier: "starter",
        ruleType: "quantity_min_max",
        targetEnabled: true,
        activeOrderSubtotalCountExcludingSelf: 0,
        totalRuleCount: 0,
        isCreate: true,
      }).ok,
    ).toBe(true);
  });

  it("enforces 50 total rules per shop cap including drafts", () => {
    const blocked = assertCanSaveRule({
      planTier: "pro",
      ruleType: "order_min_max_subtotal",
      targetEnabled: false,
      activeOrderSubtotalCountExcludingSelf: 0,
      totalRuleCount: MAX_TOTAL_RULES_PER_SHOP,
      isCreate: true,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe("TOTAL_RULE_CAP_REACHED");
  });

  it("refuses Retry Sync when a Free shop holds more than 1 active rule", () => {
    const blocked = assertCanRetrySync({
      planTier: "free",
      activeOrderSubtotalCount: 2,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe("PLAN_OVER_ENTITLEMENT");
  });

  it("serializes concurrent creates so Free cannot exceed 1 active rule", async () => {
    const db = createInMemoryDb([
      {
        id: "shop-a",
        shop: "shop-a.myshopify.com",
        planTier: "free",
        currencyCode: "USD",
        syncStatus: "synced",
        nextRuleKey: 1,
      },
    ]);
    const admin = createOkAdmin();

    const results = await Promise.allSettled([
      createRule({
        db,
        shopDomain: "shop-a.myshopify.com",
        rawInput: { name: "First", minAmount: "50.00", enabled: true },
        admin,
      }),
      createRule({
        db,
        shopDomain: "shop-a.myshopify.com",
        rawInput: { name: "Second", minAmount: "60.00", enabled: true },
        admin,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ServiceError);
    expect(rejected[0].reason.code).toBe("PLAN_ACTIVE_RULE_LIMIT_REACHED");
  });

  it("rejects cross-shop read/update/toggle/delete with 404", async () => {
    const db = createInMemoryDb(
      [
        {
          id: "shop-a",
          shop: "shop-a.myshopify.com",
          planTier: "free",
          currencyCode: "USD",
          nextRuleKey: 2,
        },
        {
          id: "shop-b",
          shop: "shop-b.myshopify.com",
          planTier: "free",
          currencyCode: "USD",
          nextRuleKey: 1,
        },
      ],
      [
        {
          id: "rule-a",
          shopId: "shop-a",
          compactKey: 1,
          name: "A rule",
          type: "order_min_max_subtotal",
          enabled: true,
          priority: 0,
          minAmountMinor: 5000,
          maxAmountMinor: null,
          customMessage: null,
        },
      ],
    );
    const admin = createOkAdmin();

    expect(
      await getRuleById({
        db,
        shopDomain: "shop-b.myshopify.com",
        ruleId: "rule-a",
      }),
    ).toBeNull();

    await expect(
      updateRule({
        db,
        shopDomain: "shop-b.myshopify.com",
        ruleId: "rule-a",
        rawInput: { name: "Hijack", minAmount: "10.00" },
        admin,
      }),
    ).rejects.toMatchObject({ status: 404 });

    await expect(
      toggleRule({
        db,
        shopDomain: "shop-b.myshopify.com",
        ruleId: "rule-a",
        enabled: false,
        admin,
      }),
    ).rejects.toMatchObject({ status: 404 });

    await expect(
      deleteRule({
        db,
        shopDomain: "shop-b.myshopify.com",
        ruleId: "rule-a",
        admin,
      }),
    ).rejects.toMatchObject({ status: 404 });

    expect(db._rules.has("rule-a")).toBe(true);
  });

  it("refuses Retry Sync via rules.server when Free holds 2 active rules", async () => {
    const db = createInMemoryDb(
      [
        {
          id: "shop-a",
          shop: "shop-a.myshopify.com",
          planTier: "free",
          currencyCode: "USD",
          syncStatus: "out_of_sync",
          nextRuleKey: 3,
        },
      ],
      [
        {
          id: "r1",
          shopId: "shop-a",
          compactKey: 1,
          name: "One",
          type: "order_min_max_subtotal",
          enabled: true,
          priority: 0,
          minAmountMinor: 1000,
          maxAmountMinor: null,
          customMessage: null,
        },
        {
          id: "r2",
          shopId: "shop-a",
          compactKey: 2,
          name: "Two",
          type: "order_min_max_subtotal",
          enabled: true,
          priority: 1,
          minAmountMinor: 2000,
          maxAmountMinor: null,
          customMessage: null,
        },
      ],
    );

    await expect(
      retryShopSync({
        db,
        shopDomain: "shop-a.myshopify.com",
        admin: createOkAdmin(),
      }),
    ).rejects.toMatchObject({ code: "PLAN_OVER_ENTITLEMENT", status: 403 });
  });

  it("rejects rule save before DB write when UTF-8 payload hits 9,500 bytes", async () => {
    const bigRules = [];
    for (let i = 1; i <= 38; i += 1) {
      bigRules.push({
        id: `big-${i}`,
        shopId: "shop-pro",
        compactKey: i,
        name: `Rule ${i}`,
        type: "order_min_max_subtotal",
        enabled: true,
        priority: i,
        minAmountMinor: 1000,
        maxAmountMinor: 50000,
        customMessage: "x".repeat(220),
      });
    }
    const db = createInMemoryDb(
      [
        {
          id: "shop-pro",
          shop: "shop-pro.myshopify.com",
          planTier: "pro",
          currencyCode: "USD",
          syncStatus: "synced",
          nextRuleKey: 39,
        },
      ],
      bigRules,
    );

    await expect(
      createRule({
        db,
        shopDomain: "shop-pro.myshopify.com",
        rawInput: {
          name: "Overflow rule",
          minAmount: "10.00",
          customMessage: "é".repeat(120),
          enabled: true,
        },
        admin: createOkAdmin(),
      }),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE", status: 400 });

    expect(db._rules.size).toBe(38);
    expect(db._shops.get("shop-pro").syncStatus).toBe("synced");
  });
});
