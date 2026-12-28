import { redirect, Form, useActionData, useLoaderData } from "react-router";
import { login } from "../../shopify.server";
import {
  isAllowedOrigin,
  isAllowedShopDomain,
  normalizeAllowedShopDomain,
} from "../../lib/shop-auth.server";
import { loginErrorMessage } from "./error.server";
import styles from "./styles.module.css";

export const loader = async ({ request }) => {
  const url = new URL(request.url);
  const rawShop = url.searchParams.get("shop");

  if (rawShop) {
    const normalizedShop = normalizeAllowedShopDomain(rawShop);
    if (!normalizedShop) {
      return {
        showForm: Boolean(login),
        invalidShop: "Please enter a valid .myshopify.com domain.",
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

  return { showForm: Boolean(login), invalidShop: null };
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

export default function App() {
  const { showForm, invalidShop } = useLoaderData();
  const actionData = useActionData();
  const shopError = actionData?.errors?.shop ?? invalidShop;

  return (
    <div className={styles.index}>
      <div className={styles.content}>
        <h1 className={styles.heading}>RuleFence: Order &amp; Cart Limits</h1>
        <p className={styles.text}>
          Server-side cart and checkout validation rules for all Shopify plans,
          powered by Shopify Functions.
        </p>
        {showForm && (
          <Form className={styles.form} method="post">
            <label className={styles.label}>
              <span>Shop domain</span>
              <input className={styles.input} type="text" name="shop" />
              <span>{shopError ?? "e.g. my-shop-domain.myshopify.com"}</span>
            </label>
            <button className={styles.button} type="submit">
              Log in
            </button>
          </Form>
        )}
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
      </div>
    </div>
  );
}
