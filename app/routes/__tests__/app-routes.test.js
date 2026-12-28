import { beforeEach, describe, expect, it, vi } from "vitest";

const authenticateAdminMock = vi.fn();
const createRuleMock = vi.fn();
const updateRuleMock = vi.fn();
const toggleRuleMock = vi.fn();
const deleteRuleMock = vi.fn();
const retryShopSyncMock = vi.fn();
const dismissCurrencyWarningMock = vi.fn();

vi.mock("../../shopify.server", () => ({
  authenticate: {
    admin: (...args) => authenticateAdminMock(...args),
  },
  boundary: {
    headers: (args) => args,
  },
}));

vi.mock("../../db.server", () => ({ default: {} }));

vi.mock("../../services/rules.server", async () => {
  const actual = await vi.importActual("../../services/rules.server");
  return {
    ...actual,
    createRule: (...args) => createRuleMock(...args),
    updateRule: (...args) => updateRuleMock(...args),
    toggleRule: (...args) => toggleRuleMock(...args),
    deleteRule: (...args) => deleteRuleMock(...args),
    retryShopSync: (...args) => retryShopSyncMock(...args),
    dismissCurrencyWarning: (...args) => dismissCurrencyWarningMock(...args),
  };
});

import { ServiceError } from "../../services/rules.server";
import { action as indexAction } from "../app._index.jsx";
import { action as newAction } from "../app.rules.new.jsx";
import { action as editAction } from "../app.rules.$id.jsx";
import {
  isAllowedOrigin,
  isAllowedShopDomain,
} from "../../lib/shop-auth.server.js";

function formPost(url, entries) {
  const formData = new FormData();
  for (const [k, v] of Object.entries(entries)) {
    formData.set(k, v);
  }
  return new Request(url, { method: "POST", body: formData });
}

describe("embedded app routes & auth helpers", () => {
  beforeEach(() => {
    authenticateAdminMock.mockReset();
    createRuleMock.mockReset();
    updateRuleMock.mockReset();
    toggleRuleMock.mockReset();
    deleteRuleMock.mockReset();
    retryShopSyncMock.mockReset();
    dismissCurrencyWarningMock.mockReset();

    authenticateAdminMock.mockResolvedValue({
      session: { shop: "demo.myshopify.com" },
      admin: {},
    });
  });

  it("returns JSON 404 from app._index and app.rules.$id on ServiceError 404", async () => {
    toggleRuleMock.mockRejectedValueOnce(
      new ServiceError("Rule not found.", { code: "NOT_FOUND", status: 404 }),
    );
    const idxRes = await indexAction({
      request: formPost("https://app.example/app", {
        intent: "toggle",
        ruleId: "missing",
        enabled: "true",
      }),
    });
    expect(idxRes.status).toBe(404);
    expect(await idxRes.json()).toEqual({
      ok: false,
      intent: "toggle",
      error: "Rule not found.",
      code: "NOT_FOUND",
    });

    updateRuleMock.mockRejectedValueOnce(
      new ServiceError("Rule not found.", { code: "NOT_FOUND", status: 404 }),
    );
    const editRes = await editAction({
      request: formPost("https://app.example/app/rules/missing", {
        intent: "update",
        name: "Test",
      }),
      params: { id: "missing" },
    });
    expect(editRes.status).toBe(404);
    expect(await editRes.json()).toMatchObject({
      ok: false,
      intent: "update",
      error: "Rule not found.",
    });
  });

  it("handles dismiss_currency_warning and returns syncStatus on toggle", async () => {
    dismissCurrencyWarningMock.mockResolvedValueOnce({ ok: true });
    const dismissRes = await indexAction({
      request: formPost("https://app.example/app", {
        intent: "dismiss_currency_warning",
      }),
    });
    expect(dismissRes.ok).toBe(true);
    expect(dismissCurrencyWarningMock).toHaveBeenCalledTimes(1);

    toggleRuleMock.mockResolvedValueOnce({
      rule: { id: "r1" },
      sync: { ok: false, syncStatus: "out_of_sync" },
    });
    const toggleRes = await indexAction({
      request: formPost("https://app.example/app", {
        intent: "toggle",
        ruleId: "r1",
        enabled: "false",
      }),
    });
    expect(toggleRes.syncStatus).toBe("out_of_sync");
  });

  it("redirects with created & syncStatus query params and supports retry_sync on edit route", async () => {
    createRuleMock.mockResolvedValueOnce({
      rule: { id: "new-1" },
      sync: { ok: false, syncStatus: "out_of_sync" },
    });
    const createRes = await newAction({
      request: formPost("https://app.example/app/rules/new", {
        name: "Min order",
        minAmount: "50.00",
        enabled: "true",
      }),
    });
    expect(createRes.status).toBe(302);
    expect(createRes.headers.get("Location")).toBe(
      "/app/rules/new-1?created=1&syncStatus=out_of_sync",
    );

    retryShopSyncMock.mockResolvedValueOnce({ ok: true, syncStatus: "synced" });
    const retryRes = await editAction({
      request: formPost("https://app.example/app/rules/new-1", {
        intent: "retry_sync",
      }),
      params: { id: "new-1" },
    });
    expect(retryRes).toMatchObject({
      ok: true,
      intent: "retry_sync",
      syncStatus: "synced",
    });
  });

  it("supports SHOP_CUSTOM_DOMAIN allowlist and Origin/Sec-Fetch-Site validation", () => {
    const env = { SHOP_CUSTOM_DOMAIN: "custom.example.com" };
    expect(isAllowedShopDomain("custom.example.com", env)).toBe(true);
    expect(isAllowedShopDomain("evil.example.com", env)).toBe(false);
    expect(isAllowedShopDomain("shop.myshopify.com", env)).toBe(true);

    expect(
      isAllowedOrigin(
        new Request("https://app.example/auth/login", {
          method: "POST",
          headers: { origin: "https://app.example", "sec-fetch-site": "same-origin" },
        }),
      ),
    ).toBe(true);
    expect(
      isAllowedOrigin(
        new Request("https://app.example/auth/login", {
          method: "POST",
          headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
        }),
      ),
    ).toBe(false);
  });
});
