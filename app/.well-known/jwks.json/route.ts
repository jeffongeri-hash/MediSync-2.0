// Public JWKS for SMART Backend Services. The private key stays in SMART_BACKEND_PRIVATE_KEY.
import { createPrivateKey, createPublicKey } from "node:crypto";

export const dynamic = "force-dynamic";

export function GET() {
  const pem = process.env.SMART_BACKEND_PRIVATE_KEY?.trim().replace(/\\n/g, "\n");
  const kid = process.env.SMART_BACKEND_KID?.trim() || "medisync";
  if (!pem) return Response.json({ keys: [] }, { headers: { "cache-control": "no-store" } });
  try {
    const pub = createPublicKey(createPrivateKey(pem)).export({ format: "jwk" }) as Record<string, unknown>;
    return Response.json(
      { keys: [{ ...pub, kid, use: "sig", alg: "RS384" }] },
      { headers: { "cache-control": "public, max-age=300" } },
    );
  } catch {
    return Response.json({ keys: [] }, { status: 500, headers: { "cache-control": "no-store" } });
  }
}
