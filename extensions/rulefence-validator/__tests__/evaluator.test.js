import { describe, expect, it } from "vitest";
import {
  cartValidationsGenerateRun,
  renderTemplate,
} from "../src/evaluator.js";

function makeInput(options = {}) {
  const {
    step = "CHECKOUT_INTERACTION",
    lines = [{ id: "line-1" }],
    amount = "49.99",
    currencyCode = "USD",
    metafieldValue = JSON.stringify({
      v: 1,
      c: "USD",
      r: [{ k: 1, t: "s", p: 0, mn: 5000 }],
    }),
    extraCart = {},
  } = options;
  const rate = Object.hasOwn(options, "rate") ? options.rate : "1.0";
  return {
    buyerJourney: { step },
    presentmentCurrencyRate: rate,
    cart: {
      lines,
      cost: {
        subtotalAmount: {
          amount,
          currencyCode,
        },
      },
      ...extraCart,
    },
    validation: {
      metafield: metafieldValue === undefined ? null : { value: metafieldValue },
    },
  };
}

describe("rulefence-validator evaluator", () => {
  it("fails open on null, empty, invalid JSON, or unsupported schema version", () => {
    expect(cartValidationsGenerateRun(makeInput({ metafieldValue: null }))).toEqual({
      operations: [],
    });
    expect(cartValidationsGenerateRun(makeInput({ metafieldValue: "" }))).toEqual({
      operations: [],
    });
    expect(cartValidationsGenerateRun(makeInput({ metafieldValue: "{bad" }))).toEqual({
      operations: [],
    });
    expect(
      cartValidationsGenerateRun(
        makeInput({ metafieldValue: JSON.stringify({ v: 2, c: "USD", r: [] }) }),
      ),
    ).toEqual({ operations: [] });
  });

  it("always passes empty carts regardless of thresholds", () => {
    expect(
      cartValidationsGenerateRun(
        makeInput({ lines: [], amount: "0.00", step: "CHECKOUT_COMPLETION" }),
      ),
    ).toEqual({ operations: [] });
  });

  it("skips minimum subtotal during CART_INTERACTION and blocks at checkout steps", () => {
    expect(
      cartValidationsGenerateRun(
        makeInput({ step: "CART_INTERACTION", amount: "20.00" }),
      ),
    ).toEqual({ operations: [] });

    const checkoutRes = cartValidationsGenerateRun(
      makeInput({ step: "CHECKOUT_INTERACTION", amount: "49.99" }),
    );
    expect(checkoutRes.operations).toHaveLength(1);
    expect(checkoutRes.operations[0].validationAdd.errors[0]).toEqual({
      message: "Order subtotal must be at least 50.00. Your current subtotal is 49.99.",
      target: "$.cart",
    });

    const completionRes = cartValidationsGenerateRun(
      makeInput({ step: "CHECKOUT_COMPLETION", amount: "49.99" }),
    );
    expect(completionRes.operations[0].validationAdd.errors).toHaveLength(1);
  });

  it("passes exact minimum and maximum boundaries", () => {
    const config = JSON.stringify({
      v: 1,
      c: "USD",
      r: [{ k: 1, t: "s", p: 0, mn: 5000, mx: 20000 }],
    });
    expect(
      cartValidationsGenerateRun(
        makeInput({ metafieldValue: config, amount: "50.00" }),
      ),
    ).toEqual({ operations: [] });
    expect(
      cartValidationsGenerateRun(
        makeInput({ metafieldValue: config, amount: "200.00" }),
      ),
    ).toEqual({ operations: [] });
  });

  it("blocks maximum subtotal at CART_INTERACTION and CHECKOUT_INTERACTION", () => {
    const config = JSON.stringify({
      v: 1,
      c: "USD",
      r: [{ k: 1, t: "s", p: 0, mx: 20000 }],
    });
    const cartRes = cartValidationsGenerateRun(
      makeInput({
        step: "CART_INTERACTION",
        metafieldValue: config,
        amount: "200.01",
      }),
    );
    expect(cartRes.operations[0].validationAdd.errors[0].target).toBe("$.cart");

    const checkoutRes = cartValidationsGenerateRun(
      makeInput({
        step: "CHECKOUT_INTERACTION",
        metafieldValue: config,
        amount: "200.01",
      }),
    );
    expect(checkoutRes.operations[0].validationAdd.errors).toHaveLength(1);
  });

  it("converts multi-currency EUR and zero-decimal JPY thresholds accurately", () => {
    const eurConfig = JSON.stringify({
      v: 1,
      c: "USD",
      r: [{ k: 1, t: "s", p: 0, mn: 10000 }],
    });
    const eurRes = cartValidationsGenerateRun(
      makeInput({
        metafieldValue: eurConfig,
        currencyCode: "EUR",
        rate: "0.90",
        amount: "85.00",
      }),
    );
    expect(eurRes.operations[0].validationAdd.errors[0].message).toBe(
      "Order subtotal must be at least 90.00. Your current subtotal is 85.00.",
    );

    const jpyConfig = JSON.stringify({
      v: 1,
      c: "USD",
      r: [{ k: 1, t: "s", p: 0, mn: 1000 }],
    });
    const jpyRes = cartValidationsGenerateRun(
      makeInput({
        metafieldValue: jpyConfig,
        currencyCode: "JPY",
        rate: "150",
        amount: "1499",
      }),
    );
    expect(jpyRes.operations[0].validationAdd.errors[0].message).toBe(
      "Order subtotal must be at least 1500. Your current subtotal is 1499.",
    );
  });

  it("fails open on missing, zero, negative, or non-numeric presentmentCurrencyRate", () => {
    for (const badRate of [null, undefined, "", "0", "-1.2", "NaN", "abc"]) {
      expect(
        cartValidationsGenerateRun(
          makeInput({
            currencyCode: "EUR",
            rate: badRate,
            amount: "10.00",
          }),
        ),
      ).toEqual({ operations: [] });
    }
  });

  it("tolerates null buyerIdentity, missing deliveryAddress, and custom non-variant lines", () => {
    const res = cartValidationsGenerateRun(
      makeInput({
        amount: "30.00",
        extraCart: {
          buyerIdentity: null,
          deliveryGroups: [],
        },
      }),
    );
    expect(res.operations[0].validationAdd.errors).toHaveLength(1);
  });

  it("returns multiple failing rules in deterministic priority and compactKey order", () => {
    const config = JSON.stringify({
      v: 1,
      c: "USD",
      r: [
        { k: 2, t: "s", p: 10, mn: 8000, m: "Second rule {{min}}" },
        { k: 1, t: "s", p: 1, mn: 5000, m: "First rule {{min}}" },
      ],
    });
    const res = cartValidationsGenerateRun(
      makeInput({ metafieldValue: config, amount: "20.00" }),
    );
    expect(res.operations[0].validationAdd.errors).toEqual([
      { message: "First rule 50.00", target: "$.cart" },
      { message: "Second rule 80.00", target: "$.cart" },
    ]);
  });

  it("renders Custom Error Message tokens in a single pass without nested expansion", () => {
    expect(
      renderTemplate("Minimum order is {{min}}. Your cart is {{current}}.", {
        min: "100.00",
        current: "60.00",
      }),
    ).toBe("Minimum order is 100.00. Your cart is 60.00.");

    // Single-pass safety: if a token value literally contained "{{current}}", do not re-scan it.
    expect(
      renderTemplate("Min {{min}}", {
        min: "{{current}}",
        current: "99.99",
      }),
    ).toBe("Min {{current}}");
  });

  it("handles null subtotalAmount, null buyerJourney, corrupted mn > mx, overflow, edge rates, and KWD", () => {
    expect(
      cartValidationsGenerateRun({
        buyerJourney: null,
        presentmentCurrencyRate: "1.0",
        cart: { lines: [{ id: "l1" }], cost: { subtotalAmount: null } },
        validation: {
          metafield: {
            value: JSON.stringify({
              v: 1,
              c: "USD",
              r: [{ k: 1, t: "s", p: 0, mn: 5000 }],
            }),
          },
        },
      }),
    ).toEqual({ operations: [] });

    // buyerJourney: null skips min check but still enforces max check.
    const maxOnly = cartValidationsGenerateRun({
      buyerJourney: null,
      presentmentCurrencyRate: "1.0",
      cart: {
        lines: [{ id: "l1" }],
        cost: { subtotalAmount: { amount: "250.00", currencyCode: "USD" } },
      },
      validation: {
        metafield: {
          value: JSON.stringify({
            v: 1,
            c: "USD",
            r: [{ k: 1, t: "s", p: 0, mn: 5000, mx: 20000 }],
          }),
        },
      },
    });
    expect(maxOnly.operations[0].validationAdd.errors).toHaveLength(1);

    // Corrupted metafield entry where mn > mx is rejected.
    expect(
      cartValidationsGenerateRun(
        makeInput({
          metafieldValue: JSON.stringify({
            v: 1,
            c: "USD",
            r: [{ k: 1, t: "s", p: 0, mn: 9000, mx: 1000 }],
          }),
          amount: "50.00",
        }),
      ),
    ).toEqual({ operations: [] });

    // Overflow beyond MAX_MINOR_VALUE fails open.
    expect(
      cartValidationsGenerateRun(
        makeInput({
          amount: "999999999999999999.00",
        }),
      ),
    ).toEqual({ operations: [] });

    // Edge presentmentCurrencyRate formats fail open safely.
    for (const edgeRate of ["1e-2", "1.2.3", "0.0000000000000000001"]) {
      expect(
        cartValidationsGenerateRun(
          makeInput({
            currencyCode: "EUR",
            rate: edgeRate,
            amount: "10.00",
          }),
        ),
      ).toEqual({ operations: [] });
    }

    // 3-decimal currency (KWD) conversion: USD 10.00 * 0.305 = 3.050 KWD.
    const kwdRes = cartValidationsGenerateRun(
      makeInput({
        metafieldValue: JSON.stringify({
          v: 1,
          c: "USD",
          r: [{ k: 1, t: "s", p: 0, mn: 1000 }],
        }),
        currencyCode: "KWD",
        rate: "0.305",
        amount: "3.049",
      }),
    );
    expect(kwdRes.operations[0].validationAdd.errors[0].message).toBe(
      "Order subtotal must be at least 3.050. Your current subtotal is 3.049.",
    );
  });
});
