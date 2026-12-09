# Public demo on Vercel

Synthetic data only. Deploy the branch `cursor/vercel-demo-deploy-dd1d` (this pull request). Do not point it at a real EHR, and do not put real patient information in it.

The app shows a banner on every page: synthetic data only, not for real PHI. The home page has **Sign in as demo provider** and **Sign in as demo viewer**. With no cookie, a visitor is the demo provider. Claude is not called unless `ANTHROPIC_API_KEY` is set; the summary is then the rule-built one.

While `DEMO_MODE` is on, the app refuses:

- a SMART launch whose FHIR server is not a loopback address
- a transfer send to any host that is not loopback, even if `TRANSFER_<NAME>_REMOTE=1`
- a Bulk Data `$export` pull from any host that is not loopback

## Vercel project

1. Import the GitHub repo. Framework preset: Next.js. Root directory: the repo root.
2. Install command: `pnpm install` (Vercel detects pnpm from `packageManager`).
3. Build command: leave the default. `package.json` has `vercel-build`, which Vercel runs instead of `build`:

   ```sh
   prisma migrate deploy && tsx scripts/seed-demo.ts && next build
   ```

   `prisma migrate deploy` is idempotent. `seed-demo` loads the Synthea fixtures only when `DEMO_MODE` is on, and skips files it has already parsed. Node.js 22.

4. Add **Neon Postgres** from the Vercel Marketplace and connect it to this project. That integration sets `DATABASE_URL` (pooled, used by the app) and `DATABASE_URL_UNPOOLED` (direct, used by migrations).

5. Generate secrets locally and paste the output into the project env (Production, and Preview if you use it):

   ```sh
   pnpm secrets
   ```

   The script prints new values. It does not write a file. Use the same `DATA_KEYS` for the build (the seed seals rows) and for runtime (the app opens them).

6. Deploy. The first build migrates and seeds. Later builds migrate again (no-op once applied) and skip unchanged seed files.

The same two commands can be run by hand against the hosted database. They are safe to repeat:

```sh
pnpm db:deploy
DEMO_MODE=1 pnpm exec tsx scripts/seed-demo.ts
```

`pnpm db:deploy` reads `DATABASE_URL_UNPOOLED` when it is set, otherwise `DATABASE_URL`.

## Env vars

Required for the public demo:

| Name | Format |
| --- | --- |
| `DEMO_MODE` | `1` |
| `DATABASE_URL` | Neon pooled URL, `postgresql://…@….neon.tech/…?sslmode=require` (set by the marketplace integration) |
| `DATABASE_URL_UNPOOLED` | Neon direct URL, same user and database, host without the pooler (set by the integration) |
| `DATA_KEYS` | `k1:` plus 32 random bytes, base64. Example shape: `k1:abc…=` |
| `DATA_KEY_ID` | `k1` (the id in `DATA_KEYS`) |
| `SESSION_SECRET` | 32 or more random bytes, base64. Required if a SMART route is opened. Set it even for the demo so a misrouted launch fails closed instead of crashing on a missing key. |

Optional:

| Name | When |
| --- | --- |
| `ANTHROPIC_API_KEY` | Unset: rule-built summaries, no Claude call. Set: Claude may be called. Do not set this for a public demo unless you accept that prompts leave the app. |
| `ANTHROPIC_MODEL` | Overrides the default model. Ignored when the key is empty. |
| `TRUST_PROXY` | Leave unset. On Vercel (`VERCEL=1`) the app already trusts `X-Forwarded-For` for rate limits. |
| `SMART_SERVERS`, `SMART_<NAME>_ISS`, `SMART_<NAME>_CLIENT_ID`, `SMART_REDIRECT_URI` | Leave empty on the public demo. A non-loopback `iss` is refused while demo mode is on. |
| `TRANSFER_TARGETS`, `TRANSFER_<NAME>_URL`, `TRANSFER_<NAME>_REMOTE` | Leave empty. A remote URL is not sent to while demo mode is on. |
| `TRANSFER_<NAME>_TOKEN_URL`, `TRANSFER_<NAME>_CLIENT_ID`, `TRANSFER_<NAME>_CLIENT_SECRET`, `TRANSFER_<NAME>_PRIVATE_KEY`, `TRANSFER_<NAME>_SCOPES` | Not used in the demo. |

`DATABASE_URL` for local Postgres and CI stays a normal `postgresql://` URL. Those hosts use the `pg` driver. A host ending in `neon.tech` uses the Neon serverless driver (`@prisma/adapter-neon`).

## What stays in Postgres

Rate limits and the audit log are rows in Postgres. The request path does not write the filesystem. Attachment bytes and source text are sealed in the database with `DATA_KEYS`.

No `vercel.json` is required.
