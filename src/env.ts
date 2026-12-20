import { z } from "zod";
import { dataKeys } from "@/security/crypt";

const optional = z
  .string()
  .optional()
  .transform((v) => (v ? v : undefined));

export const envSchema = z.object({
  DATABASE_URL: z.url().refine((v) => /^postgres(ql)?:\/\//.test(v), "must be a postgres URL"),
  ANTHROPIC_API_KEY: optional,
  ANTHROPIC_MODEL: optional,
  // SMART on FHIR (Phase 5): parsed in full by src/smart/config.ts, only when a launch route needs them.
  SMART_CLIENT_ID: optional,
  SMART_ISS: optional,
  SMART_REDIRECT_URI: optional,
  SMART_SCOPE: optional,
  SESSION_SECRET: optional,
});

export type Env = z.infer<typeof envSchema>;

/**
 * Production runtime refuses to start without the database, encryption keys, and session secret.
 * Skipped during `next build` (NEXT_PHASE contains "build"). Messages name variables, never values.
 */
export function assertRuntimeEnv(env: Record<string, string | undefined> = process.env): void {
  if (env.NEXT_PHASE?.includes("build") || env.npm_lifecycle_event === "build") return;
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((i) => i.path.join(".")))];
    throw new Error(`Invalid environment: ${names.join(", ")}`);
  }
  if (env.NODE_ENV !== "production") return;
  const missing: string[] = [];
  if (!env.DATABASE_URL?.trim()) missing.push("DATABASE_URL");
  if (!env.DATA_KEYS?.trim()) missing.push("DATA_KEYS");
  else {
    try {
      dataKeys(env);
    } catch (err) {
      missing.push(err instanceof Error && err.message.includes("DATA_KEY_ID") ? "DATA_KEY_ID" : "DATA_KEYS");
    }
  }
  const secret = Buffer.from(env.SESSION_SECRET?.trim() ?? "", "base64");
  if (secret.length < 32) missing.push("SESSION_SECRET (32+ bytes, base64)");
  if (missing.length) throw new Error(`Refusing to start: set ${missing.join(", ")}`);
}

export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    // Report variable names only; values may be secrets.
    const names = [...new Set(result.error.issues.map((i) => i.path.join(".")))];
    throw new Error(`Invalid environment: ${names.join(", ")}`);
  }
  return result.data;
}
