import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { useState } from "react";
import { Form, useActionData, useLoaderData } from "react-router";
import { login } from "../../shopify.server";
import {
  isAllowedOrigin,
  isAllowedShopDomain,
} from "../../lib/shop-auth.server";
import { loginErrorMessage } from "./error.server";

export const loader = async ({ request }) => {
  const url = new URL(request.url);
  const shopParam = url.searchParams.get("shop");
  if (shopParam !== null && shopParam !== "" && !isAllowedShopDomain(shopParam)) {
    return { errors: { shop: "Please enter a valid .myshopify.com domain." } };
  }

  const errors = loginErrorMessage(await login(request));
  return { errors };
};

export const action = async ({ request }) => {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "POST" },
    });
  }
  if (!isAllowedOrigin(request)) {
    return new Response("Forbidden", { status: 403 });
  }

  const formData = await request.clone().formData();
  const submittedShop = String(formData.get("shop") ?? "").trim();
  if (!isAllowedShopDomain(submittedShop)) {
    return { errors: { shop: "Please enter a valid .myshopify.com domain." } };
  }

  const errors = loginErrorMessage(await login(request));
  return { errors };
};

export default function Auth() {
  const loaderData = useLoaderData();
  const actionData = useActionData();
  const [shop, setShop] = useState("");
  const { errors } = actionData || loaderData;

  return (
    <AppProvider embedded={false}>
      <s-page>
        <Form method="post">
          <s-section heading="Log in to RuleFence">
            <s-text-field
              name="shop"
              label="Shop domain"
              details="example.myshopify.com"
              value={shop}
              onInput={(e) => setShop(e.currentTarget.value)}
              autocomplete="on"
              error={errors.shop}
            ></s-text-field>
            <s-button type="submit">Log in</s-button>
          </s-section>
        </Form>
      </s-page>
    </AppProvider>
  );
}
