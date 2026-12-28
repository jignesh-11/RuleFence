import { describe, expect, it } from "vitest";
import {
  compileActiveRulesPayload,
  MAX_PAYLOAD_BYTES,
  syncShopRules,
} from "../rule-sync.server.js";

function makeDb(shop, rules) {
  const state = {
    shop: { ...shop },
    rules: rules.map((r) => ({ ...r })),
  };
  return {
    state,
    shop: {
      findUnique: async () => ({ ...state.shop }),
      update: async ({ data }) => {
        Object.assign(state.shop, data);
        return { ...state.shop };
      },
    },
    rule: {
      findMany: async () => state.rules.map((r) => ({ ...r })),
    },
  };
}

describe("rule-sync.server", () => {
  it("compiles only active Order Subtotal Rules sorted deterministically", () => {
    const compiled = compileActiveRulesPayload(
      [
        {
          compactKey: 5,
          type: "order_min_max_subtotal",
          enabled: true,
          priority: 10,
          minAmountMinor: 5000,
          maxAmountMinor: null,
          customMessage: null,
        },
        {
          compactKey: 2,
          type: "order_min_max_subtotal",
          enabled: false,
          priority: 0,
          minAmountMinor: 1000,
          maxAmountMinor: null,
          customMessage: "Draft",
        },
        {
          compactKey: 3,
          type: "quantity_min_max",
          enabled: true,
          priority: 0,
          minAmountMinor: 1000,
          maxAmountMinor: null,
          customMessage: null,
        },
        {
          compactKey: 1,
          type: "order_min_max_subtotal",
          enabled: true,
          priority: 0,
          minAmountMinor: 2500,
          maxAmountMinor: 10000,
          customMessage: "Min {{min}}",
        },
      ],
      "usd",
    );

    expect(compiled.payload).toEqual({
      v: 1,
      c: "USD",
      r: [
        { k: 1, t: "s", p: 0, mn: 2500, mx: 10000, m: "Min {{min}}" },
        { k: 5, t: "s", p: 10, mn: 5000 },
      ],
    });
    expect(compiled.byteLength).toBeLessThan(MAX_PAYLOAD_BYTES);
  });

  it("creates one Validation Resource with functionHandle and blockOnFailure: false on first sync", async () => {
    const calls = [];
    const admin = {
      graphql: async (query, opts) => {
        calls.push({ query, variables: opts?.variables });
        if (query.includes("RuleFenceValidations")) {
          return {
            json: async () => ({ data: { validations: { nodes: [] } } }),
          };
        }
        if (query.includes("RuleFenceValidationCreate")) {
          return {
            json: async () => ({
              data: {
                validationCreate: {
                  validation: { id: "gid://shopify/Validation/100", enabled: true },
                  userErrors: [],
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
                  metafields: [{ compareDigest: "digest-1" }],
                  userErrors: [],
                },
              },
            }),
          };
        }
        throw new Error("Unexpected query");
      },
    };

    const db = makeDb(
      {
        id: "shop-1",
        planTier: "free",
        currencyCode: "USD",
        validationId: null,
        metafieldDigest: null,
        syncStatus: "synced",
      },
      [
        {
          id: "r1",
          compactKey: 1,
          type: "order_min_max_subtotal",
          enabled: true,
          priority: 0,
          minAmountMinor: 5000,
          maxAmountMinor: null,
          customMessage: null,
        },
      ],
    );

    const result = await syncShopRules({ shopId: "shop-1", admin, db });
    expect(result.ok).toBe(true);
    expect(db.state.shop.syncStatus).toBe("synced");
    expect(db.state.shop.validationId).toBe("gid://shopify/Validation/100");
    expect(db.state.shop.metafieldDigest).toBe("digest-1");

    const createCall = calls.find((c) => c.query.includes("RuleFenceValidationCreate"));
    expect(createCall.variables.validation.functionHandle).toBe("rulefence-validator");
    expect(createCall.variables.validation.blockOnFailure).toBe(false);
  });

  it("reuses existing app-owned Validation Resource and ignores foreign handles", async () => {
    let createCalled = false;
    let updateCalled = false;
    const admin = {
      graphql: async (query, opts) => {
        if (query.includes("RuleFenceValidations")) {
          return {
            json: async () => ({
              data: {
                validations: {
                  nodes: [
                    {
                      id: "gid://shopify/Validation/other",
                      enabled: true,
                      shopifyFunction: { handle: "another-app" },
                      metafield: null,
                    },
                    {
                      id: "gid://shopify/Validation/owned",
                      enabled: false,
                      shopifyFunction: { handle: "rulefence-validator" },
                      metafield: { compareDigest: "live-digest" },
                    },
                  ],
                },
              },
            }),
          };
        }
        if (query.includes("RuleFenceValidationCreate")) {
          createCalled = true;
        }
        if (query.includes("RuleFenceValidationUpdate")) {
          updateCalled = true;
          expect(opts.variables.id).toBe("gid://shopify/Validation/owned");
          return {
            json: async () => ({
              data: {
                validationUpdate: {
                  validation: { id: "gid://shopify/Validation/owned", enabled: true },
                  userErrors: [],
                },
              },
            }),
          };
        }
        if (query.includes("RuleFenceMetafieldsSet")) {
          expect(opts.variables.metafields[0].ownerId).toBe("gid://shopify/Validation/owned");
          expect(opts.variables.metafields[0].compareDigest).toBe("live-digest");
          return {
            json: async () => ({
              data: {
                metafieldsSet: {
                  metafields: [{ compareDigest: "next-digest" }],
                  userErrors: [],
                },
              },
            }),
          };
        }
        throw new Error("Unexpected query");
      },
    };

    const db = makeDb(
      {
        id: "shop-1",
        planTier: "free",
        currencyCode: "USD",
        validationId: "gid://shopify/Validation/stale",
        metafieldDigest: "stale-digest",
        syncStatus: "synced",
      },
      [
        {
          id: "r1",
          compactKey: 1,
          type: "order_min_max_subtotal",
          enabled: true,
          priority: 0,
          minAmountMinor: 5000,
          maxAmountMinor: null,
          customMessage: null,
        },
      ],
    );

    const result = await syncShopRules({ shopId: "shop-1", admin, db });
    expect(result.ok).toBe(true);
    expect(createCalled).toBe(false);
    expect(updateCalled).toBe(true);
    expect(db.state.shop.validationId).toBe("gid://shopify/Validation/owned");
    expect(db.state.shop.metafieldDigest).toBe("next-digest");
  });

  it("retries once on compareDigest mismatch and marks out_of_sync if GraphQL errors occur", async () => {
    let setAttempts = 0;
    const adminRetryOk = {
      graphql: async (query) => {
        if (query.includes("RuleFenceValidations")) {
          return {
            json: async () => ({
              data: {
                validations: {
                  nodes: [
                    {
                      id: "gid://shopify/Validation/owned",
                      enabled: true,
                      shopifyFunction: { handle: "rulefence-validator" },
                      metafield: { compareDigest: setAttempts === 0 ? "old" : "fresh" },
                    },
                  ],
                },
              },
            }),
          };
        }
        if (query.includes("RuleFenceMetafieldsSet")) {
          setAttempts += 1;
          if (setAttempts === 1) {
            return {
              json: async () => ({
                data: {
                  metafieldsSet: {
                    metafields: [],
                    userErrors: [
                      { code: "DIGEST_MISMATCH", message: "compareDigest mismatch" },
                    ],
                  },
                },
              }),
            };
          }
          return {
            json: async () => ({
              data: {
                metafieldsSet: {
                  metafields: [{ compareDigest: "after-retry" }],
                  userErrors: [],
                },
              },
            }),
          };
        }
        throw new Error("Unexpected query");
      },
    };

    const db = makeDb(
      {
        id: "shop-1",
        planTier: "free",
        currencyCode: "USD",
        validationId: "gid://shopify/Validation/owned",
        metafieldDigest: "old",
        syncStatus: "synced",
      },
      [],
    );

    const retryResult = await syncShopRules({
      shopId: "shop-1",
      admin: adminRetryOk,
      db,
    });
    expect(retryResult.ok).toBe(true);
    expect(setAttempts).toBe(2);
    expect(db.state.shop.metafieldDigest).toBe("after-retry");

    const adminError = {
      graphql: async () => ({
        json: async () => ({
          errors: [{ message: "Internal error shpat_secret_token" }],
        }),
      }),
    };
    const failResult = await syncShopRules({
      shopId: "shop-1",
      admin: adminError,
      db,
    });
    expect(failResult.ok).toBe(false);
    expect(db.state.shop.syncStatus).toBe("out_of_sync");
    expect(db.state.shop.syncError).not.toContain("shpat_");
  });

  it("syncs empty r: [] payload when zero active rules remain", async () => {
    let writtenValue = null;
    const admin = {
      graphql: async (query, opts) => {
        if (query.includes("RuleFenceValidations")) {
          return {
            json: async () => ({
              data: {
                validations: {
                  nodes: [
                    {
                      id: "gid://shopify/Validation/owned",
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
          writtenValue = JSON.parse(opts.variables.metafields[0].value);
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
        throw new Error("Unexpected query");
      },
    };

    const db = makeDb(
      {
        id: "shop-1",
        planTier: "free",
        currencyCode: "USD",
        validationId: "gid://shopify/Validation/owned",
        metafieldDigest: "d1",
        syncStatus: "synced",
      },
      [],
    );

    const res = await syncShopRules({ shopId: "shop-1", admin, db });
    expect(res.ok).toBe(true);
    expect(writtenValue).toEqual({ v: 1, c: "USD", r: [] });
  });

  it("skips validationCreate when zero active rules and no existing Validation Resource", async () => {
    let createCalled = false;
    let metafieldsSetCalled = false;
    const admin = {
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
        if (query.includes("RuleFenceValidationCreate")) createCalled = true;
        if (query.includes("RuleFenceMetafieldsSet")) metafieldsSetCalled = true;
        throw new Error("Unexpected query");
      },
    };
    const db = makeDb(
      {
        id: "shop-1",
        planTier: "free",
        currencyCode: "USD",
        validationId: null,
        metafieldDigest: null,
        syncStatus: "out_of_sync",
      },
      [],
    );

    const res = await syncShopRules({ shopId: "shop-1", admin, db });
    expect(res.ok).toBe(true);
    expect(createCalled).toBe(false);
    expect(metafieldsSetCalled).toBe(false);
    expect(db.state.shop.syncStatus).toBe("synced");
  });

  it("paginates validations query and resets blockOnFailure: false on existing resource", async () => {
    let pagesFetched = 0;
    let updateInput = null;
    const admin = {
      graphql: async (query, opts) => {
        expect(opts?.signal).toBeDefined();
        if (query.includes("RuleFenceValidations")) {
          pagesFetched += 1;
          if (pagesFetched === 1) {
            return {
              json: async () => ({
                data: {
                  validations: {
                    nodes: [
                      {
                        id: "gid://shopify/Validation/other",
                        enabled: true,
                        blockOnFailure: false,
                        shopifyFunction: { handle: "other" },
                        metafield: null,
                      },
                    ],
                    pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
                  },
                },
              }),
            };
          }
          expect(opts.variables.after).toBe("cursor-1");
          return {
            json: async () => ({
              data: {
                validations: {
                  nodes: [
                    {
                      id: "gid://shopify/Validation/owned-p2",
                      enabled: true,
                      blockOnFailure: true,
                      shopifyFunction: { handle: "rulefence-validator" },
                      metafield: null,
                    },
                  ],
                  pageInfo: { hasNextPage: false, endCursor: null },
                },
              },
            }),
          };
        }
        if (query.includes("RuleFenceValidationUpdate")) {
          updateInput = opts.variables.validation;
          return {
            json: async () => ({
              data: {
                validationUpdate: {
                  validation: { id: "gid://shopify/Validation/owned-p2", enabled: true },
                  userErrors: [],
                },
              },
            }),
          };
        }
        if (query.includes("RuleFenceMetafieldsSet")) {
          // liveDigest was null, so stale cached shop.metafieldDigest MUST NOT be sent.
          expect(opts.variables.metafields[0].compareDigest).toBeUndefined();
          return {
            json: async () => ({
              data: {
                metafieldsSet: {
                  metafields: [{ compareDigest: "fresh-1" }],
                  userErrors: [],
                },
              },
            }),
          };
        }
        throw new Error("Unexpected query");
      },
    };
    const db = makeDb(
      {
        id: "shop-1",
        planTier: "free",
        currencyCode: "USD",
        validationId: "gid://shopify/Validation/old",
        metafieldDigest: "stale-cached-digest",
        syncStatus: "synced",
      },
      [
        {
          id: "r1",
          compactKey: 1,
          type: "order_min_max_subtotal",
          enabled: true,
          priority: 0,
          minAmountMinor: 5000,
          maxAmountMinor: null,
          customMessage: null,
        },
      ],
    );

    const res = await syncShopRules({ shopId: "shop-1", admin, db });
    expect(res.ok).toBe(true);
    expect(pagesFetched).toBe(2);
    expect(updateInput).toEqual({ blockOnFailure: false });
    expect(db.state.shop.validationId).toBe("gid://shopify/Validation/owned-p2");
  });

  it("recovers from NOT_FOUND userError, handles validationCreate userErrors, and marks out_of_sync when retry fails", async () => {
    let setCalls = 0;
    const adminNotFound = {
      graphql: async (query) => {
        if (query.includes("RuleFenceValidations")) {
          return {
            json: async () => ({
              data: {
                validations: {
                  nodes: [
                    {
                      id:
                        setCalls === 0
                          ? "gid://shopify/Validation/gone"
                          : "gid://shopify/Validation/new",
                      enabled: true,
                      blockOnFailure: false,
                      shopifyFunction: { handle: "rulefence-validator" },
                      metafield: null,
                    },
                  ],
                  pageInfo: { hasNextPage: false, endCursor: null },
                },
              },
            }),
          };
        }
        if (query.includes("RuleFenceMetafieldsSet")) {
          setCalls += 1;
          if (setCalls === 1) {
            return {
              json: async () => ({
                data: {
                  metafieldsSet: {
                    metafields: [],
                    userErrors: [{ code: "NOT_FOUND", message: "Owner not found" }],
                  },
                },
              }),
            };
          }
          return {
            json: async () => ({
              data: {
                metafieldsSet: {
                  metafields: [{ compareDigest: "recovered" }],
                  userErrors: [],
                },
              },
            }),
          };
        }
        throw new Error("Unexpected query");
      },
    };
    const db = makeDb(
      {
        id: "shop-1",
        planTier: "free",
        currencyCode: "USD",
        validationId: "gid://shopify/Validation/gone",
        metafieldDigest: null,
        syncStatus: "synced",
      },
      [
        {
          id: "r1",
          compactKey: 1,
          type: "order_min_max_subtotal",
          enabled: true,
          priority: 0,
          minAmountMinor: 5000,
          maxAmountMinor: null,
          customMessage: null,
        },
      ],
    );
    const recovered = await syncShopRules({
      shopId: "shop-1",
      admin: adminNotFound,
      db,
    });
    expect(recovered.ok).toBe(true);
    expect(setCalls).toBe(2);
    expect(db.state.shop.validationId).toBe("gid://shopify/Validation/new");

    const adminCreateError = {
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
        if (query.includes("RuleFenceValidationCreate")) {
          return {
            json: async () => ({
              data: {
                validationCreate: {
                  validation: null,
                  userErrors: [{ field: "functionHandle", message: "Invalid handle" }],
                },
              },
            }),
          };
        }
        throw new Error("Unexpected query");
      },
    };
    const createFail = await syncShopRules({
      shopId: "shop-1",
      admin: adminCreateError,
      db,
    });
    expect(createFail.ok).toBe(false);
    expect(db.state.shop.syncStatus).toBe("out_of_sync");

    const adminRetryFail = {
      graphql: async (query) => {
        if (query.includes("RuleFenceValidations")) {
          return {
            json: async () => ({
              data: {
                validations: {
                  nodes: [
                    {
                      id: "gid://shopify/Validation/owned",
                      enabled: true,
                      blockOnFailure: false,
                      shopifyFunction: { handle: "rulefence-validator" },
                      metafield: { compareDigest: "d1" },
                    },
                  ],
                  pageInfo: { hasNextPage: false, endCursor: null },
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
                  metafields: [],
                  userErrors: [{ code: "DIGEST_MISMATCH", message: "conflict" }],
                },
              },
            }),
          };
        }
        throw new Error("Unexpected query");
      },
    };
    const retryFail = await syncShopRules({
      shopId: "shop-1",
      admin: adminRetryFail,
      db,
    });
    expect(retryFail.ok).toBe(false);
    expect(db.state.shop.syncStatus).toBe("out_of_sync");
  });
});
