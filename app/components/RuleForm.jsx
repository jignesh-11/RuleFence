import { useState } from "react";
import { Form } from "react-router";

// eslint-disable-next-line react/prop-types
export function RuleForm({
  // eslint-disable-next-line react/prop-types
  initialValues,
  // eslint-disable-next-line react/prop-types
  currencyCode,
  // eslint-disable-next-line react/prop-types
  fieldErrors = {},
  // eslint-disable-next-line react/prop-types
  formError = null,
  // eslint-disable-next-line react/prop-types
  submitLabel = "Save rule",
  // eslint-disable-next-line react/prop-types
  isSubmitting = false,
  // eslint-disable-next-line react/prop-types
  intent = "save",
}) {
  // eslint-disable-next-line react/prop-types
  const [name, setName] = useState(initialValues?.name ?? "");
  // eslint-disable-next-line react/prop-types
  const [minAmount, setMinAmount] = useState(initialValues?.minAmount ?? "");
  // eslint-disable-next-line react/prop-types
  const [maxAmount, setMaxAmount] = useState(initialValues?.maxAmount ?? "");
  // eslint-disable-next-line react/prop-types
  const [priority, setPriority] = useState(String(initialValues?.priority ?? 0));
  // eslint-disable-next-line react/prop-types
  const [enabled, setEnabled] = useState(
    // eslint-disable-next-line react/prop-types
    initialValues?.enabled !== undefined ? Boolean(initialValues.enabled) : true,
  );
  // eslint-disable-next-line react/prop-types
  const [customMessage, setCustomMessage] = useState(
    // eslint-disable-next-line react/prop-types
    initialValues?.customMessage ?? "",
  );

  const customMessageBytes = new TextEncoder().encode(customMessage).length;

  return (
    <Form method="post">
      <input type="hidden" name="intent" value={intent} />
      <input type="hidden" name="type" value="order_min_max_subtotal" />
      <input type="hidden" name="scopeType" value="all" />
      <input type="hidden" name="enabled" value={enabled ? "true" : "false"} />

      <s-stack direction="block" gap="base">
        {formError && (
          <s-banner tone="critical" heading="Could not save rule">
            <s-paragraph>{formError}</s-paragraph>
          </s-banner>
        )}

        <s-section heading="Rule details">
          <s-stack direction="block" gap="base">
            <s-text-field
              name="name"
              label="Rule name"
              value={name}
              onInput={(e) => setName(e.currentTarget.value)}
              details="Internal label shown in your rules list."
              error={fieldErrors?.name}
              required
            ></s-text-field>

            <s-stack direction="inline" gap="base">
              <s-text-field
                name="minAmount"
                label={`Minimum subtotal (${currencyCode})`}
                value={minAmount}
                onInput={(e) => setMinAmount(e.currentTarget.value)}
                details="Checked during checkout only so buyers can keep adding items to their cart."
                error={fieldErrors?.minAmount}
              ></s-text-field>

              <s-text-field
                name="maxAmount"
                label={`Maximum subtotal (${currencyCode})`}
                value={maxAmount}
                onInput={(e) => setMaxAmount(e.currentTarget.value)}
                details="Checked during cart updates, standard checkout, and express checkout."
                error={fieldErrors?.maxAmount}
              ></s-text-field>
            </s-stack>

            <s-paragraph>
              <s-text color="subdued">
                Subtotals compare pre-cart-discount values as configured in your
                Shopify Admin (stores with tax-inclusive pricing include tax in
                the checkout subtotal).
              </s-text>
            </s-paragraph>

            <s-text-field
              name="priority"
              label="Priority"
              value={priority}
              onInput={(e) => setPriority(e.currentTarget.value)}
              details="Lower numbers run first (0–10000)."
              error={fieldErrors?.priority}
            ></s-text-field>

            <s-checkbox
              label="Enable rule immediately"
              checked={enabled}
              onChange={(e) => setEnabled(e.currentTarget.checked)}
              details="Uncheck to save as a disabled draft (does not count against your active plan limit)."
            ></s-checkbox>
          </s-stack>
        </s-section>

        <s-section heading="Custom checkout error message">
          <s-stack direction="block" gap="base">
            <s-text-field
              name="customMessage"
              label="Message template (optional)"
              value={customMessage}
              onInput={(e) => setCustomMessage(e.currentTarget.value)}
              details={`Plain text only, max 250 UTF-8 bytes (${customMessageBytes}/250). Supported template tokens: {{min}}, {{max}}, {{current}}. Only use {{min}} or {{max}} when that bound is set.`}
              error={fieldErrors?.customMessage}
            ></s-text-field>
            <s-paragraph>
              <s-text color="subdued">
                Leave blank to use default messages (&ldquo;Order subtotal must
                be at least &#123;&#123;min&#125;&#125;. Your current subtotal
                is &#123;&#123;current&#125;&#125;.&rdquo; / &ldquo;Order
                subtotal must be at most &#123;&#123;max&#125;&#125;. Your
                current subtotal is &#123;&#123;current&#125;&#125;.&rdquo;).
              </s-text>
            </s-paragraph>
          </s-stack>
        </s-section>

        <s-stack direction="inline" gap="base">
          <s-button
            type="submit"
            variant="primary"
            {...(isSubmitting ? { loading: true } : {})}
          >
            {submitLabel}
          </s-button>
          <s-link href="/app">Cancel</s-link>
        </s-stack>
      </s-stack>
    </Form>
  );
}
