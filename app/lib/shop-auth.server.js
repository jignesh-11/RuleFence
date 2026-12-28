import { normalizeShopDomain } from "../services/rule-schema.server.js";

const CUSTOM_DOMAIN_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

function normalizeCustomDomain(raw) {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || !CUSTOM_DOMAIN_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function getAllowedCustomDomains(env = process.env) {
  const custom = normalizeCustomDomain(env?.SHOP_CUSTOM_DOMAIN);
  return custom ? [custom] : [];
}

export function normalizeAllowedShopDomain(value, env = process.env) {
  const myshopify = normalizeShopDomain(value);
  if (myshopify) {
    return myshopify;
  }
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim().toLowerCase();
  if (getAllowedCustomDomains(env).includes(trimmed)) {
    return trimmed;
  }
  return null;
}

export function isAllowedShopDomain(value, env = process.env) {
  return Boolean(normalizeAllowedShopDomain(value, env));
}

export function isAllowedOrigin(request) {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return false;
  }
  const origin = request.headers.get("origin");
  if (!origin) {
    return true;
  }
  try {
    const requestOrigin = new URL(request.url).origin;
    return origin === requestOrigin;
  } catch {
    return false;
  }
}
