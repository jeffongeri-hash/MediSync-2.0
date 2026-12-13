// Readiness: the database answers and, in production, an encryption key is configured.
import { getDb } from "@/db";
import { dataKeys } from "@/security/crypt";

export const dynamic = "force-dynamic";

export async function GET() {
  const missing: string[] = [];
  if (process.env.NODE_ENV === "production" && !dataKeys()) missing.push("DATA_KEYS");
  try {
    await getDb().$queryRaw`SELECT 1`;
  } catch {
    missing.push("database");
  }
  if (missing.length) {
    return Response.json(
      { ok: false, status: "not_ready", missing },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
  return Response.json({ ok: true, status: "ready" }, { headers: { "cache-control": "no-store" } });
}
