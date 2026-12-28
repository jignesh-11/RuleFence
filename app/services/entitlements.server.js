export const MAX_TOTAL_RULES_PER_SHOP = 50;

export const PLAN_ENTITLEMENTS = Object.freeze({
  free: Object.freeze({
    tier: "free",
    label: "Free",
    billingStatus: "active",
    maxActiveOrderSubtotalRules: 1,
    maxTotalRules: MAX_TOTAL_RULES_PER_SHOP,
    allowQuantityRules: false,
    allowCasePackRules: false,
  }),
  starter: Object.freeze({
    tier: "starter",
    label: "Starter",
    billingStatus: "billing_integration_upcoming",
    maxActiveOrderSubtotalRules: 10,
    maxTotalRules: MAX_TOTAL_RULES_PER_SHOP,
    allowQuantityRules: true,
    allowCasePackRules: true,
  }),
  pro: Object.freeze({
    tier: "pro",
    label: "Pro",
    billingStatus: "billing_integration_upcoming",
    maxActiveOrderSubtotalRules: MAX_TOTAL_RULES_PER_SHOP,
    maxTotalRules: MAX_TOTAL_RULES_PER_SHOP,
    allowQuantityRules: true,
    allowCasePackRules: true,
  }),
});

export function getPlanEntitlements(planTier) {
  if (typeof planTier === "string" && Object.hasOwn(PLAN_ENTITLEMENTS, planTier)) {
    return PLAN_ENTITLEMENTS[planTier];
  }
  return PLAN_ENTITLEMENTS.free;
}

export function assertCanSaveRule({
  planTier,
  ruleType,
  targetEnabled,
  activeOrderSubtotalCountExcludingSelf,
  totalRuleCount,
  isCreate,
}) {
  const entitlements = getPlanEntitlements(planTier);

  if (ruleType === "quantity_min_max" && !entitlements.allowQuantityRules) {
    return {
      ok: false,
      code: "PLAN_FEATURE_LOCKED",
      status: 403,
      message: `Quantity Limit Rules are not included on the ${entitlements.label} plan.`,
    };
  }

  if (ruleType === "case_pack_multiple" && !entitlements.allowCasePackRules) {
    return {
      ok: false,
      code: "PLAN_FEATURE_LOCKED",
      status: 403,
      message: `Case-Pack Multiple Rules are not included on the ${entitlements.label} plan.`,
    };
  }

  if (
    ruleType !== "order_min_max_subtotal" &&
    ruleType !== "quantity_min_max" &&
    ruleType !== "case_pack_multiple"
  ) {
    return {
      ok: false,
      code: "INVALID_RULE_TYPE",
      status: 400,
      message: "Unsupported rule type.",
    };
  }

  if (isCreate && totalRuleCount >= entitlements.maxTotalRules) {
    return {
      ok: false,
      code: "TOTAL_RULE_CAP_REACHED",
      status: 403,
      message: `Maximum limit of ${entitlements.maxTotalRules} total rules (including disabled drafts) reached for this shop.`,
    };
  }

  if (
    ruleType === "order_min_max_subtotal" &&
    targetEnabled &&
    activeOrderSubtotalCountExcludingSelf >= entitlements.maxActiveOrderSubtotalRules
  ) {
    return {
      ok: false,
      code: "PLAN_ACTIVE_RULE_LIMIT_REACHED",
      status: 403,
      message: `The ${entitlements.label} plan allows up to ${entitlements.maxActiveOrderSubtotalRules} active Order Subtotal Rule${entitlements.maxActiveOrderSubtotalRules === 1 ? "" : "s"}. Disable an active rule or save this rule as a draft.`,
    };
  }

  return { ok: true, entitlements };
}

export function assertCanRetrySync({
  planTier,
  activeOrderSubtotalCount,
  activeDeferredRuleCount = 0,
}) {
  const entitlements = getPlanEntitlements(planTier);

  if (activeOrderSubtotalCount > entitlements.maxActiveOrderSubtotalRules) {
    return {
      ok: false,
      code: "PLAN_OVER_ENTITLEMENT",
      status: 403,
      message: `Your ${entitlements.label} plan allows at most ${entitlements.maxActiveOrderSubtotalRules} active Order Subtotal Rule${entitlements.maxActiveOrderSubtotalRules === 1 ? "" : "s"}, but ${activeOrderSubtotalCount} are currently active. Disable extra active rules before retrying sync.`,
    };
  }

  if (
    activeDeferredRuleCount > 0 &&
    (!entitlements.allowQuantityRules || !entitlements.allowCasePackRules)
  ) {
    return {
      ok: false,
      code: "PLAN_OVER_ENTITLEMENT",
      status: 403,
      message: `Active rules exceed the features allowed on the ${entitlements.label} plan. Disable unsupported active rules before retrying sync.`,
    };
  }

  return { ok: true, entitlements };
}
