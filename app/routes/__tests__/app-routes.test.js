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
  login: vi.fn(),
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
import { loader as rootIndexLoader } from "../_index/route.jsx";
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

  it("preserves Shopify embedded launch params when redirecting / to /app", async () => {
    try {
      await rootIndexLoader({
        request: new Request(
          "https://app.example/?shop=DEMO.myshopify.com&host=abc123&embedded=1&hmac=sig&id_token=tok&locale=en&session=sess&timestamp=12345&admin_theme=admin-next&dev-console=show&evil=drop",
        ),
      });
      throw new Error("Expected redirect");
    } catch (res) {
      expect(res.status).toBe(302);
      const location = res.headers.get("Location");
      expect(location).toContain("/app?");
      const redirected = new URL(location, "https://app.example");
      expect(redirected.searchParams.get("shop")).toBe("demo.myshopify.com");
      expect(redirected.searchParams.get("host")).toBe("abc123");
      expect(redirected.searchParams.get("embedded")).toBe("1");
      expect(redirected.searchParams.get("hmac")).toBe("sig");
      expect(redirected.searchParams.get("id_token")).toBe("tok");
      expect(redirected.searchParams.get("locale")).toBe("en");
      expect(redirected.searchParams.get("session")).toBe("sess");
      expect(redirected.searchParams.get("timestamp")).toBe("12345");
      expect(redirected.searchParams.get("admin_theme")).toBe("admin-next");
      expect(redirected.searchParams.get("dev-console")).toBe("show");
      expect(redirected.searchParams.get("evil")).toBeNull();
    }
  });

  it("rejects invalid shop param on / without exposing manual login", async () => {
    const res = await rootIndexLoader({
      request: new Request("https://app.example/?shop=evil.example.com"),
    });
    expect(res).toEqual({ invalidLaunch: true });
  });
});
