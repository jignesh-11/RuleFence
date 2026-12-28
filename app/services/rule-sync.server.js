import { assertCanRetrySync } from "./entitlements.server.js";

export const FUNCTION_HANDLE = "rulefence-validator";
export const METAFIELD_NAMESPACE = "$app:rulefence";
export const METAFIELD_KEY = "config";
export const METAFIELD_SCHEMA_VERSION = 1;
export const MAX_PAYLOAD_BYTES = 9_500;
export const GRAPHQL_TIMEOUT_MS = 8_000;

const MAX_VALIDATION_PAGES = 10;

const VALIDATIONS_QUERY = `#graphql
  query RuleFenceValidations($after: String) {
    validations(first: 25, after: $after) {
      nodes {
        id
        enabled
        blockOnFailure
        shopifyFunction {
          handle
        }
        metafield(namespace: "${METAFIELD_NAMESPACE}", key: "${METAFIELD_KEY}") {
          compareDigest
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

const VALIDATION_CREATE_MUTATION = `#graphql
  mutation RuleFenceValidationCreate($validation: ValidationCreateInput!) {
    validationCreate(validation: $validation) {
      validation {
        id
        enabled
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const VALIDATION_UPDATE_MUTATION = `#graphql
  mutation RuleFenceValidationUpdate($id: ID!, $validation: ValidationUpdateInput!) {
    validationUpdate(id: $id, validation: $validation) {
      validation {
        id
        enabled
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const METAFIELDS_SET_MUTATION = `#graphql
  mutation RuleFenceMetafieldsSet($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      metafields {
        id
        namespace
        key
        compareDigest
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

const SHOP_CURRENCY_QUERY = `#graphql
  query RuleFenceShopCurrency {
    shop {
      currencyCode
    }
  }
`;

const inFlightSyncs = new Map();

export function compileActiveRulesPayload(rules, currencyCode = "USD") {
  const normalizedCurrency =
    typeof currencyCode === "string" && currencyCode.trim()
      ? currencyCode.trim().toUpperCase()
      : "USD";

  const activeSubtotalRules = (Array.isArray(rules) ? rules : [])
    .filter(
      (rule) =>
        rule &&
        rule.enabled === true &&
        rule.type === "order_min_max_subtotal",
    )
    .slice()
    .sort((a, b) => {
      const priorityDiff = (a.priority ?? 0) - (b.priority ?? 0);
      if (priorityDiff !== 0) {
        return priorityDiff;
      }
      return (a.compactKey ?? 0) - (b.compactKey ?? 0);
    });

  const compiledRules = activeSubtotalRules.map((rule) => {
    const entry = {
      k: rule.compactKey,
      t: "s",
      p: rule.priority ?? 0,
    };
    if (rule.minAmountMinor !== null && rule.minAmountMinor !== undefined) {
      entry.mn = rule.minAmountMinor;
    }
    if (rule.maxAmountMinor !== null && rule.maxAmountMinor !== undefined) {
      entry.mx = rule.maxAmountMinor;
    }
    if (rule.customMessage) {
      entry.m = rule.customMessage;
    }
    return entry;
  });

  const payload = {
    v: METAFIELD_SCHEMA_VERSION,
    c: normalizedCurrency,
    r: compiledRules,
  };
  const json = JSON.stringify(payload);
  const byteLength = Buffer.byteLength(json, "utf8");
  return { payload, json, byteLength };
}

export function measureCompiledPayloadBytes(rules, currencyCode = "USD") {
  const { byteLength } = compileActiveRulesPayload(rules, currencyCode);
  return {
    byteLength,
    maxBytes: MAX_PAYLOAD_BYTES,
    exceedsLimit: byteLength >= MAX_PAYLOAD_BYTES,
  };
}

export function scrubSyncError(error) {
  const raw =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : "Shopify sync failed.";
  const lower = raw.toLowerCase();
  if (lower.includes("timeout") || lower.includes("abort")) {
    return "Shopify API request timed out. Retry sync shortly.";
  }
  if (lower.includes("digest") || lower.includes("compare")) {
    return "Concurrent configuration update detected in Shopify. Retry sync.";
  }
  if (lower.includes("throttle") || lower.includes("rate limit") || lower.includes("429")) {
    return "Shopify API rate limit reached. Retry sync shortly.";
  }
  if (lower.includes("not_found") || lower.includes("not found")) {
    return "Validation resource was not found in Shopify. Retry sync to reconcile.";
  }
  if (lower.includes("network") || lower.includes("fetch failed") || lower.includes("econn")) {
    return "Temporary network error communicating with Shopify. Retry sync.";
  }
  if (lower.includes("graphql") || lower.includes("usererror")) {
    return "Shopify rejected the validation configuration update. Retry sync.";
  }
  return "Temporary Shopify sync error. Retry sync shortly.";
}

async function runGraphql(admin, query, variables) {
  const options = {
    signal: AbortSignal.timeout(GRAPHQL_TIMEOUT_MS),
  };
  if (variables !== undefined) {
    options.variables = variables;
  }
  const response = await admin.graphql(query, options);
  const json = await response.json();
  if (Array.isArray(json?.errors) && json.errors.length > 0) {
    const err = new Error("GraphQL top-level error returned by Shopify.");
    err.kind = "graphql_errors";
    throw err;
  }
  return json?.data ?? null;
}

function isDigestMismatchError(userErrors) {
  return userErrors.some((err) => {
    const code = String(err?.code ?? "").toUpperCase();
    const message = String(err?.message ?? "").toLowerCase();
    return (
      code.includes("DIGEST") ||
      code.includes("CONFLICT") ||
      message.includes("digest") ||
      message.includes("compare")
    );
  });
}

function isNotFoundError(userErrors) {
  return userErrors.some((err) => {
    const code = String(err?.code ?? "").toUpperCase();
    const message = String(err?.message ?? "").toLowerCase();
    return code.includes("NOT_FOUND") || message.includes("not found");
  });
}

async function findOwnedValidation(admin) {
  let after = null;
  for (let page = 0; page < MAX_VALIDATION_PAGES; page += 1) {
    const data = await runGraphql(
      admin,
      VALIDATIONS_QUERY,
      after ? { after } : undefined,
    );
    const nodes = data?.validations?.nodes;
    if (Array.isArray(nodes)) {
      const match = nodes.find(
        (node) => node?.shopifyFunction?.handle === FUNCTION_HANDLE,
      );
      if (match) {
        return match;
      }
    }
    const pageInfo = data?.validations?.pageInfo;
    if (!pageInfo?.hasNextPage || !pageInfo?.endCursor) {
      break;
    }
    after = pageInfo.endCursor;
  }
  return null;
}

async function ensureValidationResource(admin, hasActiveRules) {
  const existing = await findOwnedValidation(admin);
  if (existing?.id) {
    const needsEnable = hasActiveRules && existing.enabled === false;
    const needsFailOpen = existing.blockOnFailure === true;
    if (needsEnable || needsFailOpen) {
      const updateInput = { blockOnFailure: false };
      if (needsEnable) {
        updateInput.enable = true;
      }
      const updateData = await runGraphql(admin, VALIDATION_UPDATE_MUTATION, {
        id: existing.id,
        validation: updateInput,
      });
      const userErrors = updateData?.validationUpdate?.userErrors ?? [];
      if (userErrors.length > 0) {
        const err = new Error("validationUpdate userError");
        err.kind = "user_errors";
        throw err;
      }
    }
    return {
      validationId: existing.id,
      liveDigest: existing.metafield?.compareDigest ?? null,
      skipped: false,
    };
  }

  // Avoid creating an enabled Validation Resource when no active rules exist yet.
  if (!hasActiveRules) {
    return {
      validationId: null,
      liveDigest: null,
      skipped: true,
    };
  }

  const createData = await runGraphql(admin, VALIDATION_CREATE_MUTATION, {
    validation: {
      functionHandle: FUNCTION_HANDLE,
      title: "RuleFence Validation",
      enable: true,
      blockOnFailure: false,
    },
  });
  const userErrors = createData?.validationCreate?.userErrors ?? [];
  if (userErrors.length > 0) {
    const err = new Error("validationCreate userError");
    err.kind = "user_errors";
    throw err;
  }
  const createdId = createData?.validationCreate?.validation?.id;
  if (!createdId) {
    throw new Error("Shopify did not return a Validation Resource ID.");
  }
  return {
    validationId: createdId,
    liveDigest: null,
    skipped: false,
  };
}

async function writeRuleMetafield(admin, validationId, json, compareDigest) {
  const input = {
    ownerId: validationId,
    namespace: METAFIELD_NAMESPACE,
    key: METAFIELD_KEY,
    type: "json",
    value: json,
  };
  if (compareDigest) {
    input.compareDigest = compareDigest;
  }

  const data = await runGraphql(admin, METAFIELDS_SET_MUTATION, {
    metafields: [input],
  });
  const userErrors = data?.metafieldsSet?.userErrors ?? [];
  return {
    userErrors,
    metafield: data?.metafieldsSet?.metafields?.[0] ?? null,
  };
}

async function performSync({ shopId, admin, db }) {
  const shop = await db.shop.findUnique({
    where: { id: shopId },
    select: {
      id: true,
      planTier: true,
      currencyCode: true,
      validationId: true,
      metafieldDigest: true,
    },
  });

  if (!shop) {
    return { ok: false, status: "shop_not_found", error: "Shop not found." };
  }

  const rules = await db.rule.findMany({
    where: { shopId: shop.id },
    select: {
      id: true,
      compactKey: true,
      type: true,
      enabled: true,
      priority: true,
      minAmountMinor: true,
      maxAmountMinor: true,
      customMessage: true,
    },
  });

  const activeOrderSubtotalCount = rules.filter(
    (r) => r.enabled && r.type === "order_min_max_subtotal",
  ).length;
  const activeDeferredRuleCount = rules.filter(
    (r) => r.enabled && r.type !== "order_min_max_subtotal",
  ).length;

  const entitlementCheck = assertCanRetrySync({
    planTier: shop.planTier,
    activeOrderSubtotalCount,
    activeDeferredRuleCount,
  });
  if (!entitlementCheck.ok) {
    return {
      ok: false,
      status: "over_entitlement",
      code: entitlementCheck.code,
      error: entitlementCheck.message,
    };
  }

  const { payload, json, byteLength } = compileActiveRulesPayload(
    rules,
    shop.currencyCode,
  );
  if (byteLength >= MAX_PAYLOAD_BYTES) {
    return {
      ok: false,
      status: "payload_too_large",
      code: "PAYLOAD_TOO_LARGE",
      byteLength,
      error: `Compiled rule payload is ${byteLength} UTF-8 bytes, which exceeds the ${MAX_PAYLOAD_BYTES}-byte limit.`,
    };
  }

  try {
    const hasActiveRules = payload.r.length > 0;
    let { validationId, liveDigest, skipped } = await ensureValidationResource(
      admin,
      hasActiveRules,
    );

    if (skipped) {
      await db.shop.update({
        where: { id: shop.id },
        data: {
          validationId: null,
          metafieldDigest: null,
          syncStatus: "synced",
          syncError: null,
        },
      });
      return {
        ok: true,
        syncStatus: "synced",
        validationId: null,
        byteLength,
      };
    }

    // Use Shopify's live compareDigest directly (never fall back to a stale cached
    // digest when Shopify explicitly returned metafield: null).
    let writeResult = await writeRuleMetafield(
      admin,
      validationId,
      json,
      liveDigest,
    );

    if (writeResult.userErrors.length > 0) {
      if (isNotFoundError(writeResult.userErrors)) {
        const reconciled = await ensureValidationResource(admin, hasActiveRules);
        if (reconciled.skipped) {
          await db.shop.update({
            where: { id: shop.id },
            data: {
              validationId: null,
              metafieldDigest: null,
              syncStatus: "synced",
              syncError: null,
            },
          });
          return {
            ok: true,
            syncStatus: "synced",
            validationId: null,
            byteLength,
          };
        }
        validationId = reconciled.validationId;
        writeResult = await writeRuleMetafield(
          admin,
          validationId,
          json,
          reconciled.liveDigest,
        );
      } else if (isDigestMismatchError(writeResult.userErrors)) {
        const refreshed = await findOwnedValidation(admin);
        const retryDigest = refreshed?.metafield?.compareDigest ?? null;
        writeResult = await writeRuleMetafield(
          admin,
          validationId,
          json,
          retryDigest,
        );
      }
    }

    if (writeResult.userErrors.length > 0) {
      const err = new Error("metafieldsSet userError");
      err.kind = "user_errors";
      throw err;
    }

    const nextDigest = writeResult.metafield?.compareDigest ?? null;

    await db.shop.update({
      where: { id: shop.id },
      data: {
        validationId,
        metafieldDigest: nextDigest,
        syncStatus: "synced",
        syncError: null,
      },
    });

    return {
      ok: true,
      syncStatus: "synced",
      validationId,
      byteLength,
    };
  } catch (error) {
    const safeError = scrubSyncError(error);
    await db.shop.update({
      where: { id: shop.id },
      data: {
        syncStatus: "out_of_sync",
        syncError: safeError,
      },
    });

    return {
      ok: false,
      syncStatus: "out_of_sync",
      error: safeError,
      byteLength,
    };
  }
}

export async function syncShopRules({ shopId, admin, db }) {
  const previous = inFlightSyncs.get(shopId) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(() => performSync({ shopId, admin, db }));
  inFlightSyncs.set(shopId, next);
  try {
    return await next;
  } finally {
    if (inFlightSyncs.get(shopId) === next) {
      inFlightSyncs.delete(shopId);
    }
  }
}

export async function queryShopCurrency(admin) {
  try {
    const data = await runGraphql(admin, SHOP_CURRENCY_QUERY);
    const code = data?.shop?.currencyCode;
    if (typeof code === "string" && /^[A-Z]{3}$/.test(code.trim().toUpperCase())) {
      return code.trim().toUpperCase();
    }
  } catch {
    // Non-fatal during install recovery; keep default currency code.
  }
  return null;
}
