import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { isAllowedShopDomain } from "../lib/shop-auth.server";

export const loader = async ({ request }) => {
  const url = new URL(request.url);
  const shopParam = url.searchParams.get("shop");
  if (shopParam !== null && !isAllowedShopDomain(shopParam)) {
    throw new Response("Invalid shop domain", { status: 400 });
  }

  await authenticate.admin(request);
  return null;
};

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
