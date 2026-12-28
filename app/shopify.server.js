import "@shopify/shopify-app-react-router/adapters/node";
import { LogSeverity } from "@shopify/shopify-api";
import {
  ApiVersion,
  AppDistribution,
  shopifyApp,
} from "@shopify/shopify-app-react-router/server";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import prisma from "./db.server";
import { handleAfterAuth } from "./services/shop-lifecycle.server";

function redactLogMessage(message) {
  if (typeof message !== "string") {
    return "";
  }
  return message
    .replace(/(shpat|shpca|shpua|shpss)_[A-Za-z0-9_-]+/g, "[REDACTED_TOKEN]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(
      /(access[_-]?token|refresh[_-]?token|authorization|cookie|x-shopify-hmac-sha256)\s*[:=]\s*["']?[^\s,"'}]+/gi,
      "$1=[REDACTED]",
    );
}

const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "",
  apiVersion: ApiVersion.July26,
  scopes: process.env.SCOPES?.split(",").map((s) => s.trim()).filter(Boolean),
  appUrl: process.env.SHOPIFY_APP_URL || "",
  authPathPrefix: "/auth",
  sessionStorage: new PrismaSessionStorage(prisma),
  distribution: AppDistribution.AppStore,
  logger: {
    level: LogSeverity.Warning,
    httpRequests: false,
    log: (severity, message) => {
      const safeMessage = redactLogMessage(message);
      if (severity === LogSeverity.Error) {
        console.error(safeMessage);
      } else if (severity === LogSeverity.Warning) {
        console.warn(safeMessage);
      }
    },
  },
  hooks: {
    afterAuth: async ({ session, admin }) => {
      await handleAfterAuth({ session, admin, db: prisma });
    },
  },
  future: {
    expiringOfflineAccessTokens: true,
  },
  ...(process.env.SHOP_CUSTOM_DOMAIN
    ? { customShopDomains: [process.env.SHOP_CUSTOM_DOMAIN] }
    : {}),
});

export default shopify;
export const apiVersion = ApiVersion.July26;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = shopify.authenticate;
export const unauthenticated = shopify.unauthenticated;
export const login = shopify.login;
export const registerWebhooks = shopify.registerWebhooks;
export const sessionStorage = shopify.sessionStorage;
