import {
  assertCanRetrySync,
  assertCanSaveRule,
  getPlanEntitlements,
  MAX_TOTAL_RULES_PER_SHOP,
} from "./entitlements.server.js";
import {
  BOOTSTRAP_RULE_TYPE,
  parseEnabledFlag,
  validateRuleInput,
} from "./rule-schema.server.js";
import {
  MAX_PAYLOAD_BYTES,
  measureCompiledPayloadBytes,
  syncShopRules,
} from "./rule-sync.server.js";

export const DEFAULT_PAGE_SIZE = 20;
const MAX_BUSY_RETRIES = 3;

function isTransientDbLockError(error) {
  if (!error || typeof error !== "object") {
    return false;
  }
  if (error.code === "P2034") {
    return true;
  }
  const msg = typeof error.message === "string" ? error.message.toLowerCase() : "";
  return msg.includes("sqlite_busy") || msg.includes("database is locked");
}

async function runTransactionWithRetry(db, fn) {
  let attempt = 0;
  for (;;) {
    try {
      return await db.$transaction(fn);
    } catch (error) {
      if (!isTransientDbLockError(error) || attempt >= MAX_BUSY_RETRIES) {
        throw error;
      }
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, 25 * attempt));
    }
  }
}

export class ServiceError extends Error {
  constructor(message, { code = "BAD_REQUEST", status = 400, fieldErrors = {} } = {}) {
    super(message);
    this.name = "ServiceError";
    this.code = code;
    this.status = status;
    this.fieldErrors = fieldErrors;
  }
}

const RULE_PUBLIC_SELECT = {
  id: true,
  compactKey: true,
  name: true,
  type: true,
  enabled: true,
  priority: true,
  minAmountMinor: true,
  maxAmountMinor: true,
  scopeType: true,
  customMessage: true,
  createdAt: true,
  updatedAt: true,
};

const RULE_SYNC_SELECT = {
  id: true,
  compactKey: true,
  type: true,
  enabled: true,
  priority: true,
  minAmountMinor: true,
  maxAmountMinor: true,
  customMessage: true,
};

async function acquireShopLock(tx, shopId) {
  // Portable write-lock on the Shop row: serializes concurrent rule mutations,
  // active count checks, nextRuleKey increments, and byte-ceiling checks under
  // both SQLite and PostgreSQL READ COMMITTED.
  return tx.shop.update({
    where: { id: shopId },
    data: { updatedAt: new Date() },
    select: {
      id: true,
      shop: true,
      planTier: true,
      currencyCode: true,
      nextRuleKey: true,
    },
  });
}

async function resolveShopByDomain(db, shopDomain) {
  const shop = await db.shop.findUnique({
    where: { shop: shopDomain },
    select: {
      id: true,
      shop: true,
      planTier: true,
      currencyCode: true,
      syncStatus: true,
      syncError: true,
      validationId: true,
      nextRuleKey: true,
    },
  });
  if (!shop) {
    throw new ServiceError("Shop record not initialized. Please reload the app.", {
      code: "SHOP_NOT_FOUND",
      status: 404,
    });
  }
  return shop;
}

export async function getShopOverview({
  db,
  shopDomain,
  page = 1,
  pageSize = DEFAULT_PAGE_SIZE,
}) {
  const safePage =
    Number.isInteger(page) && page >= 1 ? page : 1;
  const safePageSize =
    Number.isInteger(pageSize) && pageSize >= 1 && pageSize <= 50
      ? pageSize
      : DEFAULT_PAGE_SIZE;

  const shop = await db.shop.findUnique({
    where: { shop: shopDomain },
    select: {
      id: true,
      planTier: true,
      currencyCode: true,
      previousCurrencyCode: true,
      currencyChangedAt: true,
      syncStatus: true,
      syncError: true,
      validationId: true,
    },
  });

  if (!shop) {
    const entitlements = getPlanEntitlements("free");
    return {
      planTier: entitlements.tier,
      planLabel: entitlements.label,
      currencyCode: "USD",
      previousCurrencyCode: null,
      currencyChanged: false,
      syncStatus: "synced",
      syncError: null,
      hasValidation: false,
      rules: [],
      pagination: {
        page: 1,
        pageSize: safePageSize,
        totalCount: 0,
        totalPages: 1,
      },
      activeOrderSubtotalCount: 0,
      maxActiveOrderSubtotalRules: entitlements.maxActiveOrderSubtotalRules,
      maxTotalRules: MAX_TOTAL_RULES_PER_SHOP,
      payloadBytes: measureCompiledPayloadBytes([], "USD").byteLength,
      maxPayloadBytes: MAX_PAYLOAD_BYTES,
      canRetrySync: false,
      overEntitled: false,
      retryBlockReason: null,
    };
  }

  const entitlements = getPlanEntitlements(shop.planTier);
  const [totalCount, allForBudget] = await Promise.all([
    db.rule.count({ where: { shopId: shop.id } }),
    db.rule.findMany({
      where: { shopId: shop.id, enabled: true },
      select: RULE_SYNC_SELECT,
    }),
  ]);

  const totalPages = Math.max(1, Math.ceil(totalCount / safePageSize));
  const clampedPage = Math.min(safePage, totalPages);

  const rules = await db.rule.findMany({
    where: { shopId: shop.id },
    orderBy: [{ priority: "asc" }, { compactKey: "asc" }],
    skip: (clampedPage - 1) * safePageSize,
    take: safePageSize,
    select: RULE_PUBLIC_SELECT,
  });

  const activeOrderSubtotalCount = allForBudget.filter(
    (r) => r.type === BOOTSTRAP_RULE_TYPE,
  ).length;
  const activeDeferredRuleCount = allForBudget.filter(
    (r) => r.type !== BOOTSTRAP_RULE_TYPE,
  ).length;

  const { byteLength } = measureCompiledPayloadBytes(
    allForBudget,
    shop.currencyCode,
  );
  const retryCheck = assertCanRetrySync({
    planTier: shop.planTier,
    activeOrderSubtotalCount,
    activeDeferredRuleCount,
  });

  return {
    planTier: entitlements.tier,
    planLabel: entitlements.label,
    currencyCode: shop.currencyCode,
    previousCurrencyCode: shop.previousCurrencyCode ?? null,
    currencyChanged: Boolean(
      shop.previousCurrencyCode && shop.currencyChangedAt,
    ),
    syncStatus: shop.syncStatus,
    syncError: shop.syncError,
    hasValidation: Boolean(shop.validationId),
    rules,
    pagination: {
      page: clampedPage,
      pageSize: safePageSize,
      totalCount,
      totalPages,
    },
    activeOrderSubtotalCount,
    maxActiveOrderSubtotalRules: entitlements.maxActiveOrderSubtotalRules,
    maxTotalRules: entitlements.maxTotalRules,
    payloadBytes: byteLength,
    maxPayloadBytes: MAX_PAYLOAD_BYTES,
    canRetrySync: retryCheck.ok,
    overEntitled: !retryCheck.ok,
    retryBlockReason: retryCheck.ok ? null : retryCheck.message,
  };
}

export async function getRuleById({ db, shopDomain, ruleId }) {
  if (typeof ruleId !== "string" || ruleId.trim() === "") {
    return null;
  }
  const shop = await db.shop.findUnique({
    where: { shop: shopDomain },
    select: {
      id: true,
      planTier: true,
      currencyCode: true,
      syncStatus: true,
      syncError: true,
    },
  });
  if (!shop) {
    return null;
  }
  const rule = await db.rule.findUnique({
    where: {
      id_shopId: {
        id: ruleId,
        shopId: shop.id,
      },
    },
    select: RULE_PUBLIC_SELECT,
  });
  if (!rule) {
    return null;
  }
  return {
    rule,
    currencyCode: shop.currencyCode,
    planTier: shop.planTier,
    syncStatus: shop.syncStatus,
    syncError: shop.syncError,
  };
}

function assertPayloadFitsBudget(rules, currencyCode) {
  const { byteLength, exceedsLimit } = measureCompiledPayloadBytes(
    rules,
    currencyCode,
  );
  if (exceedsLimit) {
    throw new ServiceError(
      `Saving this rule would produce a ${byteLength} UTF-8 byte configuration, which must stay under ${MAX_PAYLOAD_BYTES} bytes. Shorten a custom error message or disable another active rule.`,
      {
        code: "PAYLOAD_TOO_LARGE",
        status: 400,
        fieldErrors: {
          customMessage: `Rule configuration exceeds the ${MAX_PAYLOAD_BYTES}-byte limit (${byteLength} bytes).`,
        },
      },
    );
  }
}

export async function createRule({ db, shopDomain, rawInput, admin }) {
  const shopLookup = await resolveShopByDomain(db, shopDomain);

  const requestedType =
    rawInput?.type === undefined ||
    rawInput?.type === null ||
    rawInput?.type === ""
      ? BOOTSTRAP_RULE_TYPE
      : String(rawInput.type).trim();

  if (requestedType !== BOOTSTRAP_RULE_TYPE) {
    const parsedEnabled = parseEnabledFlag(rawInput?.enabled);
    const targetEnabled = parsedEnabled.ok ? parsedEnabled.value : false;
    await runTransactionWithRetry(db, async (tx) => {
      const lockedShop = await acquireShopLock(tx, shopLookup.id);
      const typeCheck = assertCanSaveRule({
        planTier: lockedShop.planTier,
        ruleType: requestedType,
        targetEnabled,
        activeOrderSubtotalCountExcludingSelf: 0,
        totalRuleCount: 0,
        isCreate: true,
      });
      throw new ServiceError(
        typeCheck.ok
          ? "This rule type is not available yet."
          : typeCheck.message,
        {
          code: typeCheck.ok ? "RULE_TYPE_NOT_SUPPORTED" : typeCheck.code,
          status: typeCheck.ok ? 400 : typeCheck.status,
        },
      );
    });
  }

  const validation = validateRuleInput(rawInput, {
    currencyCode: shopLookup.currencyCode,
  });
  if (!validation.ok) {
    throw new ServiceError(validation.error, {
      code: "VALIDATION_ERROR",
      status: 400,
      fieldErrors: validation.fieldErrors,
    });
  }
  const input = validation.value;

  const savedRule = await runTransactionWithRetry(db, async (tx) => {
    const lockedShop = await acquireShopLock(tx, shopLookup.id);
    const existingRules = await tx.rule.findMany({
      where: { shopId: lockedShop.id },
      select: RULE_SYNC_SELECT,
    });

    const activeOrderSubtotalCount = existingRules.filter(
      (r) => r.enabled && r.type === BOOTSTRAP_RULE_TYPE,
    ).length;

    const entitlement = assertCanSaveRule({
      planTier: lockedShop.planTier,
      ruleType: input.type,
      targetEnabled: input.enabled,
      activeOrderSubtotalCountExcludingSelf: activeOrderSubtotalCount,
      totalRuleCount: existingRules.length,
      isCreate: true,
    });
    if (!entitlement.ok) {
      throw new ServiceError(entitlement.message, {
        code: entitlement.code,
        status: entitlement.status,
      });
    }

    const compactKey = lockedShop.nextRuleKey;
    const candidateRules = [
      ...existingRules,
      {
        id: "candidate",
        compactKey,
        type: input.type,
        enabled: input.enabled,
        priority: input.priority,
        minAmountMinor: input.minAmountMinor,
        maxAmountMinor: input.maxAmountMinor,
        customMessage: input.customMessage,
      },
    ];
    assertPayloadFitsBudget(candidateRules, lockedShop.currencyCode);

    await tx.shop.update({
      where: { id: lockedShop.id },
      data: { nextRuleKey: compactKey + 1 },
    });

    return tx.rule.create({
      data: {
        shopId: lockedShop.id,
        compactKey,
        name: input.name,
        type: input.type,
        scopeType: "all",
        enabled: input.enabled,
        priority: input.priority,
        minAmountMinor: input.minAmountMinor,
        maxAmountMinor: input.maxAmountMinor,
        customMessage: input.customMessage,
      },
      select: RULE_PUBLIC_SELECT,
    });
  });

  const sync = await syncShopRules({
    shopId: shopLookup.id,
    admin,
    db,
  });

  return { rule: savedRule, sync };
}

export async function updateRule({ db, shopDomain, ruleId, rawInput, admin }) {
  const shopLookup = await resolveShopByDomain(db, shopDomain);

  const requestedType =
    rawInput?.type === undefined ||
    rawInput?.type === null ||
    rawInput?.type === ""
      ? BOOTSTRAP_RULE_TYPE
      : String(rawInput.type).trim();

  if (requestedType !== BOOTSTRAP_RULE_TYPE) {
    const parsedEnabled = parseEnabledFlag(rawInput?.enabled);
    const targetEnabled = parsedEnabled.ok ? parsedEnabled.value : false;
    await runTransactionWithRetry(db, async (tx) => {
      const lockedShop = await acquireShopLock(tx, shopLookup.id);
      const typeCheck = assertCanSaveRule({
        planTier: lockedShop.planTier,
        ruleType: requestedType,
        targetEnabled,
        activeOrderSubtotalCountExcludingSelf: 0,
        totalRuleCount: 0,
        isCreate: false,
      });
      throw new ServiceError(
        typeCheck.ok
          ? "This rule type is not available yet."
          : typeCheck.message,
        {
          code: typeCheck.ok ? "RULE_TYPE_NOT_SUPPORTED" : typeCheck.code,
          status: typeCheck.ok ? 400 : typeCheck.status,
        },
      );
    });
  }

  const validation = validateRuleInput(rawInput, {
    currencyCode: shopLookup.currencyCode,
  });
  if (!validation.ok) {
    throw new ServiceError(validation.error, {
      code: "VALIDATION_ERROR",
      status: 400,
      fieldErrors: validation.fieldErrors,
    });
  }
  const input = validation.value;

  const savedRule = await runTransactionWithRetry(db, async (tx) => {
    const lockedShop = await acquireShopLock(tx, shopLookup.id);
    const existing = await tx.rule.findUnique({
      where: {
        id_shopId: {
          id: ruleId,
          shopId: lockedShop.id,
        },
      },
      select: RULE_SYNC_SELECT,
    });
    if (!existing) {
      throw new ServiceError("Rule not found.", {
        code: "NOT_FOUND",
        status: 404,
      });
    }

    const otherRules = await tx.rule.findMany({
      where: {
        shopId: lockedShop.id,
        id: { not: existing.id },
      },
      select: RULE_SYNC_SELECT,
    });

    const activeOrderSubtotalCountExcludingSelf = otherRules.filter(
      (r) => r.enabled && r.type === BOOTSTRAP_RULE_TYPE,
    ).length;

    const entitlement = assertCanSaveRule({
      planTier: lockedShop.planTier,
      ruleType: input.type,
      targetEnabled: input.enabled,
      activeOrderSubtotalCountExcludingSelf,
      totalRuleCount: otherRules.length + 1,
      isCreate: false,
    });
    if (!entitlement.ok) {
      throw new ServiceError(entitlement.message, {
        code: entitlement.code,
        status: entitlement.status,
      });
    }

    const candidateRules = [
      ...otherRules,
      {
        id: existing.id,
        compactKey: existing.compactKey,
        type: input.type,
        enabled: input.enabled,
        priority: input.priority,
        minAmountMinor: input.minAmountMinor,
        maxAmountMinor: input.maxAmountMinor,
        customMessage: input.customMessage,
      },
    ];
    assertPayloadFitsBudget(candidateRules, lockedShop.currencyCode);

    return tx.rule.update({
      where: {
        id_shopId: {
          id: existing.id,
          shopId: lockedShop.id,
        },
      },
      data: {
        name: input.name,
        type: input.type,
        scopeType: "all",
        enabled: input.enabled,
        priority: input.priority,
        minAmountMinor: input.minAmountMinor,
        maxAmountMinor: input.maxAmountMinor,
        customMessage: input.customMessage,
      },
      select: RULE_PUBLIC_SELECT,
    });
  });

  const sync = await syncShopRules({
    shopId: shopLookup.id,
    admin,
    db,
  });

  return { rule: savedRule, sync };
}

export async function toggleRule({ db, shopDomain, ruleId, enabled, admin }) {
  const shopLookup = await resolveShopByDomain(db, shopDomain);
  const targetEnabled = Boolean(enabled);

  const savedRule = await runTransactionWithRetry(db, async (tx) => {
    const lockedShop = await acquireShopLock(tx, shopLookup.id);
    const existing = await tx.rule.findUnique({
      where: {
        id_shopId: {
          id: ruleId,
          shopId: lockedShop.id,
        },
      },
      select: RULE_SYNC_SELECT,
    });
    if (!existing) {
      throw new ServiceError("Rule not found.", {
        code: "NOT_FOUND",
        status: 404,
      });
    }

    const otherRules = await tx.rule.findMany({
      where: {
        shopId: lockedShop.id,
        id: { not: existing.id },
      },
      select: RULE_SYNC_SELECT,
    });

    const activeOrderSubtotalCountExcludingSelf = otherRules.filter(
      (r) => r.enabled && r.type === BOOTSTRAP_RULE_TYPE,
    ).length;

    const entitlement = assertCanSaveRule({
      planTier: lockedShop.planTier,
      ruleType: existing.type,
      targetEnabled,
      activeOrderSubtotalCountExcludingSelf,
      totalRuleCount: otherRules.length + 1,
      isCreate: false,
    });
    if (!entitlement.ok) {
      throw new ServiceError(entitlement.message, {
        code: entitlement.code,
        status: entitlement.status,
      });
    }

    const candidateRules = [
      ...otherRules,
      { ...existing, enabled: targetEnabled },
    ];
    assertPayloadFitsBudget(candidateRules, lockedShop.currencyCode);

    return tx.rule.update({
      where: {
        id_shopId: {
          id: existing.id,
          shopId: lockedShop.id,
        },
      },
      data: { enabled: targetEnabled },
      select: RULE_PUBLIC_SELECT,
    });
  });

  const sync = await syncShopRules({
    shopId: shopLookup.id,
    admin,
    db,
  });

  return { rule: savedRule, sync };
}

export async function deleteRule({ db, shopDomain, ruleId, admin }) {
  const shopLookup = await resolveShopByDomain(db, shopDomain);

  await runTransactionWithRetry(db, async (tx) => {
    const lockedShop = await acquireShopLock(tx, shopLookup.id);
    const existing = await tx.rule.findUnique({
      where: {
        id_shopId: {
          id: ruleId,
          shopId: lockedShop.id,
        },
      },
      select: { id: true },
    });
    if (!existing) {
      throw new ServiceError("Rule not found.", {
        code: "NOT_FOUND",
        status: 404,
      });
    }
    await tx.rule.delete({
      where: {
        id_shopId: {
          id: existing.id,
          shopId: lockedShop.id,
        },
      },
    });
  });

  const sync = await syncShopRules({
    shopId: shopLookup.id,
    admin,
    db,
  });

  return { deleted: true, sync };
}

export async function retryShopSync({ db, shopDomain, admin }) {
  const shopLookup = await resolveShopByDomain(db, shopDomain);

  await runTransactionWithRetry(db, async (tx) => {
    const lockedShop = await acquireShopLock(tx, shopLookup.id);
    const activeRules = await tx.rule.findMany({
      where: { shopId: lockedShop.id, enabled: true },
      select: { type: true },
    });
    const activeOrderSubtotalCount = activeRules.filter(
      (r) => r.type === BOOTSTRAP_RULE_TYPE,
    ).length;
    const activeDeferredRuleCount = activeRules.filter(
      (r) => r.type !== BOOTSTRAP_RULE_TYPE,
    ).length;

    const retryCheck = assertCanRetrySync({
      planTier: lockedShop.planTier,
      activeOrderSubtotalCount,
      activeDeferredRuleCount,
    });
    if (!retryCheck.ok) {
      throw new ServiceError(retryCheck.message, {
        code: retryCheck.code,
        status: retryCheck.status,
      });
    }
  });

  return syncShopRules({
    shopId: shopLookup.id,
    admin,
    db,
  });
}

export async function dismissCurrencyWarning({ db, shopDomain }) {
  const shopLookup = await resolveShopByDomain(db, shopDomain);
  await db.shop.update({
    where: { id: shopLookup.id },
    data: {
      previousCurrencyCode: null,
      currencyChangedAt: null,
    },
  });
  return { ok: true };
}
