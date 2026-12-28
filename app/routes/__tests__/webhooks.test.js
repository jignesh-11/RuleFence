import { beforeEach, describe, expect, it, vi } from "vitest";

const authenticateWebhookMock = vi.fn();
const handleAppUninstalledMock = vi.fn();
const handleShopRedactMock = vi.fn();
const handleCustomerComplianceMock = vi.fn();

vi.mock("../../shopify.server", () => ({
  authenticate: {
    webhook: (...args) => authenticateWebhookMock(...args),
  },
}));

vi.mock("../../db.server", () => ({ default: {} }));

vi.mock("../../services/shop-lifecycle.server", () => ({
  handleAppUninstalled: (...args) => handleAppUninstalledMock(...args),
  handleShopRedact: (...args) => handleShopRedactMock(...args),
  handleCustomerCompliance: (...args) => handleCustomerComplianceMock(...args),
}));

import {
  action as uninstalledAction,
  ErrorBoundary as UninstalledErrorBoundary,
  loader as uninstalledLoader,
} from "../webhooks.app.uninstalled.jsx";
import {
  action as complianceAction,
  ErrorBoundary as ComplianceErrorBoundary,
  loader as complianceLoader,
} from "../webhooks.compliance.jsx";
import { MAX_WEBHOOK_BODY_BYTES } from "../../lib/webhook-http.server.js";

describe("webhook routes", () => {
  beforeEach(() => {
    authenticateWebhookMock.mockReset();
    handleAppUninstalledMock.mockReset();
    handleShopRedactMock.mockReset();
    handleCustomerComplianceMock.mockReset();
  });

  it("ErrorBoundary returns null to preserve thrown Response statuses", () => {
    expect(UninstalledErrorBoundary()).toBeNull();
    expect(ComplianceErrorBoundary()).toBeNull();
  });

  it("rejects GET with 405 and missing/invalid HMAC with 401", async () => {
    expect((await uninstalledLoader()).status).toBe(405);
    expect((await complianceLoader()).status).toBe(405);

    const noHmac = new Request("https://app.example/webhooks/app/uninstalled", {
      method: "POST",
      body: "{}",
    });
    expect((await uninstalledAction({ request: noHmac })).status).toBe(401);

    authenticateWebhookMock.mockRejectedValueOnce(
      new Response("Unauthorized", { status: 401 }),
    );
    const badHmac = new Request("https://app.example/webhooks/compliance", {
      method: "POST",
      headers: { "x-shopify-hmac-sha256": "invalid" },
      body: "{}",
    });
    expect((await complianceAction({ request: badHmac })).status).toBe(401);
  });

  it("rejects chunked bodies over 1 MiB with 413 before authenticate.webhook", async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(MAX_WEBHOOK_BODY_BYTES + 10));
        controller.close();
      },
    });
    const req = new Request("https://app.example/webhooks/app/uninstalled", {
      method: "POST",
      headers: { "x-shopify-hmac-sha256": "sig" },
      body: stream,
      duplex: "half",
    });
    const res = await uninstalledAction({ request: req });
    expect(res.status).toBe(413);
    expect(authenticateWebhookMock).not.toHaveBeenCalled();
  });

  it("handles valid app/uninstalled and maps DB errors to 500", async () => {
    authenticateWebhookMock.mockResolvedValue({
      shop: "demo.myshopify.com",
      webhookId: "wh-1",
      topic: "APP_UNINSTALLED",
      triggeredAt: "2026-12-01T09:00:00Z",
    });
    handleAppUninstalledMock.mockResolvedValueOnce({ ok: true });
    const reqOk = new Request("https://app.example/webhooks/app/uninstalled", {
      method: "POST",
      headers: { "x-shopify-hmac-sha256": "sig" },
      body: "{}",
    });
    expect((await uninstalledAction({ request: reqOk })).status).toBe(200);

    handleAppUninstalledMock.mockRejectedValueOnce(new Error("DB down"));
    const reqFail = new Request("https://app.example/webhooks/app/uninstalled", {
      method: "POST",
      headers: { "x-shopify-hmac-sha256": "sig" },
      body: "{}",
    });
    expect((await uninstalledAction({ request: reqFail })).status).toBe(500);
  });

  it("dispatches compliance topics exhaustively and rejects unknown topics or receipt mismatch with 400", async () => {
    const makeReq = () =>
      new Request("https://app.example/webhooks/compliance", {
        method: "POST",
        headers: { "x-shopify-hmac-sha256": "sig" },
        body: "{}",
      });

    authenticateWebhookMock.mockResolvedValueOnce({
      shop: "demo.myshopify.com",
      webhookId: "wh-c1",
      topic: "CUSTOMERS_DATA_REQUEST",
    });
    handleCustomerComplianceMock.mockResolvedValueOnce({ ok: true });
    expect((await complianceAction({ request: makeReq() })).status).toBe(200);
    expect(handleCustomerComplianceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        shop: "demo.myshopify.com",
        webhookId: "wh-c1",
        topic: "CUSTOMERS_DATA_REQUEST",
      }),
    );

    authenticateWebhookMock.mockResolvedValueOnce({
      shop: "demo.myshopify.com",
      webhookId: "wh-r1",
      topic: "SHOP_REDACT",
      triggeredAt: "2026-12-03T09:00:00Z",
    });
    handleShopRedactMock.mockResolvedValueOnce({ ok: true });
    expect((await complianceAction({ request: makeReq() })).status).toBe(200);

    authenticateWebhookMock.mockResolvedValueOnce({
      shop: "demo.myshopify.com",
      webhookId: "wh-u1",
      topic: "UNKNOWN_TOPIC",
    });
    expect((await complianceAction({ request: makeReq() })).status).toBe(400);

    const mismatchErr = new Error("mismatch");
    mismatchErr.code = "RECEIPT_MISMATCH";
    authenticateWebhookMock.mockResolvedValueOnce({
      shop: "demo.myshopify.com",
      webhookId: "wh-r2",
      topic: "SHOP_REDACT",
    });
    handleShopRedactMock.mockRejectedValueOnce(mismatchErr);
    expect((await complianceAction({ request: makeReq() })).status).toBe(400);
  });
});
