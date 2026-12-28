import {
  redirect,
  useActionData,
  useLoaderData,
  useNavigation,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { RuleForm } from "../components/RuleForm";
import {
  createRule,
  getShopOverview,
  ServiceError,
} from "../services/rules.server";

export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const overview = await getShopOverview({
    db: prisma,
    shopDomain: session.shop,
    page: 1,
  });

  return {
    currencyCode: overview.currencyCode,
    planLabel: overview.planLabel,
    activeOrderSubtotalCount: overview.activeOrderSubtotalCount,
    maxActiveOrderSubtotalRules: overview.maxActiveOrderSubtotalRules,
    payloadBytes: overview.payloadBytes,
    maxPayloadBytes: overview.maxPayloadBytes,
  };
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

  try {
    const result = await createRule({
      db: prisma,
      shopDomain: session.shop,
      rawInput,
      admin,
    });
    const syncParam = encodeURIComponent(
      result.sync?.syncStatus || (result.sync?.ok ? "synced" : "out_of_sync"),
    );
    return redirect(`/app/rules/${result.rule.id}?created=1&syncStatus=${syncParam}`);
  } catch (error) {
    if (error instanceof ServiceError) {
      return Response.json(
        {
          ok: false,
          error: error.message,
          fieldErrors: error.fieldErrors || {},
        },
        { status: error.status },
      );
    }
    return Response.json(
      { ok: false, error: "Could not create rule.", fieldErrors: {} },
      { status: 500 },
    );
  }
};

export default function NewRuleRoute() {
  const loaderData = useLoaderData();
  const actionData = useActionData();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  return (
    <s-page heading="Create Order Subtotal Rule">
      <s-link slot="breadcrumb-actions" href="/app">
        Rules
      </s-link>
      <s-stack direction="block" gap="base">
        <s-paragraph>
          <s-badge tone="info">{loaderData.planLabel} plan</s-badge>{" "}
          <s-text>
            Active: {loaderData.activeOrderSubtotalCount} /{" "}
            {loaderData.maxActiveOrderSubtotalRules} · Payload:{" "}
            {loaderData.payloadBytes} / {loaderData.maxPayloadBytes} bytes
          </s-text>
        </s-paragraph>

        <RuleForm
          initialValues={{ enabled: true, priority: 0 }}
          currencyCode={loaderData.currencyCode}
          fieldErrors={actionData?.fieldErrors}
          formError={actionData?.error}
          submitLabel="Create rule"
          isSubmitting={isSubmitting}
          intent="create"
        />
      </s-stack>
    </s-page>
  );
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
