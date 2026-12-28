import { Link, redirect, useLoaderData } from "react-router";
import { normalizeAllowedShopDomain } from "../../lib/shop-auth.server";
import styles from "./styles.module.css";

export const loader = async ({ request }) => {
  const url = new URL(request.url);
  const rawShop = url.searchParams.get("shop");

  if (rawShop) {
    const normalizedShop = normalizeAllowedShopDomain(rawShop);
    if (!normalizedShop) {
      return {
        invalidLaunch: true,
      };
    }
    const safeParams = new URLSearchParams();
    safeParams.set("shop", normalizedShop);
    for (const key of [
      "host",
      "embedded",
      "hmac",
      "id_token",
      "locale",
      "session",
      "timestamp",
      "admin_theme",
      "dev-console",
    ]) {
      const value = url.searchParams.get(key);
      if (value !== null) {
        safeParams.set(key, value);
      }
    }
    throw redirect(`/app?${safeParams.toString()}`);
  }

  return { invalidLaunch: false };
};

export default function App() {
  const { invalidLaunch } = useLoaderData();

  return (
    <div className={styles.index}>
      <div className={styles.content}>
        <h1 className={styles.heading}>RuleFence: Order &amp; Cart Limits</h1>
        <p className={styles.text}>
          Server-side cart and checkout validation rules for all Shopify plans,
          powered by Shopify Functions.
        </p>
        <p className={styles.notice}>
          {invalidLaunch
            ? "Invalid launch request. Open RuleFence directly from your Shopify Admin or install it from the Shopify App Store."
            : "Install and open RuleFence directly from the Shopify App Store or your Shopify Admin."}
        </p>
        <ul className={styles.list}>
          <li>
            <strong>Order Subtotal Rules</strong>. Enforce minimum and maximum
            cart and checkout order values with zero theme edits.
          </li>
          <li>
            <strong>Express Checkout Ready</strong>. Runs natively on
            Shopify&apos;s edge across Shop Pay, Apple Pay, PayPal, and Google
            Pay.
          </li>
          <li>
            <strong>Single Validation Function</strong>. Stores all active rules
            in one compact app-owned metafield for fast, reliable checkout.
          </li>
        </ul>
        <p className={styles.footer}>
          <Link to="/privacy">Privacy Policy</Link>
        </p>
      </div>
    </div>
  );
}
