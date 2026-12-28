import defaultDb from "../db.server.js";
import { normalizeShopDomain } from "./rule-schema.server.js";
import { queryShopCurrency, syncShopRules } from "./rule-sync.server.js";

export const WEBHOOK_RECEIPT_RETENTION_DAYS = 30;

export function parseTriggeredAt(rawHeader) {
  if (!rawHeader || typeof rawHeader !== "string") {
    return null;
  }
  const parsed = new Date(rawHeader);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed;
}

function isUniqueConstraintError(error) {
  return Boolean(error && typeof error === "object" && error.code === "P2002");
}

async function claimWebhookReceipt(tx, { webhookId, topic, shop }) {
  try {
    await tx.webhookReceipt.create({
      data: {
        webhookId,
        topic,
        shop,
      },
    });
    return { duplicate: false };
  } catch (error) {
    if (!isUniqueConstraintError(error)) {
      throw error;
    }
    const existing = await tx.webhookReceipt.findUnique({
      where: { webhookId },
      select: { topic: true, shop: true },
    });
    if (existing && (existing.topic !== topic || existing.shop !== shop)) {
      const mismatchErr = new Error("Webhook receipt mismatch.");
      mismatchErr.code = "RECEIPT_MISMATCH";
      throw mismatchErr;
    }
    return { duplicate: true };
  }
}

export async function handleAfterAuth({
  session,
  admin,
  db = defaultDb,
  now = new Date(),
  syncFn = syncShopRules,
  fetchCurrencyFn = queryShopCurrency,
}) {
  const shopDomain = normalizeShopDomain(session?.shop);
  if (!shopDomain) {
    return { ok: false, reason: "invalid_shop" };
  }

  // Enforce zero-PII on offline sessions: clear optional personal fields if populated.
  if (session?.id && session?.isOnline === false) {
    await db.session.updateMany({
      where: { id: session.id, isOnline: false },
      data: {
        userId: null,
        firstName: null,
        lastName: null,
        email: null,
        accountOwner: false,
        locale: null,
        collaborator: false,
        emailVerified: false,
      },
    });
  }

  const fetchedCurrency = admin ? await fetchCurrencyFn(admin) : null;

  const { shopRecord, currencyChanged, disabledRuleCount } =
    await db.$transaction(async (tx) => {
      const existing = await tx.shop.findUnique({
        where: { shop: shopDomain },
        select: { id: true, currencyCode: true },
      });

      const hasCurrencyChange = Boolean(
        existing &&
          fetchedCurrency &&
          existing.currencyCode !== fetchedCurrency,
      );

      let disabledCount = 0;
      if (hasCurrencyChange) {
        const disabled = await tx.rule.updateMany({
          where: {
            shopId: existing.id,
            type: "order_min_max_subtotal",
            enabled: true,
          },
          data: { enabled: false },
        });
        disabledCount = disabled?.count ?? 0;
      }

      // Note: lastUninstalledAt is intentionally preserved on reinstall so shop/redact
      // can distinguish a live reinstall after a known uninstall (Option A / SEC-03).
      const upserted = await tx.shop.upsert({
        where: { shop: shopDomain },
        create: {
          shop: shopDomain,
          planTier: "free",
          currencyCode: fetchedCurrency ?? "USD",
          lastInstalledAt: now,
          uninstalledAt: null,
          syncStatus: "synced",
          syncError: null,
        },
        update: {
          lastInstalledAt: now,
          uninstalledAt: null,
          ...(fetchedCurrency ? { currencyCode: fetchedCurrency } : {}),
          ...(hasCurrencyChange && disabledCount > 0
            ? {
                previousCurrencyCode: existing.currencyCode,
                currencyChangedAt: now,
              }
            : {}),
        },
        select: { id: true },
      });

      return {
        shopRecord: upserted,
        currencyChanged: hasCurrencyChange && disabledCount > 0,
        disabledRuleCount: disabledCount,
      };
    });

  // Prune aged webhook receipts for active shops.
  const cutoff = new Date(
    now.getTime() - WEBHOOK_RECEIPT_RETENTION_DAYS * 24 * 60 * 60 * 1000,
  );
  await db.webhookReceipt.deleteMany({
    where: {
      shop: shopDomain,
      receivedAt: { lt: cutoff },
    },
  });

  let sync = null;
  if (admin) {
    try {
      sync = await syncFn({ shopId: shopRecord.id, admin, db });
    } catch {
      // Transient sync failure during install/reinstall must not break auth.
      await db.shop.update({
        where: { id: shopRecord.id },
        data: {
          syncStatus: "out_of_sync",
          syncError: "Initial validation sync failed. Retry sync from the app.",
        },
      });
      sync = { ok: false, syncStatus: "out_of_sync" };
    }
  }

  return {
    ok: true,
    shopId: shopRecord.id,
    currencyChanged,
    disabledRuleCount,
    sync,
  };
}

export async function handleAppUninstalled({
  shop,
  webhookId,
  topic = "APP_UNINSTALLED",
  triggeredAt,
  db = defaultDb,
}) {
  const shopDomain = normalizeShopDomain(shop);
  if (!shopDomain) {
    return { ok: false, status: 400, reason: "invalid_shop" };
  }
  const eventTime = parseTriggeredAt(triggeredAt);

  return db.$transaction(async (tx) => {
    if (webhookId) {
      const claim = await claimWebhookReceipt(tx, {
        webhookId,
        topic,
        shop: shopDomain,
      });
      if (claim.duplicate) {
        return { ok: true, duplicate: true };
      }
    }

    // Deterministic missing/unparseable X-Shopify-Triggered-At guard:
    // refuse to delete sessions or mark uninstalled without a verifiable event timestamp.
    if (eventTime === null) {
      console.warn(
        "[rulefence] Ignoring app/uninstalled webhook with missing or invalid X-Shopify-Triggered-At header.",
      );
      return {
        ok: true,
        duplicate: false,
        ignored: true,
        reason: "missing_triggered_at",
      };
    }

    const shopRecord = await tx.shop.findUnique({
      where: { shop: shopDomain },
      select: { id: true, lastInstalledAt: true, lastUninstalledAt: true },
    });

    if (
      shopRecord &&
      eventTime.getTime() < shopRecord.lastInstalledAt.getTime()
    ) {
      // Delayed uninstall webhook from before the latest reinstall: ignore cleanly.
      return {
        ok: true,
        duplicate: false,
        ignored: true,
        reason: "out_of_order",
      };
    }

    await tx.session.deleteMany({
      where: {
        shop: shopDomain,
        createdAt: { lte: eventTime },
      },
    });

    if (shopRecord) {
      const nextLastUninstalledAt =
        shopRecord.lastUninstalledAt &&
        shopRecord.lastUninstalledAt.getTime() > eventTime.getTime()
          ? shopRecord.lastUninstalledAt
          : eventTime;

      await tx.shop.update({
        where: { id: shopRecord.id },
        data: {
          uninstalledAt: eventTime,
          lastUninstalledAt: nextLastUninstalledAt,
        },
      });
    }

    // Retain Rule rows for 48 hours until shop/redact runs.
    return { ok: true, duplicate: false, ignored: false };
  });
}

export async function handleShopRedact({
  shop,
  webhookId,
  topic = "SHOP_REDACT",
  triggeredAt,
  db = defaultDb,
}) {
  const shopDomain = normalizeShopDomain(shop);
  if (!shopDomain) {
    return { ok: false, status: 400, reason: "invalid_shop" };
  }
  const eventTime = parseTriggeredAt(triggeredAt);

  return db.$transaction(async (tx) => {
    if (webhookId) {
      const claim = await claimWebhookReceipt(tx, {
        webhookId,
        topic,
        shop: shopDomain,
      });
      if (claim.duplicate) {
        return { ok: true, duplicate: true };
      }
    }

    const shopRecord = await tx.shop.findUnique({
      where: { shop: shopDomain },
      select: {
        id: true,
        lastInstalledAt: true,
        lastUninstalledAt: true,
        uninstalledAt: true,
      },
    });

    if (!shopRecord) {
      await tx.session.deleteMany({ where: { shop: shopDomain } });
      await tx.webhookReceipt.deleteMany({ where: { shop: shopDomain } });
      return { ok: true, duplicate: false, redacted: false, reason: "shop_missing" };
    }

    // Guard 1: redact triggered strictly before the latest install.
    if (
      eventTime !== null &&
      shopRecord.lastInstalledAt.getTime() > eventTime.getTime()
    ) {
      return {
        ok: true,
        duplicate: false,
        redacted: false,
        reason: "reinstalled_after_redact",
      };
    }

    // Guard 2 (Option A / SEC-03): skip erasure only when uninstalledAt is cleared AND
    // a live reinstall (lastInstalledAt + offline Session.createdAt) occurred strictly after
    // the recorded lastUninstalledAt. Zero outbound calls during webhooks.
    // Residual trade-off: if app/uninstalled was dropped by Shopify AND the merchant
    // reinstalled within 48h, lastUninstalledAt is null so shop/redact erases the shop.
    if (
      shopRecord.uninstalledAt === null &&
      shopRecord.lastUninstalledAt !== null &&
      shopRecord.lastInstalledAt.getTime() >
        shopRecord.lastUninstalledAt.getTime()
    ) {
      const liveSession = await tx.session.findFirst({
        where: {
          shop: shopDomain,
          isOnline: false,
          createdAt: { gt: shopRecord.lastUninstalledAt },
        },
        select: { id: true },
      });
      if (liveSession) {
        return {
          ok: true,
          duplicate: false,
          redacted: false,
          reason: "reinstalled_after_uninstall",
        };
      }
    }

    await tx.session.deleteMany({ where: { shop: shopDomain } });
    await tx.rule.deleteMany({ where: { shopId: shopRecord.id } });
    await tx.webhookReceipt.deleteMany({ where: { shop: shopDomain } });
    await tx.shop.delete({ where: { id: shopRecord.id } });

    return { ok: true, duplicate: false, redacted: true };
  });
}

export async function handleCustomerCompliance({
  shop,
  webhookId,
  topic = "CUSTOMERS_DATA_REQUEST",
  db = defaultDb,
} = {}) {
  // RuleFence stores no buyer personal data. Optionally deduplicate by webhookId
  // metadata only without reading, logging, or persisting buyer payload fields.
  const shopDomain = shop ? normalizeShopDomain(shop) : null;
  if (webhookId && shopDomain) {
    return db.$transaction(async (tx) => {
      const claim = await claimWebhookReceipt(tx, {
        webhookId,
        topic,
        shop: shopDomain,
      });
      return { ok: true, acknowledged: true, duplicate: claim.duplicate };
    });
  }
  return { ok: true, acknowledged: true, duplicate: false };
}
