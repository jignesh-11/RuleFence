const DEFAULT_MIN_MESSAGE =
  "Order subtotal must be at least {{min}}. Your current subtotal is {{current}}.";
const DEFAULT_MAX_MESSAGE =
  "Order subtotal must be at most {{max}}. Your current subtotal is {{current}}.";

const MAX_DECIMAL_DIGITS = 30;
const MAX_RATE_SCALE = 18;
const MAX_MINOR_VALUE = BigInt("9999999999999999");

export function getCurrencyExponent(currencyCode) {
  const code =
    typeof currencyCode === "string" ? currencyCode.trim().toUpperCase() : "";
  switch (code) {
    case "BIF":
    case "CLP":
    case "DJF":
    case "GNF":
    case "ISK":
    case "JPY":
    case "KMF":
    case "KRW":
    case "PYG":
    case "RWF":
    case "UGX":
    case "VND":
    case "VUV":
    case "XAF":
    case "XOF":
    case "XPF":
      return 0;
    case "BHD":
    case "IQD":
    case "JOD":
    case "KWD":
    case "LYD":
    case "OMR":
    case "TND":
      return 3;
    default:
      return 2;
  }
}

function pow10(exp) {
  let result = 1n;
  for (let i = 0; i < exp; i += 1) {
    result *= 10n;
  }
  return result;
}

function isValidCurrencyCode(code) {
  if (typeof code !== "string") {
    return false;
  }
  const trimmed = code.trim().toUpperCase();
  if (trimmed.length !== 3) {
    return false;
  }
  for (let i = 0; i < 3; i += 1) {
    const ch = trimmed.charCodeAt(i);
    if (ch < 65 || ch > 90) {
      return false;
    }
  }
  return true;
}

export function parseDecimal(raw) {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw !== "string" && typeof raw !== "number") {
    return null;
  }
  const str = String(raw).trim();
  if (str.length === 0 || str.length > MAX_DECIMAL_DIGITS + 2) {
    return null;
  }
  let dotIndex = -1;
  let digitCount = 0;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    if (ch === 46) {
      if (dotIndex !== -1) {
        return null;
      }
      dotIndex = i;
    } else if (ch >= 48 && ch <= 57) {
      digitCount += 1;
    } else {
      return null;
    }
  }
  if (digitCount === 0 || digitCount > MAX_DECIMAL_DIGITS) {
    return null;
  }
  const wholePart = dotIndex === -1 ? str : str.slice(0, dotIndex);
  const fracPart = dotIndex === -1 ? "" : str.slice(dotIndex + 1);
  if (fracPart.length > MAX_RATE_SCALE) {
    return null;
  }
  const combined = (wholePart || "0") + fracPart;
  return {
    digits: BigInt(combined),
    scale: fracPart.length,
  };
}

export function parseMoneyToMinor(rawAmount, currencyCode) {
  const parsed = parseDecimal(rawAmount);
  if (!parsed) {
    return null;
  }
  const targetScale = getCurrencyExponent(currencyCode);
  let minor;
  if (parsed.scale <= targetScale) {
    minor = parsed.digits * pow10(targetScale - parsed.scale);
  } else {
    const factor = pow10(parsed.scale - targetScale);
    minor = (parsed.digits + factor / 2n) / factor;
  }
  if (minor < 0n || minor > MAX_MINOR_VALUE) {
    return null;
  }
  return minor;
}

export function convertThresholdMinor(
  thresholdMinor,
  shopCurrency,
  checkoutCurrency,
  presentmentCurrencyRate,
) {
  if (!Number.isInteger(thresholdMinor) || thresholdMinor < 0) {
    return null;
  }
  const baseMinor = BigInt(thresholdMinor);
  if (shopCurrency === checkoutCurrency) {
    return baseMinor;
  }

  const parsedRate = parseDecimal(presentmentCurrencyRate);
  if (!parsedRate || parsedRate.digits <= 0n) {
    return null;
  }

  const shopExp = getCurrencyExponent(shopCurrency);
  const checkoutExp = getCurrencyExponent(checkoutCurrency);
  const numerator = baseMinor * parsedRate.digits * pow10(checkoutExp);
  const denominator = pow10(shopExp + parsedRate.scale);
  if (denominator <= 0n) {
    return null;
  }

  // Round half up using pure integer arithmetic.
  const converted = (numerator + denominator / 2n) / denominator;
  if (converted < 0n || converted > MAX_MINOR_VALUE) {
    return null;
  }
  return converted;
}

export function formatMinorBigInt(minor, currencyCode) {
  const exp = getCurrencyExponent(currencyCode);
  const safeMinor = minor < 0n ? 0n : minor;
  if (exp === 0) {
    return safeMinor.toString();
  }
  const digits = safeMinor.toString().padStart(exp + 1, "0");
  const splitAt = digits.length - exp;
  return `${digits.slice(0, splitAt)}.${digits.slice(splitAt)}`;
}

export function renderTemplate(template, tokens) {
  if (typeof template !== "string" || template.length === 0) {
    return "";
  }
  let output = "";
  let index = 0;
  while (index < template.length) {
    const openAt = template.indexOf("{{", index);
    if (openAt === -1) {
      output += template.slice(index);
      break;
    }
    output += template.slice(index, openAt);
    const closeAt = template.indexOf("}}", openAt + 2);
    if (closeAt === -1) {
      output += template.slice(openAt);
      break;
    }
    const key = template.slice(openAt + 2, closeAt);
    if (Object.hasOwn(tokens, key) && typeof tokens[key] === "string") {
      output += tokens[key];
    } else {
      output += template.slice(openAt, closeAt + 2);
    }
    index = closeAt + 2;
  }
  return output;
}

export function parseConfig(rawValue) {
  let parsed = rawValue;
  if (typeof rawValue === "string") {
    if (rawValue.trim() === "") {
      return null;
    }
    try {
      parsed = JSON.parse(rawValue);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  if (parsed.v !== 1) {
    return null;
  }
  if (!isValidCurrencyCode(parsed.c)) {
    return null;
  }
  if (!Array.isArray(parsed.r)) {
    return null;
  }
  return {
    v: 1,
    c: parsed.c.trim().toUpperCase(),
    r: parsed.r,
  };
}

function isValidRuleEntry(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return false;
  }
  if (entry.t !== "s") {
    return false;
  }
  if (!Number.isInteger(entry.k) || entry.k < 0) {
    return false;
  }
  if (entry.p !== undefined && (!Number.isInteger(entry.p) || entry.p < 0)) {
    return false;
  }
  if (entry.mn !== undefined && (!Number.isInteger(entry.mn) || entry.mn < 0)) {
    return false;
  }
  if (entry.mx !== undefined && (!Number.isInteger(entry.mx) || entry.mx < 0)) {
    return false;
  }
  if (
    entry.mn !== undefined &&
    entry.mx !== undefined &&
    entry.mn > entry.mx
  ) {
    return false;
  }
  if (entry.m !== undefined && typeof entry.m !== "string") {
    return false;
  }
  return entry.mn !== undefined || entry.mx !== undefined;
}

export function cartValidationsGenerateRun(input) {
  if (!input || typeof input !== "object") {
    return { operations: [] };
  }

  const lines = input.cart?.lines;
  if (!Array.isArray(lines) || lines.length === 0) {
    return { operations: [] };
  }

  const rawMetafield = input.validation?.metafield?.value;
  const config = parseConfig(rawMetafield);
  if (!config || config.r.length === 0) {
    return { operations: [] };
  }

  const subtotalAmount = input.cart?.cost?.subtotalAmount;
  const checkoutCurrency = subtotalAmount?.currencyCode;
  if (!isValidCurrencyCode(checkoutCurrency)) {
    return { operations: [] };
  }
  const normalizedCheckoutCurrency = checkoutCurrency.trim().toUpperCase();
  const currentMinor = parseMoneyToMinor(
    subtotalAmount?.amount,
    normalizedCheckoutCurrency,
  );
  if (currentMinor === null) {
    return { operations: [] };
  }

  const step = input.buyerJourney?.step;
  const isCheckoutStep =
    step === "CHECKOUT_INTERACTION" || step === "CHECKOUT_COMPLETION";

  const rate = input.presentmentCurrencyRate;
  const currentFormatted = formatMinorBigInt(
    currentMinor,
    normalizedCheckoutCurrency,
  );

  const validRules = config.r
    .filter(isValidRuleEntry)
    .slice()
    .sort((a, b) => {
      const priorityDiff = (a.p ?? 0) - (b.p ?? 0);
      if (priorityDiff !== 0) {
        return priorityDiff;
      }
      return a.k - b.k;
    });

  const errors = [];

  for (let i = 0; i < validRules.length; i += 1) {
    const rule = validRules[i];

    const convertedMin =
      rule.mn !== undefined
        ? convertThresholdMinor(
            rule.mn,
            config.c,
            normalizedCheckoutCurrency,
            rate,
          )
        : null;
    const convertedMax =
      rule.mx !== undefined
        ? convertThresholdMinor(
            rule.mx,
            config.c,
            normalizedCheckoutCurrency,
            rate,
          )
        : null;

    const tokens = {
      current: currentFormatted,
    };
    if (convertedMin !== null) {
      tokens.min = formatMinorBigInt(convertedMin, normalizedCheckoutCurrency);
    }
    if (convertedMax !== null) {
      tokens.max = formatMinorBigInt(convertedMax, normalizedCheckoutCurrency);
    }

    if (rule.mn !== undefined && isCheckoutStep) {
      if (convertedMin !== null && currentMinor < convertedMin) {
        const template =
          rule.m && rule.m.length > 0 ? rule.m : DEFAULT_MIN_MESSAGE;
        errors.push({
          message: renderTemplate(template, tokens),
          target: "$.cart",
        });
        continue;
      }
    }

    if (rule.mx !== undefined) {
      if (convertedMax !== null && currentMinor > convertedMax) {
        const template =
          rule.m && rule.m.length > 0 ? rule.m : DEFAULT_MAX_MESSAGE;
        errors.push({
          message: renderTemplate(template, tokens),
          target: "$.cart",
        });
      }
    }
  }

  if (errors.length === 0) {
    return { operations: [] };
  }

  return {
    operations: [
      {
        validationAdd: {
          errors,
        },
      },
    ],
  };
}
