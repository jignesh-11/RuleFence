import { useEffect, useState } from "react";
import {
  Form,
  useActionData,
  useLoaderData,
  useNavigation,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { formatMinorUnits } from "../lib/currency";
import {
  deleteRule,
  dismissCurrencyWarning,
  getShopOverview,
  retryShopSync,
  ServiceError,
  toggleRule,
} from "../services/rules.server";

export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const rawPage = Number(url.searchParams.get("page") || "1");
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;

  const overview = await getShopOverview({
    db: prisma,
    shopDomain: session.shop,
    page,
  });

  return { overview };
};

export const action = async ({ request }) => {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "POST" },
    });
  }

  const { admin, session } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = String(formData.get("intent") || "");

  try {
    if (intent === "dismiss_currency_warning") {
      await dismissCurrencyWarning({
        db: prisma,
        shopDomain: session.shop,
      });
      return {
        ok: true,
        intent,
        syncStatus: "synced",
        message: "Currency change notice dismissed.",
      };
    }

    if (intent === "retry_sync") {
      const sync = await retryShopSync({
        db: prisma,
        shopDomain: session.shop,
        admin,
      });
      if (!sync.ok) {
        return {
          ok: false,
          intent,
          syncStatus: sync.syncStatus || "out_of_sync",
          error: sync.error || "Sync failed. Please retry shortly.",
        };
      }
      return {
        ok: true,
        intent,
        syncStatus: "synced",
        message: "Validation rules synced to Shopify.",
      };
    }

    if (intent === "toggle") {
      const ruleId = String(formData.get("ruleId") || "");
      const enabled = String(formData.get("enabled") || "") === "true";
      const result = await toggleRule({
        db: prisma,
        shopDomain: session.shop,
        ruleId,
        enabled,
        admin,
      });
      return {
        ok: true,
        intent,
        syncStatus: result.sync.syncStatus,
        message: result.sync.ok
          ? `Rule ${enabled ? "enabled" : "disabled"} and synced.`
          : "Rule updated, but Shopify sync is pending retry.",
      };
    }

    if (intent === "delete") {
      const ruleId = String(formData.get("ruleId") || "");
      const result = await deleteRule({
        db: prisma,
        shopDomain: session.shop,
        ruleId,
        admin,
      });
      return {
        ok: true,
        intent,
        syncStatus: result.sync.syncStatus,
        message: result.sync.ok
          ? "Rule deleted and synced."
          : "Rule deleted, but Shopify sync is pending retry.",
      };
    }

    return Response.json(
      { ok: false, intent, error: "Unsupported action" },
      { status: 400 },
    );
  } catch (error) {
    if (error instanceof ServiceError) {
      return Response.json(
        { ok: false, intent, error: error.message, code: error.code },
        { status: error.status },
      );
    }
    return Response.json(
      { ok: false, intent, error: "Unexpected error processing request." },
      { status: 500 },
    );
  }
};

function formatRuleBounds(rule, currencyCode) {
  const parts = [];
  if (rule.minAmountMinor !== null && rule.minAmountMinor !== undefined) {
    parts.push(
      `Min ${formatMinorUnits(rule.minAmountMinor, currencyCode)} ${currencyCode}`,
    );
  }
  if (rule.maxAmountMinor !== null && rule.maxAmountMinor !== undefined) {
    parts.push(
      `Max ${formatMinorUnits(rule.maxAmountMinor, currencyCode)} ${currencyCode}`,
    );
  }
  return parts.join(" · ") || "Not configured";
}

export default function RulesIndex() {
  const { overview } = useLoaderData();
  const actionData = useActionData();
  const navigation = useNavigation();
  const [confirmDeleteRule, setConfirmDeleteRule] = useState(null);

  const isSubmitting = navigation.state === "submitting";
  const hasRules =
    overview.rules.length > 0 || overview.pagination.totalCount > 0;
  const isOutOfSync = overview.syncStatus === "out_of_sync";
  const isWarningMessage =
    actionData?.ok && actionData?.syncStatus === "out_of_sync";

  useEffect(() => {
    if (actionData?.intent === "delete") {
      setConfirmDeleteRule(null);
    }
  }, [actionData]);

  return (
    <s-page heading="RuleFence: Order & Cart Limits">
      <s-link slot="primary-action" href="/app/rules/new">
        Create rule
      </s-link>

      <s-stack direction="block" gap="base">
        <s-section heading="Status overview">
          <s-stack direction="inline" gap="base">
            <s-badge tone="info">{overview.planLabel} plan</s-badge>
            <s-badge tone={isOutOfSync ? "warning" : "success"}>
              {isOutOfSync ? "Out of sync" : "Synced"}
            </s-badge>
            <s-text>
              Active subtotal rules: {overview.activeOrderSubtotalCount} /{" "}
              {overview.maxActiveOrderSubtotalRules}
            </s-text>
            <s-text>
              Total rules: {overview.pagination.totalCount} /{" "}
              {overview.maxTotalRules}
            </s-text>
            <s-text>
              Payload budget: {overview.payloadBytes} /{" "}
              {overview.maxPayloadBytes} bytes
            </s-text>
          </s-stack>
        </s-section>

        {actionData?.error && (
          <s-banner tone="critical" heading="Action failed">
            <s-paragraph>{actionData.error}</s-paragraph>
          </s-banner>
        )}

        {actionData?.ok && actionData?.message && (
          <s-banner
            tone={isWarningMessage ? "warning" : "success"}
            heading={isWarningMessage ? "Saved with sync pending" : "Updated"}
          >
            <s-paragraph>{actionData.message}</s-paragraph>
          </s-banner>
        )}

        {overview.currencyChanged && (
          <s-banner
            tone="warning"
            heading="Store currency changed — rules auto-disabled"
          >
            <s-stack direction="block" gap="base">
              <s-paragraph>
                Your store currency changed from {overview.previousCurrencyCode}{" "}
                to {overview.currencyCode}. Existing Order Subtotal Rules were
                disabled with their minor-unit values preserved. Please review
                each rule and re-enable it when ready.
              </s-paragraph>
              <Form method="post">
                <input
                  type="hidden"
                  name="intent"
                  value="dismiss_currency_warning"
                />
                <s-button type="submit" disabled={isSubmitting}>
                  Dismiss notice
                </s-button>
              </Form>
            </s-stack>
          </s-banner>
        )}

        {overview.overEntitled && overview.retryBlockReason && (
          <s-banner tone="critical" heading="Active rules exceed plan limit">
            <s-paragraph>{overview.retryBlockReason}</s-paragraph>
          </s-banner>
        )}

        {isOutOfSync && (
          <s-banner tone="warning" heading="Shopify sync required">
            <s-stack direction="block" gap="base">
              <s-paragraph>
                {overview.syncError ||
                  "Changes are saved locally, but Shopify has not accepted the latest rule configuration yet."}
              </s-paragraph>
              <Form method="post">
                <input type="hidden" name="intent" value="retry_sync" />
                <s-button
                  type="submit"
                  disabled={!overview.canRetrySync || isSubmitting}
                >
                  Retry Sync
                </s-button>
              </Form>
            </s-stack>
          </s-banner>
        )}

        {confirmDeleteRule && (
          <s-banner tone="critical" heading="Confirm rule deletion">
            <s-stack direction="block" gap="base">
              <s-paragraph>
                Delete &ldquo;{confirmDeleteRule.name}&rdquo;? Active checkout
                validation rules will re-sync immediately.
              </s-paragraph>
              <s-stack direction="inline" gap="base">
                <Form method="post">
                  <input type="hidden" name="intent" value="delete" />
                  <input
                    type="hidden"
                    name="ruleId"
                    value={confirmDeleteRule.id}
                  />
                  <s-button
                    type="submit"
                    tone="critical"
                    disabled={isSubmitting}
                  >
                    Confirm delete
                  </s-button>
                </Form>
                <s-button
                  disabled={isSubmitting}
                  onClick={() => setConfirmDeleteRule(null)}
                >
                  Cancel
                </s-button>
              </s-stack>
            </s-stack>
          </s-banner>
        )}

        {!hasRules ? (
          <s-section heading="No rules configured yet">
            <s-stack direction="block" gap="base">
              <s-paragraph>
                Create your first Order Subtotal Rule to enforce minimum or
                maximum cart and checkout order totals across standard and
                express checkouts.
              </s-paragraph>
              <s-button href="/app/rules/new" variant="primary">
                Create rule
              </s-button>
            </s-stack>
          </s-section>
        ) : (
          <s-section heading="Order Subtotal Rules">
            <s-stack direction="block" gap="base">
              {overview.rules.map((rule) => (
                <s-box
                  key={rule.id}
                  padding="base"
                  borderWidth="base"
                  borderRadius="base"
                >
                  <s-stack direction="block" gap="small">
                    <s-stack direction="inline" gap="base">
                      <s-heading>{rule.name}</s-heading>
                      <s-badge tone={rule.enabled ? "success" : "info"}>
                        {rule.enabled ? "Active" : "Draft"}
                      </s-badge>
                      <s-text color="subdued">Priority {rule.priority}</s-text>
                    </s-stack>
                    <s-paragraph>
                      {formatRuleBounds(rule, overview.currencyCode)}
                    </s-paragraph>
                    {rule.customMessage && (
                      <s-paragraph>
                        <s-text color="subdued">
                          Message: {rule.customMessage}
                        </s-text>
                      </s-paragraph>
                    )}
                    <s-stack direction="inline" gap="base">
                      <s-link href={`/app/rules/${rule.id}`}>Edit</s-link>
                      <Form method="post">
                        <input type="hidden" name="intent" value="toggle" />
                        <input type="hidden" name="ruleId" value={rule.id} />
                        <input
                          type="hidden"
                          name="enabled"
                          value={rule.enabled ? "false" : "true"}
                        />
                        <s-button type="submit" disabled={isSubmitting}>
                          {rule.enabled ? "Disable" : "Enable"}
                        </s-button>
                      </Form>
                      <s-button
                        tone="critical"
                        disabled={isSubmitting}
                        onClick={() => setConfirmDeleteRule(rule)}
                      >
                        Delete
                      </s-button>
                    </s-stack>
                  </s-stack>
                </s-box>
              ))}

              {overview.pagination.totalPages > 1 && (
                <s-stack direction="inline" gap="base">
                  {overview.pagination.page > 1 && (
                    <s-link href={`/app?page=${overview.pagination.page - 1}`}>
                      Previous
                    </s-link>
                  )}
                  <s-text>
                    Page {overview.pagination.page} of{" "}
                    {overview.pagination.totalPages}
                  </s-text>
                  {overview.pagination.page < overview.pagination.totalPages && (
                    <s-link href={`/app?page=${overview.pagination.page + 1}`}>
                      Next
                    </s-link>
                  )}
                </s-stack>
              )}
            </s-stack>
          </s-section>
        )}
      </s-stack>
    </s-page>
  );
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
