import { useState } from "react";
import {
  Form,
  redirect,
  useActionData,
  useLoaderData,
  useNavigation,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { formatMinorUnits } from "../lib/currency";
import { RuleForm } from "../components/RuleForm";
import {
  deleteRule,
  getRuleById,
  retryShopSync,
  ServiceError,
  toggleRule,
  updateRule,
} from "../services/rules.server";

export const loader = async ({ request, params }) => {
  const { session } = await authenticate.admin(request);
  const record = await getRuleById({
    db: prisma,
    shopDomain: session.shop,
    ruleId: params.id,
  });

  if (!record) {
    throw new Response("Rule not found", { status: 404 });
  }

  const url = new URL(request.url);
  const created = url.searchParams.get("created") === "1";
  const createdSyncStatus = created
    ? url.searchParams.get("syncStatus") || record.syncStatus
    : null;

  return {
    ...record,
    created,
    createdSyncStatus,
  };
};

export const action = async ({ request, params }) => {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "POST" },
    });
  }

  const { admin, session } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = String(formData.get("intent") || "update");

  try {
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

    if (intent === "delete") {
      await deleteRule({
        db: prisma,
        shopDomain: session.shop,
        ruleId: params.id,
        admin,
      });
      return redirect("/app");
    }

    if (intent === "toggle") {
      const enabled = String(formData.get("enabled") || "") === "true";
      const result = await toggleRule({
        db: prisma,
        shopDomain: session.shop,
        ruleId: params.id,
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

    const rawInput = {
      name: formData.get("name"),
      type: formData.get("type"),
      scopeType: formData.get("scopeType"),
      enabled: formData.get("enabled"),
      priority: formData.get("priority"),
      minAmount: formData.get("minAmount"),
      maxAmount: formData.get("maxAmount"),
      customMessage: formData.get("customMessage"),
    };

    const result = await updateRule({
      db: prisma,
      shopDomain: session.shop,
      ruleId: params.id,
      rawInput,
      admin,
    });
    return {
      ok: true,
      intent,
      syncStatus: result.sync.syncStatus,
      message: result.sync.ok
        ? "Rule saved and synced to Shopify."
        : "Rule saved, but Shopify sync is pending retry.",
    };
  } catch (error) {
    if (error instanceof ServiceError) {
      return Response.json(
        {
          ok: false,
          intent,
          error: error.message,
          code: error.code,
          fieldErrors: error.fieldErrors || {},
        },
        { status: error.status },
      );
    }
    return Response.json(
      {
        ok: false,
        intent,
        error: "Could not update rule.",
        fieldErrors: {},
      },
      { status: 500 },
    );
  }
};

export default function EditRuleRoute() {
  const {
    rule,
    currencyCode,
    syncStatus,
    syncError,
    created,
    createdSyncStatus,
  } = useLoaderData();
  const actionData = useActionData();
  const navigation = useNavigation();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const isSubmitting = navigation.state === "submitting";
  const isWarningMessage =
    actionData?.ok && actionData?.syncStatus === "out_of_sync";
  const isCreatedWarning = created && createdSyncStatus === "out_of_sync";
  const formKey = `${rule.id}:${rule.updatedAt}`;

  return (
    <s-page heading={`Edit rule: ${rule.name}`}>
      <s-link slot="breadcrumb-actions" href="/app">
        Rules
      </s-link>

      <s-stack direction="block" gap="base">
        {!actionData && created && (
          <s-banner
            tone={isCreatedWarning ? "warning" : "success"}
            heading={
              isCreatedWarning
                ? "Rule created — sync pending"
                : "Rule created"
            }
          >
            <s-paragraph>
              {isCreatedWarning
                ? "Your rule was saved, but Shopify sync is pending retry."
                : "Your rule was saved and synced to Shopify."}
            </s-paragraph>
          </s-banner>
        )}

        {actionData?.ok && actionData?.message && (
          <s-banner
            tone={isWarningMessage ? "warning" : "success"}
            heading={isWarningMessage ? "Saved with sync pending" : "Saved"}
          >
            <s-paragraph>{actionData.message}</s-paragraph>
          </s-banner>
        )}

        {syncStatus === "out_of_sync" && (
          <s-banner tone="warning" heading="Sync pending">
            <s-stack direction="block" gap="base">
              <s-paragraph>
                {syncError ||
                  "Changes are saved locally, but Shopify has not accepted the latest rule configuration yet."}
              </s-paragraph>
              <Form method="post">
                <input type="hidden" name="intent" value="retry_sync" />
                <s-button type="submit" disabled={isSubmitting}>
                  Retry Sync
                </s-button>
              </Form>
            </s-stack>
          </s-banner>
        )}

        <RuleForm
          key={formKey}
          initialValues={{
            name: rule.name,
            minAmount:
              rule.minAmountMinor !== null
                ? formatMinorUnits(rule.minAmountMinor, currencyCode)
                : "",
            maxAmount:
              rule.maxAmountMinor !== null
                ? formatMinorUnits(rule.maxAmountMinor, currencyCode)
                : "",
            priority: rule.priority,
            enabled: rule.enabled,
            customMessage: rule.customMessage ?? "",
          }}
          currencyCode={currencyCode}
          fieldErrors={actionData?.fieldErrors}
          formError={actionData?.error}
          submitLabel="Save changes"
          isSubmitting={isSubmitting}
          intent="update"
        />

        <s-section heading="Quick actions">
          <s-stack direction="inline" gap="base">
            <Form method="post">
              <input type="hidden" name="intent" value="toggle" />
              <input
                type="hidden"
                name="enabled"
                value={rule.enabled ? "false" : "true"}
              />
              <s-button type="submit" disabled={isSubmitting}>
                {rule.enabled ? "Disable rule" : "Enable rule"}
              </s-button>
            </Form>
            <s-button
              tone="critical"
              disabled={isSubmitting}
              onClick={() => setConfirmDelete(true)}
            >
              Delete rule
            </s-button>
          </s-stack>
        </s-section>

        {confirmDelete && (
          <s-banner tone="critical" heading="Confirm rule deletion">
            <s-stack direction="block" gap="base">
              <s-paragraph>
                Permanently delete &ldquo;{rule.name}&rdquo;? Active checkout
                rules will re-sync immediately.
              </s-paragraph>
              <s-stack direction="inline" gap="base">
                <Form method="post">
                  <input type="hidden" name="intent" value="delete" />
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
                  onClick={() => setConfirmDelete(false)}
                >
                  Cancel
                </s-button>
              </s-stack>
            </s-stack>
          </s-banner>
        )}
      </s-stack>
    </s-page>
  );
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
