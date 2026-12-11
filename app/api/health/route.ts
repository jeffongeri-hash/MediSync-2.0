// Liveness: the process is up. It does not touch the database.
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(
    { ok: true, status: "live" },
    { headers: { "cache-control": "no-store" } },
  );
}
