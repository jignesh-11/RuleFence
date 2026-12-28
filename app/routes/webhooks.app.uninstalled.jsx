import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  enforceWebhookBodyLimit,
  methodNotAllowedResponse,
  precheckWebhookRequest,
} from "../lib/webhook-http.server";
import { handleAppUninstalled } from "../services/shop-lifecycle.server";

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
    const result = await handleAppUninstalled({
      shop: webhookContext.shop,
      webhookId: webhookContext.webhookId,
      topic: webhookContext.topic || "APP_UNINSTALLED",
      triggeredAt:
        webhookContext.triggeredAt ||
        request.headers.get("x-shopify-triggered-at"),
      db,
    });

    if (!result.ok) {
      return new Response("Bad Request", { status: result.status || 400 });
    }
    return new Response(null, { status: 200 });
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
