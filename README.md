# MediSync

A SMART on FHIR app that transfers patient records between EHRs and reconciles outside records
(meds, problems, allergies, immunizations, notes, and PMH). AI suggestions are optional and a
provider must accept each one before anything is kept. **Synthetic data only** (Synthea fixtures
and local mock EHRs).

## Progress Roadmap & Fine-Tuned LLMs

Living tracker: [MediSync 2.0 Roadmap & Fine-Tuned LLM Hub](https://cursor.com/canvas/store-dd38cc86-1422-4d1b-9ebf-34addab63095/0a455bdf-9c17-4925-830d-7b35efbf2753)

| Model | Private Hugging Face repo |
| --- | --- |
| MedGemma 1.5 4B (v1) | `@jomedisync/medisync-medgemma15-4b-qlora` |
| MedGemma 1.5 4B (v2) | `@jomedisync/medisync-medgemma15-4b-v2-qlora` |
| Llama3-Med42-8B | `@jomedisync/medisync-med42-8b-qlora` |
| II-Medical-8B | `@jomedisync/medisync-ii-medical-8b-qlora` |

Architecture: [`docs/PRODUCTION_EHR_LLM_ARCHITECTURE.md`](docs/PRODUCTION_EHR_LLM_ARCHITECTURE.md). Shootout: [`docs/reports/fhir-vs-3llms-shootout.md`](docs/reports/fhir-vs-3llms-shootout.md).

Status: Phases 0 through 7 are in this tree. See `docs/BUILD_PLAN.md` for the gates and
`docs/SECURITY.md` for the security checklist.

| Phase | What is in the tree |
| --- | --- |
| 0–1 | App scaffold. Synthea ingest (FHIR Bundle, NDJSON, C-CDA) into a Zod-validated FHIR R4 model. |
| 2 | Terminology mapping (SNOMED, RxNorm, LOINC, ICD-10) and dedupe. Unmapped codes stay in a review queue. |
| 3 | US Core transfer bundle, dry run, and a fidelity report (`pnpm transfer`). |
| 4 | Side-by-side reconciliation for problems, medications, allergies, immunizations, notes, and PMH. Items are new, duplicate, conflicting, or discontinued. A provider can accept, reject, edit, or accept/reject every new line in a section. The summary is rule-built. With `ANTHROPIC_API_KEY` set, Claude writes it; if the key is rejected or the call fails, the page shows the rule-built summary. |
| 5 | SMART on FHIR launch (EHR and standalone, PKCE S256), verified against the in-repo mock servers. The Epic and Oracle Health sandbox runs (`docs/EPIC_SANDBOX.md`, `docs/ORACLE_SANDBOX.md`) are still outstanding. |
| 6 | Roles, encryption at rest, audit hash chain, rate limits, CSP, and an accessibility check. |
| 7 | A provider can approve a dry-run transfer and send that exact bundle. Loopback (`pnpm mock:ehrb`) works with no extra flag. A remote EHR needs `TRANSFER_<NAME>_REMOTE=1` and stays HTTPS-only. From a SMART launch, Commit writes accepted reconcile lines when the server allows it; otherwise they stay in the export package. |

Still mock or synthetic: every seeded patient is a Synthea fixture; SMART launch and transfer delivery in tests talk to `tests/mock-smart` (`pnpm mock:smart`, `pnpm mock:ehrb`); no Epic or Oracle Health sandbox run is recorded here; Claude is optional and unused unless a key is set. `/intake` accepts a FHIR bundle, NDJSON, or C-CDA file (synthetic only). `/review` is the mapping review queue. A remote receiving EHR is off until `TRANSFER_<NAME>_REMOTE=1`.

Open `/reconcile` in demo mode, or launch from the mock EHR and choose an outside record. The chart comparison covers medications, allergies, problems, immunizations, and notes. Accept, reject, and edit are provider-only and audited. Commit, on a launch, posts the accepted FHIR writes the server declares and leaves the rest in the downloadable package.

## Quick start

Needs Node 22, pnpm 10, and Postgres 16.

```sh
cp .env.example .env      # set DATABASE_URL; generate DATA_KEYS if you want encryption at rest
pnpm install
pnpm db:deploy && pnpm db:seed
pnpm dev                  # http://localhost:3000/demo  (upload at /intake, review at /review, reconcile at /reconcile)
pnpm test                 # unit + database (database tests need DATABASE_URL)
pnpm test:e2e             # Playwright; installs browsers with `pnpm exec playwright install chromium`
pnpm lint && pnpm typecheck
```

`pnpm db:seed` and the web server have to share the same `DATA_KEYS`. Seed seals `source_records.raw_text` and stored transfer bundles with that key. A server started with a different key (or with the variable empty after a sealed seed) cannot open those rows: reads throw `No data key "<id>"`. Put the key in `.env` and start both commands from that file. With `DATA_KEYS` unset, development stores plaintext, which still opens. A production build refuses to store patient text without `DATA_KEYS`.

More commands are in `CLAUDE.md`. Design decisions are in `docs/DECISIONS.md`, and findings are in `docs/NOTES.md`.

A public synthetic demo on Vercel is `docs/DEPLOY.md`. Epic and Oracle Health sandbox registration is `docs/SANDBOX.md`. Self-hosting with Docker, backups, key rotation, and the audit runbook is `docs/OPERATIONS.md`.

```sh
docker compose up --build          # Postgres, migrate, Synthea seed, app on :3010
pnpm secrets                       # print DATA_KEYS and SESSION_SECRET
pnpm audit:verify                  # hash-chain check
pnpm crypt:rotate                  # re-seal rows after DATA_KEY_ID moves
```

`GET /api/health` is liveness. `GET /api/ready` checks the database and, in production, `DATA_KEYS`. Set `DEMO_MODE=0` before an Epic or Oracle sandbox launch; demo mode refuses every non-loopback FHIR server.

## Environment

Copy `.env.example` and fill in what you use. Empty values are fine for a local demo of the seeded patients.

| Variable | Role |
| --- | --- |
| `DATABASE_URL` | Postgres. Local, CI, or Supabase (use the pooled URL). |
| `DATA_KEYS`, `DATA_KEY_ID` | `id:base64` keys for AES-256-GCM at rest. Same value for seed and the server. `DATA_KEY_ID` selects the key new rows use. |
| `DEMO_MODE` | `1` opens seeded Synthea patients without a launch. Unset: on in development, off in a production build. |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | Optional Claude summary. Empty: rule-built summary, no network. A rejected key falls back to the rule-built summary. |
| `SMART_SERVERS` and `SMART_<NAME>_*` | One public-client registration per EHR (iss, client id, optional scopes and frame ancestors). An iss outside this list is refused. |
| `SMART_CLIENT_ID`, `SMART_ISS`, `SMART_SCOPE` | Single-server form, used when `SMART_SERVERS` is empty (the local mock). |
| `SMART_REDIRECT_URI` | Must match the registration. Default `http://localhost:3000/smart/callback`. |
| `SESSION_SECRET` | Seals SMART tokens. 32 or more random bytes. |
| `SESSION_COOKIE_SAMESITE` | `none` only for an EHR that opens the app in a cross-site iframe (HTTPS). Default Lax. |
| `TRANSFER_TARGETS`, `TRANSFER_<NAME>_URL`, `TRANSFER_<NAME>_LABEL`, `TRANSFER_<NAME>_PROFILE` | Receiving EHRs. Loopback mock (`pnpm mock:ehrb` on port 4020) works with no extra flag. `PROFILE` is `us-core` (default), `epic`, or `oracle`. |
| `TRANSFER_<NAME>_REMOTE` | `1` allows that target's host over HTTPS. Private, loopback, and link-local addresses are still refused. Unset: remote send is off. |
| `TRANSFER_<NAME>_TOKEN_URL`, `TRANSFER_<NAME>_CLIENT_ID`, `TRANSFER_<NAME>_PRIVATE_KEY` or `TRANSFER_<NAME>_CLIENT_SECRET`, `TRANSFER_<NAME>_SCOPES` | Optional SMART Backend Services client credentials for a FHIR target. A private key is sent as an RS384 JWT. Bulk `$export` may call the same allowlisted hosts. |
| `TRANSFER_<NAME>_KIND` | `fhir` (default), `openemr`, or `openmrs`. OpenEMR and OpenMRS translate the approved bundle into that product's write API. Setup: `docs/OPENEMR_TARGET.md`, `docs/OPENMRS_TARGET.md`. |
| `TRANSFER_<NAME>_USERNAME`, `TRANSFER_<NAME>_PASSWORD` | OpenEMR password grant, or OpenMRS HTTP Basic. Not used for FHIR targets. |
| `TRUST_PROXY` | `1` behind a load balancer that sets `X-Forwarded-For`, so per-IP rate limits see the client. |

## Prepare for EHR review

Epic and Oracle Health both review an app before it can run against real patients. These steps get MediSync ready.
Facts about their programs are unverified: fhir.epic.com and the Oracle Health hosts were blocked from the build
container (`docs/NOTES.md`). Check each one on their sites.

1. Finish the Phase 5 sandbox runs in `docs/EPIC_SANDBOX.md` and `docs/ORACLE_SANDBOX.md`, and commit the write-back
   reports they produce. Reviewers ask what an app reads and writes, and the reports answer the write half.
2. Collect the registration facts a reviewer asks for:
   - Launch URL `https://<host>/smart/launch` and redirect URI `https://<host>/smart/callback`. MediSync is a public
     client and requires PKCE S256.
   - Scopes: `launch` (or `launch/patient`), `openid fhirUser`, and `patient/<Type>.read` for the types MediSync
     reads. Epic and the SMART Health IT sandbox use those. An Oracle Health SMART v2 provider app grants
     `user/<Type>.crus` instead; the `oracle-secure` and `oracle-open` presets request that set, and
     `SMART_ORACLE_SCOPE` replaces it (`docs/SANDBOX.md`). MediSync asks for no `offline_access`.
   - Data handling: the chart read at launch is stored as received (encrypted) with a canonical copy, every read and
     write is audited, and nothing is written to the EHR. Write-back is a dry run that a provider downloads.
3. Set the production settings. `.env.example` explains each one.

   | Variable | Production value |
   | --- | --- |
   | `DEMO_MODE` | `0` or unset, so the seeded demo patients are closed |
   | `DATA_KEYS`, `DATA_KEY_ID` | data keys from your secret manager; without them, ingest refuses to store records |
   | `SESSION_SECRET` | 32 or more random bytes |
   | `TRUST_PROXY` | `1` behind a load balancer that sets `X-Forwarded-For` |
   | `SMART_<NAME>_FRAME_ANCESTORS` | the EHR origins allowed to frame the app (default: the origin of its iss) |
   | `SESSION_COOKIE_SAMESITE` | `none` only if an EHR opens the app in a cross-site iframe |

4. Grant roles. Each SMART user is a provider (Practitioner) or a viewer by default. To let someone export the
   audit log, run `pnpm roles list` and then `pnpm roles grant smart:<fhirUser> admin`.
5. Gather the evidence: `docs/SECURITY.md`, a verified audit export (`pnpm audit:export --out audit.ndjson`), and a
   green CI run (unit, database, browser and accessibility tests).
6. Close the deferred items in `docs/SECURITY.md` that a reviewer asks about first: the BAA and HIPAA work (38),
   key management (16), database encryption and TLS (14), and a penetration test (39).
7. Submit. For Epic, the path is an Epic on FHIR app registration, then a Showroom listing with Epic's vendor review.
   For Oracle Health, start from the app registered in its code console. Both paths are unverified.

## Claude skills

Project skills live in `.claude/skills/`. Claude Code loads each `<name>/SKILL.md`.

- **apple-design** — `.claude/skills/apple-design/` ([emilkowalski/skills](https://github.com/emilkowalski/skills))
- **ponytail** — `.claude/skills/ponytail/`, plus `ponytail-review`, `ponytail-audit`, `ponytail-debt`, `ponytail-gain`, and `ponytail-help` ([DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail))
- **pstack** — `.claude/skills/pstack/<skill>/`, with a link at `.claude/skills/<skill>/` so Claude Code discovers each skill ([michael-denyer/pstack-claude](https://github.com/michael-denyer/pstack-claude))
- **Anthropic example skills** — `.claude/skills/<name>/` for the Apache-2.0 example-skills set ([anthropics/skills](https://github.com/anthropics/skills)): algorithmic-art, brand-guidelines, canvas-design, doc-coauthoring, frontend-design, internal-comms, mcp-builder, skill-creator, slack-gif-creator, theme-factory, web-artifacts-builder, webapp-testing

The document skills (`docx`, `pdf`, `pptx`, `xlsx`) are not in this tree. Their upstream LICENSE.txt forbids copying them outside Anthropic services and distributing those copies.
