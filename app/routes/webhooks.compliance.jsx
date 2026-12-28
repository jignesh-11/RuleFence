import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  enforceWebhookBodyLimit,
  methodNotAllowedResponse,
  precheckWebhookRequest,
} from "../lib/webhook-http.server";
import {
  handleCustomerCompliance,
  handleShopRedact,
} from "../services/shop-lifecycle.server";

export const loader = async () => methodNotAllowedResponse();

export const action = async ({ request }) => {
  const rejected = precheckWebhookRequest(request);
  if (rejected) {
    return rejected;
  }

  const tooLarge = await enforceWebhookBodyLimit(request);
  if (tooLarge) {
    return tooLarge;
  }

  let webhookContext;
  try {
    webhookContext = await authenticate.webhook(request);
  } catch (error) {
    if (error instanceof Response) {
      return error;
    }
    return new Response("Unauthorized", { status: 401 });
  }

  try {
    const normalizedTopic = String(webhookContext.topic || "").toUpperCase();
    switch (normalizedTopic) {
      case "CUSTOMERS_DATA_REQUEST":
      case "CUSTOMERS_REDACT": {
        await handleCustomerCompliance({
          shop: webhookContext.shop,
          webhookId: webhookContext.webhookId,
          topic: normalizedTopic,
          db,
        });
        return new Response(null, { status: 200 });
      }
      case "SHOP_REDACT": {
        const result = await handleShopRedact({
          shop: webhookContext.shop,
          webhookId: webhookContext.webhookId,
          topic: normalizedTopic,
          triggeredAt:
            webhookContext.triggeredAt ||
            request.headers.get("x-shopify-triggered-at"),
          db,
        });
        if (!result.ok) {
          return new Response("Bad Request", { status: result.status || 400 });
        }
        return new Response(null, { status: 200 });
      }
      default:
        return new Response("Unsupported compliance topic", { status: 400 });
    }
  } catch (error) {
    if (error && error.code === "RECEIPT_MISMATCH") {
      return new Response("Bad Request", { status: 400 });
    }
    // Return 500 on transient DB errors so Shopify retries delivery.
    return new Response("Internal Server Error", { status: 500 });
  }
};

export function ErrorBoundary() {
  // Returning null lets React Router preserve thrown Response statuses (e.g. 401/405).
  return null;
}
