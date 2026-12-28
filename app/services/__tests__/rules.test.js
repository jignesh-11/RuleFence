import { describe, expect, it } from "vitest";
import {
  createRule,
  dismissCurrencyWarning,
  getShopOverview,
  updateRule,
} from "../rules.server.js";

function makeRulesDb(initialRules = [], shopOverrides = {}) {
  const shop = {
    id: "shop-1",
    shop: "store.myshopify.com",
    planTier: "free",
    currencyCode: "USD",
    previousCurrencyCode: null,
    currencyChangedAt: null,
    syncStatus: "synced",
    syncError: null,
    validationId: null,
    metafieldDigest: null,
    nextRuleKey: initialRules.length + 1,
    updatedAt: new Date(),
    ...shopOverrides,
  };
  const rules = initialRules.map((r) => ({ ...r }));
  let busyFailuresRemaining = 0;

  const client = {
    setBusyFailures(count) {
      busyFailuresRemaining = count;
    },
    shop: {
      findUnique: async () => ({ ...shop }),
      update: async ({ data }) => {
        Object.assign(shop, data);
        return { ...shop };
      },
    },
    rule: {
      count: async () => rules.length,
      findUnique: async ({ where }) => {
        const key = where.id_shopId;
        return rules.find((r) => r.id === key.id && r.shopId === key.shopId) ?? null;
      },
      findMany: async ({ where, skip = 0, take, orderBy } = {}) => {
        let filtered = rules.filter((r) => {
          if (where?.shopId && r.shopId !== where.shopId) return false;
          if (where?.enabled !== undefined && r.enabled !== where.enabled) return false;
          if (where?.id?.not && r.id === where.id.not) return false;
          return true;
        });
        if (orderBy) {
          filtered = filtered.slice().sort((a, b) => a.compactKey - b.compactKey);
        }
        if (take !== undefined) {
          return filtered.slice(skip, skip + take);
        }
        return filtered;
      },
      create: async ({ data }) => {
        const created = { id: `r-${rules.length + 1}`, ...data };
        rules.push(created);
        return created;
      },
      update: async ({ where, data }) => {
        const key = where.id_shopId;
        const found = rules.find((r) => r.id === key.id && r.shopId === key.shopId);
        Object.assign(found, data);
        return found;
      },
    },
    $transaction: async (fn) => {
      if (busyFailuresRemaining > 0) {
        busyFailuresRemaining -= 1;
        const err = new Error("SQLITE_BUSY: database is locked");
        err.code = "P2034";
        throw err;
      }
      return fn(client);
    },
  };

  return { db: client, shop, rules };
}

function makeNoopAdmin() {
  return {
    graphql: async (query) => {
      if (query.includes("RuleFenceValidations")) {
        return {
          json: async () => ({
            data: {
              validations: {
                nodes: [],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          }),
        };
      }
      throw new Error(`Unexpected query: ${query}`);
    },
  };
}

describe("rules.server", () => {
  it("clamps ?page=99 to totalPages before querying skip", async () => {
    const seeded = Array.from({ length: 25 }, (_, i) => ({
      id: `rule-${i + 1}`,
      shopId: "shop-1",
      compactKey: i + 1,
      name: `Rule ${i + 1}`,
      type: "order_min_max_subtotal",
      enabled: false,
      priority: 0,
      minAmountMinor: 1000,
      maxAmountMinor: null,
      scopeType: "all",
      customMessage: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    const { db } = makeRulesDb(seeded);

    const overview = await getShopOverview({
      db,
      shopDomain: "store.myshopify.com",
      page: 99,
      pageSize: 20,
    });
    expect(overview.pagination.totalPages).toBe(2);
    expect(overview.pagination.page).toBe(2);
    expect(overview.rules).toHaveLength(5);
    expect(overview.rules[0].compactKey).toBe(21);
  });

  it("clears currency change warning on dismissCurrencyWarning", async () => {
    const { db, shop } = makeRulesDb([], {
      previousCurrencyCode: "USD",
      currencyChangedAt: new Date("2026-12-01T10:00:00Z"),
      currencyCode: "JPY",
    });

    const before = await getShopOverview({ db, shopDomain: "store.myshopify.com" });
    expect(before.currencyChanged).toBe(true);
    expect(before.previousCurrencyCode).toBe("USD");

    await dismissCurrencyWarning({ db, shopDomain: "store.myshopify.com" });
    expect(shop.previousCurrencyCode).toBeNull();
    expect(shop.currencyChangedAt).toBeNull();

    const after = await getShopOverview({ db, shopDomain: "store.myshopify.com" });
    expect(after.currencyChanged).toBe(false);
  });

  it("checks deferred rule types inside lock and retries transient SQLITE_BUSY", async () => {
    const { db } = makeRulesDb(
      [
        {
          id: "r1",
          shopId: "shop-1",
          compactKey: 1,
          name: "Existing",
          type: "order_min_max_subtotal",
          enabled: false,
          priority: 0,
          minAmountMinor: 1000,
          maxAmountMinor: null,
          scopeType: "all",
          customMessage: null,
        },
      ],
      { planTier: "starter" },
    );

    await expect(
      createRule({
        db,
        shopDomain: "store.myshopify.com",
        rawInput: { name: "Qty", type: "quantity_min_max", enabled: false },
        admin: makeNoopAdmin(),
      }),
    ).rejects.toMatchObject({ status: 400, code: "RULE_TYPE_NOT_SUPPORTED" });

    await expect(
      updateRule({
        db,
        shopDomain: "store.myshopify.com",
        ruleId: "r1",
        rawInput: { name: "Case", type: "case_pack_multiple", enabled: false },
        admin: makeNoopAdmin(),
      }),
    ).rejects.toMatchObject({ status: 400, code: "RULE_TYPE_NOT_SUPPORTED" });

    db.setBusyFailures(1);
    const created = await createRule({
      db,
      shopDomain: "store.myshopify.com",
      rawInput: { name: "Draft ok", minAmount: "10.00", enabled: false },
      admin: makeNoopAdmin(),
    });
    expect(created.rule.enabled).toBe(false);
    expect(created.sync.ok).toBe(true);
  });
});
