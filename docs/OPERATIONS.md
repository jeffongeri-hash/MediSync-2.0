# Operations

Self-hosted path. The Vercel + Neon path is in `docs/DEPLOY.md`. This file is for a machine you run yourself. Synthetic and sandbox patients only until the safeguards at the bottom are done.

## Run with Docker

```sh
docker compose up --build
```

Postgres is on the compose network. Migrations run, then the Synthea seed, then the app on http://localhost:3010. `GET /api/health` is liveness (no database). `GET /api/ready` is readiness (database, and `DATA_KEYS` in production).

The compose file uses a local database password and a throwaway encryption key. Replace `DATA_KEYS`, `DATA_KEY_ID`, and `SESSION_SECRET` before any shared environment. `pnpm secrets` prints new values.

The image is multi-stage and runs as user `medisync` (uid 1001), not root.

## Migrations

```sh
pnpm db:deploy
```

This applies `prisma/migrations` and is safe to repeat. On Neon, set `DATABASE_URL_UNPOOLED` to the direct host so migrate does not go through the pooler. The app itself uses `DATABASE_URL`.

## Key rotation

1. Add a new key to `DATA_KEYS` (`k2:<base64 of 32 bytes>`) and set `DATA_KEY_ID=k2`.
2. Restart the app so new rows use `k2`.
3. Re-seal existing rows:

   ```sh
   pnpm crypt:rotate
   ```

4. After the log says the old key sealed nothing new, remove `k1` from `DATA_KEYS`. Rows sealed with a missing key cannot be opened.

## Audit

```sh
pnpm audit:verify
pnpm audit:export --from 2026-01-01 --out audit.ndjson
```

`audit:verify` walks the hash chain and exits 1 if a row was changed or removed. `audit:export` verifies first, then writes NDJSON. The export itself is an audit row. The table is append-only in Postgres.

## Backups and restore

Back up the Postgres data directory or use your host's snapshot (`pg_dump` is enough):

```sh
pg_dump "$DATABASE_URL" --format=custom --file medisync.dump
pg_restore --clean --if-exists --dbname "$DATABASE_URL" medisync.dump
```

Restore onto a new database, run `pnpm db:deploy` if the dump is older than the migrations, then `pnpm audit:verify`. You need the same `DATA_KEYS` the dump was sealed with. Without those keys the rows are unreadable. Keep the key backup separate from the database backup.

## Incident

1. `GET /api/ready` and the JSON logs. Logs are one JSON object per line. Fields are an allowlist (route, status, error class, request id, counts). Free text and names are dropped.
2. The `x-request-id` response header matches `requestId` in the log line and in the API body `{ error, code, requestId }`.
3. If a session looks stuck, it ended: 30 minutes idle or 8 hours absolute.
4. A cross-site POST is `403` with `cross-site request refused`.
5. FHIR 429 and 5xx are retried with backoff. A 401 on commit refreshes the access token once when a refresh token was issued.

## Before real PHI

Do not put real patient information in this system until all of these exist:

- A BAA with every host that can see data (the cloud, the database, and any AI vendor). Leave `ANTHROPIC_API_KEY` empty until that BAA exists.
- Epic and Oracle Health vendor review, and a production (not sandbox) registration. Sandbox client ids stay on sandbox issuers.
- `DEMO_MODE` off.
- TLS to clients and `sslmode=require` on `DATABASE_URL`.
- Backups tested by a restore, and the audit chain verified after restore.
- The encryption keys stored outside the database backup.
