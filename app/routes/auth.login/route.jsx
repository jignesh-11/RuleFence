import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { useLoaderData } from "react-router";
import { login } from "../../shopify.server";
import { isAllowedShopDomain } from "../../lib/shop-auth.server";
import { loginErrorMessage } from "./error.server";

export const loader = async ({ request }) => {
  const url = new URL(request.url);
  const shopParam = url.searchParams.get("shop");

  if (!shopParam) {
    return {
      error:
        "Install and open RuleFence directly from the Shopify App Store or your Shopify Admin.",
    };
  }

  if (!isAllowedShopDomain(shopParam)) {
    return {
      error: "Invalid launch request. Open RuleFence from your Shopify Admin.",
    };
  }

  const errors = loginErrorMessage(await login(request));
  return { error: errors.shop || null };
};

export default function Auth() {
  const { error } = useLoaderData();

  return (
    <AppProvider embedded={false}>
      <s-page>
        <s-section heading="Open RuleFence from Shopify Admin">
          <s-paragraph>
            {error ||
              "Install and open RuleFence directly from the Shopify App Store or your Shopify Admin."}
          </s-paragraph>
        </s-section>
      </s-page>
    </AppProvider>
  );
}
