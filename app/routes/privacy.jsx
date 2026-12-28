export const meta = () => [
  { title: "Privacy Policy — RuleFence: Order & Cart Limits" },
];

export default function PrivacyPolicy() {
  return (
    <main
      style={{
        maxWidth: "48rem",
        margin: "0 auto",
        padding: "2rem 1.25rem 4rem",
        fontFamily:
          'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        lineHeight: 1.6,
        color: "#202223",
      }}
    >
      <h1>Privacy Policy — RuleFence: Order &amp; Cart Limits</h1>
      <p>
        <strong>Last updated:</strong> December 29, 2026
      </p>

      <h2>1. Information We Collect</h2>
      <p>
        RuleFence requests only the minimum Shopify access scopes required to
        manage cart and checkout validation rules (
        <code>read_validations</code> and <code>write_validations</code>).
        RuleFence does <strong>not</strong> access, store, or process customer
        names, email addresses, shipping addresses, phone numbers, payment
        details, or order histories.
      </p>
      <p>When a merchant installs RuleFence, we store only:</p>
      <ul>
        <li>
          The store&apos;s Shopify domain (for example,{" "}
          <code>store.myshopify.com</code>) and store currency code.
        </li>
        <li>
          Shopify OAuth session credentials required to authenticate API calls
          on the merchant&apos;s behalf (with optional user personal fields
          cleared on offline sessions).
        </li>
        <li>
          Validation rule configurations created by the merchant (rule name,
          subtotal bounds, priority, enabled state, and optional checkout error
          message template).
        </li>
        <li>
          Operational sync metadata (validation function ID, compact metafield
          digest, sync status) and webhook delivery receipt identifiers for
          idempotency.
        </li>
      </ul>

      <h2>2. How We Use Information</h2>
      <p>
        We use this data solely to store, synchronize, and enforce merchant-
        configured cart and checkout validation rules via a Shopify Function.
        Rule execution happens natively on Shopify&apos;s infrastructure; no
        checkout or buyer data is sent to RuleFence&apos;s servers during
        checkout.
      </p>

      <h2>3. Data Sharing &amp; Storage</h2>
      <p>
        We do not sell, rent, or share merchant or buyer data with third parties
        for advertising or marketing. Application data is stored in encrypted
        PostgreSQL storage over TLS and hosted on Vercel (<code>us-east-1</code>
        ).
      </p>

      <h2>4. Data Retention &amp; Deletion</h2>
      <ul>
        <li>
          <strong>Uninstall:</strong> When a merchant uninstalls RuleFence,
          active sessions are revoked immediately and store rule data is
          retained for up to 48 hours to support accidental reinstalls, then
          eligible for deletion.
        </li>
        <li>
          <strong>Mandatory compliance webhooks:</strong> RuleFence handles{" "}
          <code>customers/data_request</code>, <code>customers/redact</code>,
          and <code>shop/redact</code>. On <code>shop/redact</code>, all stored
          data for the shop is permanently deleted.
        </li>
        <li>
          <strong>Webhook receipts:</strong> Minimal webhook receipt metadata
          used for duplicate-delivery protection is purged after 30 days.
        </li>
      </ul>

      <h2>5. Contact</h2>
      <p>
        For privacy inquiries or data deletion requests, contact{" "}
        <a href="mailto:jigneshdhandhukiya63@gmail.com">
          jigneshdhandhukiya63@gmail.com
        </a>
        .
      </p>
    </main>
  );
}
