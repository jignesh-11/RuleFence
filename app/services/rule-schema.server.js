import { formatMinorUnits, getCurrencyExponent } from "../lib/currency.js";

export { formatMinorUnits, getCurrencyExponent };

export const SUPPORTED_RULE_TYPES = [
  "order_min_max_subtotal",
  "quantity_min_max",
  "case_pack_multiple",
];

export const BOOTSTRAP_RULE_TYPE = "order_min_max_subtotal";
export const MAX_INT4 = 2_147_483_647;
export const MAX_PRIORITY = 10_000;
export const MAX_RULE_NAME_LENGTH = 100;
export const MAX_CUSTOM_MESSAGE_BYTES = 250;
export const ALLOWED_TEMPLATE_TOKENS = ["min", "max", "current"];

export const DEFAULT_MIN_MESSAGE =
  "Order subtotal must be at least {{min}}. Your current subtotal is {{current}}.";
export const DEFAULT_MAX_MESSAGE =
  "Order subtotal must be at most {{max}}. Your current subtotal is {{current}}.";

export const SHOP_DOMAIN_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/;

export function isValidShopDomain(value) {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim().toLowerCase();
  return SHOP_DOMAIN_PATTERN.test(trimmed);
}

export function normalizeShopDomain(value) {
  if (!isValidShopDomain(value)) {
    return null;
  }
  return value.trim().toLowerCase();
}

export function stripControlAndBidiChars(input) {
  if (typeof input !== "string") {
    return "";
  }
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    // Strip ASCII C0 (0x00-0x1F), DEL + C1 (0x7F-0x9F), and BiDi controls (0x202A-0x202E, 0x2066-0x2069).
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      continue;
    }
    out += input[i];
  }
  return out;
}

export function parseDecimalToMinorUnits(rawValue, currencyCode = "USD") {
  if (rawValue === null || rawValue === undefined) {
    return { ok: true, value: null };
  }
  const str = typeof rawValue === "number" ? String(rawValue) : String(rawValue);
  const trimmed = str.trim();
  if (trimmed === "") {
    return { ok: true, value: null };
  }
  if (trimmed.startsWith("-")) {
    return { ok: false, error: "Amount must be non-negative." };
  }
  const exponent = getCurrencyExponent(currencyCode);
  let dotIndex = -1;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed.charCodeAt(i);
    if (ch === 46) {
      if (dotIndex !== -1) {
        return { ok: false, error: "Amount must be a valid decimal number." };
      }
      dotIndex = i;
    } else if (ch < 48 || ch > 57) {
      return { ok: false, error: "Amount must contain digits only." };
    }
  }

  const wholePart = dotIndex === -1 ? trimmed : trimmed.slice(0, dotIndex);
  const fracPart = dotIndex === -1 ? "" : trimmed.slice(dotIndex + 1);
  if (wholePart.length === 0 && fracPart.length === 0) {
    return { ok: false, error: "Amount must be a valid decimal number." };
  }
  if (fracPart.length > exponent) {
    return {
      ok: false,
      error: `Amount supports at most ${exponent} decimal place${exponent === 1 ? "" : "s"} for ${currencyCode.toUpperCase()}.`,
    };
  }

  const paddedFrac = fracPart.padEnd(exponent, "0");
  const combined = (wholePart || "0") + paddedFrac;
  const parsed = BigInt(combined);
  if (parsed > BigInt(MAX_INT4)) {
    return {
      ok: false,
      error: "Amount exceeds the maximum supported value.",
    };
  }
  return { ok: true, value: Number(parsed) };
}

export function parseMinorUnitsInteger(rawValue) {
  if (rawValue === null || rawValue === undefined || rawValue === "") {
    return { ok: true, value: null };
  }
  if (typeof rawValue === "number") {
    if (!Number.isInteger(rawValue) || rawValue < 0 || rawValue > MAX_INT4) {
      return {
        ok: false,
        error: "Minor-unit amount must be a non-negative integer within bounds.",
      };
    }
    return { ok: true, value: rawValue };
  }
  const trimmed = String(rawValue).trim();
  if (trimmed === "") {
    return { ok: true, value: null };
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed.charCodeAt(i);
    if (ch < 48 || ch > 57) {
      return {
        ok: false,
        error: "Minor-unit amount must be a non-negative integer.",
      };
    }
  }
  const parsed = BigInt(trimmed);
  if (parsed > BigInt(MAX_INT4)) {
    return {
      ok: false,
      error: "Amount exceeds the maximum supported value.",
    };
  }
  return { ok: true, value: Number(parsed) };
}

export function validateCustomMessage(rawMessage, { hasMin, hasMax }) {
  if (rawMessage === null || rawMessage === undefined) {
    return { ok: true, value: null };
  }
  const cleaned = stripControlAndBidiChars(String(rawMessage)).trim();
  if (cleaned === "") {
    return { ok: true, value: null };
  }
  const byteLength = Buffer.byteLength(cleaned, "utf8");
  if (byteLength > MAX_CUSTOM_MESSAGE_BYTES) {
    return {
      ok: false,
      error: `Custom error message must be ${MAX_CUSTOM_MESSAGE_BYTES} UTF-8 bytes or fewer (currently ${byteLength}).`,
    };
  }

  let index = 0;
  while (index < cleaned.length) {
    const openAt = cleaned.indexOf("{{", index);
    const closeBeforeOpen = cleaned.indexOf("}}", index);

    if (closeBeforeOpen !== -1 && (openAt === -1 || closeBeforeOpen < openAt)) {
      return {
        ok: false,
        error: "Custom error message contains an unmatched '}}' token delimiter.",
      };
    }
    if (openAt === -1) {
      break;
    }
    const closeAt = cleaned.indexOf("}}", openAt + 2);
    if (closeAt === -1) {
      return {
        ok: false,
        error: "Custom error message contains an unclosed '{{' token delimiter.",
      };
    }
    const token = cleaned.slice(openAt + 2, closeAt);
    if (token.includes("{") || token.includes("}")) {
      return {
        ok: false,
        error: "Custom error message contains a malformed template token.",
      };
    }
    if (!ALLOWED_TEMPLATE_TOKENS.includes(token)) {
      return {
        ok: false,
        error: `Unsupported template token '{{${token}}}'. Allowed tokens: {{min}}, {{max}}, {{current}}.`,
      };
    }
    if (token === "min" && !hasMin) {
      return {
        ok: false,
        error: "Cannot use {{min}} when no minimum subtotal is set.",
      };
    }
    if (token === "max" && !hasMax) {
      return {
        ok: false,
        error: "Cannot use {{max}} when no maximum subtotal is set.",
      };
    }
    index = closeAt + 2;
  }

  return { ok: true, value: cleaned };
}

export function parseEnabledFlag(raw) {
  if (raw === undefined || raw === null) {
    return { ok: true, value: false };
  }
  if (typeof raw === "boolean") {
    return { ok: true, value: raw };
  }
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === "true" || normalized === "on" || normalized === "1") {
    return { ok: true, value: true };
  }
  if (normalized === "false" || normalized === "off" || normalized === "0") {
    return { ok: true, value: false };
  }
  return { ok: false, error: "Enabled must be a boolean value." };
}

function parsePriority(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return { ok: true, value: 0 };
  }
  const trimmed = String(raw).trim();
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed.charCodeAt(i);
    if (ch < 48 || ch > 57) {
      return { ok: false, error: "Priority must be a non-negative integer." };
    }
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_PRIORITY) {
    return {
      ok: false,
      error: `Priority must be between 0 and ${MAX_PRIORITY}.`,
    };
  }
  return { ok: true, value: parsed };
}

export function validateRuleInput(rawInput, { currencyCode = "USD" } = {}) {
  const fieldErrors = {};
  const input = rawInput && typeof rawInput === "object" ? rawInput : {};

  // Explicit allowlist: ignore shop, shopId, planTier, syncStatus, validationId, metafieldDigest, compactKey.
  const rawType =
    input.type === undefined || input.type === null || input.type === ""
      ? BOOTSTRAP_RULE_TYPE
      : String(input.type).trim();

  if (!SUPPORTED_RULE_TYPES.includes(rawType)) {
    fieldErrors.type = "Unsupported rule type.";
  }

  const rawScopeType =
    input.scopeType === undefined ||
    input.scopeType === null ||
    input.scopeType === ""
      ? "all"
      : String(input.scopeType).trim();

  if (rawScopeType !== "all") {
    fieldErrors.scopeType =
      "Product and variant scoping is not available yet. Use store-wide scope ('all').";
  }

  const cleanedName = stripControlAndBidiChars(
    input.name === undefined || input.name === null ? "" : String(input.name),
  ).trim();

  if (cleanedName === "") {
    fieldErrors.name = "Rule name is required.";
  } else if (cleanedName.length > MAX_RULE_NAME_LENGTH) {
    fieldErrors.name = `Rule name must be ${MAX_RULE_NAME_LENGTH} characters or fewer.`;
  }

  const enabledResult = parseEnabledFlag(input.enabled);
  if (!enabledResult.ok) {
    fieldErrors.enabled = enabledResult.error;
  }

  const priorityResult = parsePriority(input.priority);
  if (!priorityResult.ok) {
    fieldErrors.priority = priorityResult.error;
  }

  const minResult = Object.hasOwn(input, "minAmountMinor")
    ? parseMinorUnitsInteger(input.minAmountMinor)
    : parseDecimalToMinorUnits(input.minAmount, currencyCode);

  if (!minResult.ok) {
    fieldErrors.minAmount = minResult.error;
  }

  const maxResult = Object.hasOwn(input, "maxAmountMinor")
    ? parseMinorUnitsInteger(input.maxAmountMinor)
    : parseDecimalToMinorUnits(input.maxAmount, currencyCode);

  if (!maxResult.ok) {
    fieldErrors.maxAmount = maxResult.error;
  }

  const minAmountMinor = minResult.ok ? minResult.value : null;
  const maxAmountMinor = maxResult.ok ? maxResult.value : null;

  if (minResult.ok && maxResult.ok) {
    if (minAmountMinor === null && maxAmountMinor === null) {
      fieldErrors.minAmount =
        "Provide at least a minimum subtotal or a maximum subtotal.";
    } else if (
      minAmountMinor !== null &&
      maxAmountMinor !== null &&
      maxAmountMinor < minAmountMinor
    ) {
      fieldErrors.maxAmount =
        "Maximum subtotal must be greater than or equal to minimum subtotal.";
    }
  }

  const messageResult = validateCustomMessage(input.customMessage, {
    hasMin: minAmountMinor !== null,
    hasMax: maxAmountMinor !== null,
  });
  if (!messageResult.ok) {
    fieldErrors.customMessage = messageResult.error;
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      fieldErrors,
      error: Object.values(fieldErrors)[0],
    };
  }

  return {
    ok: true,
    value: {
      name: cleanedName,
      type: rawType,
      scopeType: "all",
      enabled: enabledResult.value,
      priority: priorityResult.value,
      minAmountMinor,
      maxAmountMinor,
      customMessage: messageResult.value,
    },
  };
}
