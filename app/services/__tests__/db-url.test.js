import { describe, expect, it } from "vitest";
import { withServerlessPoolParams } from "../../db.server";

describe("withServerlessPoolParams", () => {
  it("leaves SQLite file URLs untouched", () => {
    expect(withServerlessPoolParams("file:dev.sqlite", true)).toBe("file:dev.sqlite");
  });

  it("adds cold-start timeouts, connection_limit, and pgbouncer on Neon pooler URLs in Vercel", () => {
    const out = withServerlessPoolParams(
      "postgresql://appuser:pass@ep-cool-pooler.us-east-1.aws.neon.tech/rulefence?sslmode=require",
      true,
    );
    const parsed = new URL(out);
    expect(parsed.searchParams.get("sslmode")).toBe("require");
    expect(parsed.searchParams.get("connect_timeout")).toBe("30");
    expect(parsed.searchParams.get("pool_timeout")).toBe("30");
    expect(parsed.searchParams.get("connection_limit")).toBe("1");
    expect(parsed.searchParams.get("pgbouncer")).toBe("true");
  });

  it("preserves explicit URL parameters without overwriting", () => {
    const out = withServerlessPoolParams(
      "postgresql://appuser:pass@ep-cool-pooler.us-east-1.aws.neon.tech/rulefence?connect_timeout=45&pool_timeout=60&connection_limit=3&pgbouncer=false",
      true,
    );
    const parsed = new URL(out);
    expect(parsed.searchParams.get("connect_timeout")).toBe("45");
    expect(parsed.searchParams.get("pool_timeout")).toBe("60");
    expect(parsed.searchParams.get("connection_limit")).toBe("3");
    expect(parsed.searchParams.get("pgbouncer")).toBe("false");
  });

  it("omits connection_limit=1 outside Vercel and omits pgbouncer for direct hosts", () => {
    const out = withServerlessPoolParams(
      "postgresql://appuser:pass@db.example.com/rulefence",
      false,
    );
    const parsed = new URL(out);
    expect(parsed.searchParams.get("connect_timeout")).toBe("30");
    expect(parsed.searchParams.get("pool_timeout")).toBe("30");
    expect(parsed.searchParams.has("connection_limit")).toBe(false);
    expect(parsed.searchParams.has("pgbouncer")).toBe(false);
  });
});
