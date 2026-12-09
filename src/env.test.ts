import { describe, expect, it } from "vitest";
import { assertRuntimeEnv, parseEnv } from "@/env";

describe("parseEnv", () => {
  it("accepts a postgres URL and treats blank optionals as unset", () => {
    const env = parseEnv({ DATABASE_URL: "postgresql://u:p@localhost:5432/db", ANTHROPIC_API_KEY: "" });
    expect(env.DATABASE_URL).toBe("postgresql://u:p@localhost:5432/db");
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("rejects a missing or non-postgres DATABASE_URL", () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/);
    expect(() => parseEnv({ DATABASE_URL: "mysql://localhost/db" })).toThrow(/DATABASE_URL/);
  });

  it("refuses a production start that is missing keys, and skips the check during build", () => {
    expect(() => assertRuntimeEnv({ NODE_ENV: "production", DATABASE_URL: "postgresql://u:p@localhost:5432/db" })).toThrow(
      /DATA_KEYS/,
    );
    expect(() =>
      assertRuntimeEnv({
        NODE_ENV: "production",
        NEXT_PHASE: "phase-production-build",
        DATABASE_URL: "postgresql://u:p@localhost:5432/db",
      }),
    ).not.toThrow();
  });

  it("never echoes secret values in errors", () => {
    expect(() => parseEnv({ DATABASE_URL: "not-a-url-sk-secret" })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("sk-secret") }),
    );
  });
});
