import { describe, expect, it } from "vitest";
import {
  formatMinorUnits,
  getCurrencyExponent,
  isValidShopDomain,
  MAX_INT4,
  parseDecimalToMinorUnits,
  stripControlAndBidiChars,
  validateCustomMessage,
  validateRuleInput,
} from "../rule-schema.server.js";
import {
  formatMinorUnits as sharedFormatMinorUnits,
  getCurrencyExponent as sharedGetCurrencyExponent,
} from "../../lib/currency.js";

describe("rule-schema.server", () => {
  it("validates .myshopify.com domains strictly", () => {
    expect(isValidShopDomain("my-store.myshopify.com")).toBe(true);
    expect(isValidShopDomain("Store123.myshopify.com")).toBe(true);
    expect(isValidShopDomain("evil.com")).toBe(false);
    expect(isValidShopDomain("my-store.myshopify.com.evil.com")).toBe(false);
    expect(isValidShopDomain("https://my-store.myshopify.com")).toBe(false);
    expect(isValidShopDomain("-bad.myshopify.com")).toBe(false);
  });

  it("parses decimal money amounts into minor units without float drift", () => {
    expect(parseDecimalToMinorUnits("50.00", "USD")).toEqual({
      ok: true,
      value: 5000,
    });
    expect(parseDecimalToMinorUnits("19.99", "EUR")).toEqual({
      ok: true,
      value: 1999,
    });
    expect(parseDecimalToMinorUnits("1500", "JPY")).toEqual({
      ok: true,
      value: 1500,
    });
    expect(parseDecimalToMinorUnits("1.250", "KWD")).toEqual({
      ok: true,
      value: 1250,
    });
    expect(parseDecimalToMinorUnits("-10", "USD").ok).toBe(false);
    expect(parseDecimalToMinorUnits("10.123", "USD").ok).toBe(false);
    expect(parseDecimalToMinorUnits("1e5", "USD").ok).toBe(false);
    expect(parseDecimalToMinorUnits("99999999999", "USD").ok).toBe(false);
  });

  it("rejects negative, empty, reversed, or overflowing bounds", () => {
    expect(
      validateRuleInput({ name: "Empty bounds" }, { currencyCode: "USD" }).ok,
    ).toBe(false);

    expect(
      validateRuleInput(
        { name: "Negative", minAmount: "-5" },
        { currencyCode: "USD" },
      ).ok,
    ).toBe(false);

    const reversed = validateRuleInput(
      { name: "Reversed", minAmount: "100.00", maxAmount: "50.00" },
      { currencyCode: "USD" },
    );
    expect(reversed.ok).toBe(false);
    expect(reversed.fieldErrors.maxAmount).toBeTruthy();

    expect(
      validateRuleInput(
        { name: "Exact equal", minAmount: "50.00", maxAmount: "50.00" },
        { currencyCode: "USD" },
      ).ok,
    ).toBe(true);

    expect(
      validateRuleInput(
        { name: "Over INT4", minAmountMinor: MAX_INT4 + 1 },
        { currencyCode: "USD" },
      ).ok,
    ).toBe(false);
  });

  it("strips C0/C1 and Unicode BiDi controls", () => {
    const dirty = "Min\u0000 \u202Eorder\u007F \u2066limit\u2069\n";
    expect(stripControlAndBidiChars(dirty)).toBe("Min order limit");
  });

  it("validates Custom Error Message length, tokens, and stray braces", () => {
    expect(
      validateCustomMessage("Min {{min}}, cart {{current}}.", {
        hasMin: true,
        hasMax: false,
      }),
    ).toEqual({ ok: true, value: "Min {{min}}, cart {{current}}." });

    expect(
      validateCustomMessage("Contains {{product}}", {
        hasMin: true,
        hasMax: true,
      }).ok,
    ).toBe(false);

    expect(
      validateCustomMessage("Max is {{max}}", {
        hasMin: true,
        hasMax: false,
      }).ok,
    ).toBe(false);

    expect(
      validateCustomMessage("Min is {{min}}", {
        hasMin: false,
        hasMax: true,
      }).ok,
    ).toBe(false);

    expect(
      validateCustomMessage("Broken {{min", {
        hasMin: true,
        hasMax: false,
      }).ok,
    ).toBe(false);

    expect(
      validateCustomMessage("Broken min}}", {
        hasMin: true,
        hasMax: false,
      }).ok,
    ).toBe(false);

    const oversized = "é".repeat(130); // 260 UTF-8 bytes
    expect(
      validateCustomMessage(oversized, { hasMin: true, hasMax: false }).ok,
    ).toBe(false);
  });

  it("allowlists input fields and rejects deferred scopeType", () => {
    const result = validateRuleInput(
      {
        name: "Store min",
        minAmount: "50.00",
        shopId: "injected-shop",
        planTier: "pro",
        compactKey: 99,
      },
      { currencyCode: "USD" },
    );
    expect(result.ok).toBe(true);
    expect(result.value).not.toHaveProperty("shopId");
    expect(result.value).not.toHaveProperty("planTier");
    expect(result.value).not.toHaveProperty("compactKey");

    const badScope = validateRuleInput(
      { name: "Scoped", minAmount: "50.00", scopeType: "products" },
      { currencyCode: "USD" },
    );
    expect(badScope.ok).toBe(false);
    expect(badScope.fieldErrors.scopeType).toBeTruthy();
  });

  it("defaults omitted enabled to false (safe draft) and re-exports shared currency helpers", () => {
    const omitted = validateRuleInput(
      { name: "Draft default", minAmount: "25.00" },
      { currencyCode: "USD" },
    );
    expect(omitted.ok).toBe(true);
    expect(omitted.value.enabled).toBe(false);

    expect(getCurrencyExponent).toBe(sharedGetCurrencyExponent);
    expect(formatMinorUnits).toBe(sharedFormatMinorUnits);
    expect(formatMinorUnits(-1, "USD")).toBe("");
  });
});
