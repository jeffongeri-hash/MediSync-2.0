# Notes (spec lookups and environment findings; record once, don't re-fetch)

## Reality checks from BUILD_PLAN (status as of 2026-10-09)
Not yet verified against primary sources: fhir.epic.com, hl7.org and healthit.gov were blocked by the
build container's network policy. Re-check when those hosts are reachable, and no later than Phase 5.
- Epic on FHIR / Showroom listing: unverified. Build against the free sandbox only (per plan).
- Epic write-back: unverified. A secondary search turned up only third-party and 2022 forum sources. They
  suggest Create exists for a limited set (AllergyIntolerance, Observation, DocumentReference; Condition is
  conflicting). Phase 5: read the sandbox CapabilityStatement (`GET {iss}/metadata`) and record exact results here.
  Sources (secondary): https://chat-archive.fhir.org/stream/179166-implementers/topic/EPIC.20FHIR.20rest.20API.html ,
  https://central.ballerina.io/ballerinax/health.clients.fhir.epic/1.0.2
- Bulk Data ($export, NDJSON), C-CDA, USCDI, TEFCA: standard; versions unverified (check the Bulk Data IG and
  SMART App Launch v2 PKCE/scope rules before Phase 5). Phase 1 NDJSON follows the general convention (one
  resource type per file, literal `Type/id` references) without an IG check: hl7.org still blocked on 2026-10-10.
- C-CDA OID -> FHIR system URIs (`src/ingest/ccda/datatypes.ts`) and the US Core race/ethnicity extension shape
  are from memory of FHIR R4 / US Core, not checked against hl7.org. Verify when reachable.
- Compliance (HIPAA, BAAs incl. AI vendor, SOC 2, Epic security review): later phases, unchanged.

## Synthea
- Jar: `master-branch-latest`, pinned by sha256 in `scripts/synthea.sh`. Run with UTF-8 flags, otherwise
  patients with non-ASCII names (e.g. "Jesús") silently fail to export.
- Seed 3, 3 years of history: 10 alive patients, 4 with AllergyIntolerance, all with MedicationRequest,
  ~13 MB total. Seed 42 had zero allergies at any history length, so it was dropped.
- Bundles are `type: transaction` with `urn:uuid:` fullUrls. Organization/Practitioner references are
  conditional (`Organization?identifier=...`), resolved by the separate hospitalInformation*/practitionerInformation*
  bundles (stored as source records with no patient).
- Synthea emits one DocumentReference per Encounter, and heavy Claim/ExplanationOfBenefit volume.
- Names carry digits (Corie618) by design, which marks them as synthetic.
- FHIR output verified byte-identical across two runs (same jar, seed, reference date). C-CDA not checked.
- C-CDA (Phase 1 findings): entry `<id root>` equals the FHIR resource id; timestamps carry no UTC offset but match
  the bundles' UTC times; 35 result values are the literal placeholder `{entry.value}` (Synthea template bug, now
  a WARNING); survey scores appear in both Results and Functional Status (46 WARNING duplicates); encounters have
  no class or status; Plan of Care sections are empty. C-CDA has 734 Observations vs 843 in the bundles.

## Tooling
- Prisma 7: connection URL lives in `prisma.config.ts`; the client needs the `@prisma/adapter-pg` driver
  adapter; the generated client is in `src/generated/prisma` (gitignored, built on `postinstall`).
- Prisma 7 `migrate dev` did not regenerate the client here; run `pnpm db:generate` after a schema change.
- `next dev` writes AGENTS.md (Next.js agent notes) and re-creates it if deleted, so it is committed.
- Playwright pinned to 1.56.1 to match the container's preinstalled Chromium (revision 1194).

## Terminology (Phase 2, 2026-10-10)
- Blocked by the network policy: rxnav.nlm.nih.gov, uts-ws.nlm.nih.gov, clinicaltables.nlm.nih.gov, ucum.nlm.nih.gov. Local tables only.
  Re-verify the code tables and the SNOMED CT to ICD-10-CM crosswalk (NLM's official map) when reachable, no later than Phase 5.
- Crosswalk targets reflect ICD-10-CM changes recalled from memory (M54.50 from FY2022, Z59.82 from FY2023, Z59.10 from FY2024): verify.
- Code tables were curated from the fixtures' own codes, so fixture primary-code coverage is 100% by construction (see
  docs/reports/phase2-mapping.md). All 126 SNOMED CT and 93 LOINC fixture codes pass their check digits.
- Synthea: 9 MedicationRequests use medicationReference to a Medication (2 RxNorm codes); C-CDA carries the RxNorm
  directly, as MedicationStatement under the same id. Every NDJSON and C-CDA row shares an id with a Bundle row, so
  the code + day dedupe fallback is exercised only by unit tests.
- C-CDA Encounter.class is still v3 NullFlavor UNK (Phase 1 gap, unchanged); the linked Bundle Encounter has the class.

## Tooling (Phase 2)
- Prisma refuses `migrate reset` without explicit user consent; seed a fresh database instead.
- `.prettierrc.json` sets printWidth 100, but Phase 1 code was not formatted with it: run Prettier on new files only.

## US Core export (Phase 3, 2026-10-11)
- hl7.org still blocked. From memory and unverified: the US Core 6.1.0 profile URLs, the profile chosen per resource (vital-sign LOINC to profile,
  survey to screening-assessment, exam to simple-observation), mandatory vs must-support elements, and the Provenance participant-type code systems.
  Verify against the IG, and run the official FHIR validator on an exported bundle, when reachable and no later than Phase 5.
- Checked as must-support only because recall of their cardinality is uncertain: MedicationRequest.authoredOn and requester, Observation.effective[x]
  outside vital signs, Procedure.performed[x], DocumentReference.date and author.
- Seeded data: all 10 patients export with nothing excluded, at 92.5% to 97.5% completeness. Every lost element is a Practitioner, Location or
  Organization reference: those resources exist only raw, in the hospitalInformation and practitionerInformation bundles. Adding them to the
  canonical model would close most of the gap.
- C-CDA duplicates carry AllergyIntolerance onset and reaction.severity that the Bundle primary lacks (reported, not merged). C-CDA
  MedicationStatement duplicates of a MedicationRequest are not compared element by element.
- Synthea Bundle codings already have canonical system URIs, displays and UCUM codes, so the seeded export shows no normalization changes; the
  export fixture (fixtures/export) covers those paths.

## Reconciliation + AI (Phase 4, 2026-10-11)
- api.anthropic.com is reachable from the build container (unauthenticated `GET /v1/models` returns 401), but no ANTHROPIC_API_KEY
  is configured, so no live call has been made. The live path (`anthropicResponder`) is covered only by a mocked-client test.
- Anthropic SDK 0.133 (from the bundled claude-api reference, not fetched): Sonnet 5.5 rejects forced `tool_choice` (any/tool) with a 400,
  so structured output goes through `output_config.format` (`betaZodOutputFormat`, passed to `beta.messages.create` and parsed by our
  own validator). `fallbacks: "default"` needs beta `server-side-fallback-2026-07-01`; the serving model is recorded (`servedModel`).
- Not verified live: that `fallbacks: "default"`, `output_config.format` and streaming are accepted together. Run
  `pnpm eval --live --cases case-01` first; a 400 is recorded with the API's message.
- Prompt size over the 20 cases: about 265k characters (roughly 76k input tokens) in total, about 7.6k tokens for the largest case.
- Seeded data findings: C-CDA MedicationStatements are always `completed`, so every active Bundle MedicationRequest shows a status
  conflict; C-CDA copies add allergy onset and reaction severity, and medication dose and end dates (reported as `adds_detail`).
  The seeded data has no therapeutic duplication or allergy-medication conflict among active rows; the eval injects them.
- Phase 3 gaps, now surfaced by reconcile: C-CDA allergy onset and reaction severity show as `adds_detail` on the paired line,
  and C-CDA MedicationStatements are compared with their Bundle MedicationRequest on status, start, end and dose. Still not merged.

## SMART launch (Phase 5, 2026-10-12)
- Still blocked from the build container: every fhir.epic.com path tried (`/metadata`, `/.well-known/smart-configuration`,
  `/oauth2/authorize`, `/oauth2/token` under interconnect-fhir-oauth) fails with proxy CONNECT 403; hl7.org and build.fhir.org
  also 403, so SMART App Launch v2 rules were not re-checked. SMART_CLIENT_ID is not set. Node's fetch here does not use
  HTTPS_PROXY (ENOTFOUND), so `pnpm smart:capability` must run where fhir.epic.com resolves.
- Epic write-back: NOT yet documented from Epic's CapabilityStatement. Pending the manual run in docs/EPIC_SANDBOX.md, which
  writes docs/reports/phase5-writeback-epic-sandbox.md (+ raw JSON). The secondary-source guesses above stay unverified.
- fhirclient 3.0.0: entry points `browser`, `node` (Node req/res) and `hapi` only; `types/types.d.ts` is missing from the
  package, so its public types resolve to `any` (skipLibCheck). `ready()` takes `state` from the URL and looks it up in the
  storage we give it, so binding a launch to the browser comes from the per-cookie storage.
- From memory, unverified against Epic: scope style (SMART v1 `.read` assumed; Epic may grant per its app registration
  regardless), whether Condition search needs `category`, that S256 is listed in `code_challenge_methods_supported`, the
  format of the id_token `fhirUser` claim, that a `http://localhost` redirect URI is accepted for non-production clients,
  and whether the sandbox launches the app in a cross-site iframe (a SameSite=Lax cookie would then not reach the callback).
- Verified only against the test mock (tests/mock-smart): EHR + standalone launch, PKCE, state binding, paging, partial
  read failure, the reconcile flow inside the launch and the dry-run write-back (tests/db/smart.test.ts, tests/e2e/smart.spec.ts).

## Oracle Health sandbox (Phase 5, 2026-10-12)
- Blocked by the network policy (proxy CONNECT 403): fhir-ehr-code.cerner.com, fhir-open.cerner.com, authorization.cerner.com,
  code-console.cerner.com, fhir.cerner.com, docs.oracle.com. Nothing about Oracle Health was verified from here.
- From memory, unverified: sandbox iss `https://fhir-ehr-code.cerner.com/r4/ec2458f2-1e24-41c8-b71b-0e701af7583d` (secure
  tenant; fhir-open.cerner.com is the unauthenticated twin and is not a SMART server); authorization on authorization.cerner.com;
  SMART v1 and v2 scopes both accepted; provider apps may need `user/` instead of `patient/` scopes; Medication may not be a
  separately readable resource (MedicationRequest carries medicationCodeableConcept); PKCE S256 advertised for public clients.
- Write-back: NOT documented. Pending docs/ORACLE_SANDBOX.md step 6 (docs/reports/phase5-writeback-oracle-sandbox.md).
- Verified only against two mock servers with separate client ids (tests/db/smart.test.ts, tests/e2e/smart.spec.ts).

## Hardening (Phase 6, 2026-10-15)
- Next 16 (from its bundled docs in `node_modules/next/dist/docs/`, not the web): middleware is renamed `proxy.ts` and runs
  on the Node.js runtime; a nonce CSP needs dynamic rendering, so the root layout is `force-dynamic`.
- fhirclient 3 `getFhirUser()` keeps only the last two path segments of the claim (`Practitioner/<id>`), so two EHRs
  could produce the same actor. Phase 6 reads the verified claim itself and stores it absolute.
- Postgres: `ORDER BY id` after `id::text AS "id"` sorts by the text alias (1, 10, 100). Qualify the column
  (`audit_log.id`) when a query renames it.
- Playwright: its TSX transform turns JSX inside imported app components into its own objects, and it cannot load the
  generated Prisma client (ESM). The e2e tests reach the database through the `pnpm roles` CLI instead.
- @axe-core/playwright 4.10.2: axe's stylesheet preload fetches cross-origin CSS (Google Fonts) and trips
  `connect-src 'self'`. The a11y spec turns preload off and checks the page's own CSP report before axe runs.
- `pnpm audit --prod` (2026-10-15): 3 advisories, all in the Prisma CLI's dependencies (`deepmerge-ts` < 8, `mysql2`
  < 3.23.1). Not on the request path; see docs/SECURITY.md item 37.
- Prettier on an existing file reformats unrelated lines and can move `@ts-expect-error` comments off their target
  (it broke `src/audit/audit.test.ts` once). Format new files only.
- Unverified, pending the sandbox runs: which hosts serve Epic's and Oracle Health's id_token issuer and JWKS (Phase 6
  trusts the FHIR server's and the token endpoint's origins), whether either sandbox frames the app (and from which
  origin; Oracle's code console is from memory `https://code-console.cerner.com`), and whether `fhirUser` is absolute.

## Dependency and CI cleanup (2026-12-09)
- `pnpm audit --prod` before this pass: 24 advisories (3 critical, 7 high, 11 moderate, 3 low). After Next 16.4.6,
  Zod 4.6.7, fast-xml-parser 5.12.1, Prisma 7.10.1, and the pnpm overrides in package.json, prod reports none.
  This supersedes the 2026-10-15 count above. A full `pnpm audit` still reports 2 moderate `minimatch` issues under
  `eslint-config-next` (the lint toolchain only).
- Next 16.5.1 is the current latest minor. This tree stays on 16.4.6, the latest 16.4 patch, which includes the
  16.4.1 RCE fixes and the 16.4.5 fixes.
- CI run 45722652839 failed in `playwright install --with-deps`: Playwright 1.56.1 has no chromium build for
  `ubuntu26.04-x64` (`ubuntu-latest` that day). `@playwright/test` 1.65.2 lists that host in its dependency map.
- `claude/new-session-gkirre` (d27bbb8), phase 5 (f40cda5) and phase 6 (bec4852) are linear ancestors of
  `claude/phase-7-trial`. `origin/cursor/add-claude-skills-d700` (5d9e4df) is not; that skills commit was merged
  into phase 6 (df38a34).

## Notes, target profiles, and Bulk Data (2026-12-09)
- DocumentReference and DiagnosticReport attachment bytes are sealed in `attachments` (same AES-256-GCM pattern as
  raw_text). Canonical JSON keeps `urn:medisync:attachment:<sha256>` only.
- Output profiles: `TRANSFER_<NAME>_PROFILE` = `us-core` (default), `epic`, or `oracle`. Epic's public document-write
  examples use a Binary the DocumentReference points at. Oracle Health's examples keep the bytes inline. Both are
  from memory of public docs; the Epic and Oracle sandboxes were not re-checked. US Core stays the baseline.
- C-CDA: the six US Core clinical-note LOINC sections become DocumentReferences, and the whole document is stored as
  an `application/xml` attachment (LOINC 34133-9). Note Activity (4.202), Health Concern Act (4.132), Procedure
  Activity Act (4.13) and Observation (4.12), and social history (4.38, 4.78) are mapped. Fixture:
  `fixtures/ingest/ccda-wider.xml`. Unknown templates stay `unmapped_section`.
- Bulk Data Patient/$export accepts loopback, or a host of a `TRANSFER_*` target with `REMOTE=1`, through the same
  SSRF checks as send.
- Official HL7 validator: CI downloads `validator_cli.jar` 6.6.2 (cached with `~/.fhir`) and runs
  `scripts/validate-profiles.sh` on three small exported bundles with `-ig hl7.fhir.us.core#6.1.0 -tx n/a`.
  tx.fhir.org rejects this jar's `cache-id` parameter, so a missing BCP-13 mime check is not a failure.
  Any other error is. The UMLS-licensed SNOMED to ICD-10-CM map is still not vendored.

## Oracle MedicationRequest create (2026-12-13)
- Source: https://docs.oracle.com/en/industries/health/millennium-platform-apis/mfrap/op-medicationrequest-post.html
  (fhir.cerner.com now returns a marketing page). Required: `status` `active`, `intent` `order` or `plan`,
  `reportedBoolean` `true`, medication text or one coding, Patient `subject`. `requester`, `category`,
  `authoredOn`, and `courseOfTherapyType` are not create fields. `dosageInstruction` once; route, site, and
  timing code are coding-only; `doseAndRate` is one SimpleQuantity or omitted; `dispenseRequest.quantity` has no unit.

## Transfer usability, first slice (2026-12-09)
- Shipped: `/intake` (bundle, NDJSON, C-CDA; reject before store when the file has no resources) and `/review`
  (open mapping issues; provider resolve or ignore). Uploads are rate-limited and audited. Remote transfer targets
  stay refused.
- Deferred: a Bulk Data `$export` client; replacing the fixture-built terminology tables (the ICD-10-CM crosswalk
  covers about 56% of seeded SNOMED CT conditions; NLM's official map needs a UMLS license, so it is not vendored);
  the official HL7 FHIR validator (Java; hl7.org was blocked from the build container); C-CDA templates beyond the
  Synthea sections (unknown templates stay `unmapped_section`); an allowlisted remote receiving-EHR path.

## OpenEMR 7.0.3 Standard API (2026-12-17)
- Source: https://github.com/openemr/openemr/blob/rel-703/API_README.md and `_rest_routes.inc.php` (standard routes).
  Password-grant example omits `client_secret` (confidential clients may use HTTP Basic). This app sends
  `client_id` and `client_secret` in the body, which a live 7.0.3 confidential client accepted.
- Live 7.0.3 rejects an allergy or medication `begdate` that is date-only or uses `T`. We send `YYYY-MM-DD HH:MM:SS`.
  Medical problems stay `YYYY-MM-DD`. Swagger examples show date-only for all three.
- Encounter create example returns `data.encounter` and `data.uuid`. A live 7.0.3 returned `data.eid` and `data.euuid`.
  We accept both. `pos_code` in the example is `0`; the live write used `11`.
- Vital units in the swagger schema: weight lb, height inches, temperature F.
- Standard immunization route is GET `/api/immunization` only. No clinical create for Immunization.
- `list_options` sex is Male and Female. Race option ids include `white` and `Asian` (capital A). Ethnicity is
  `hisp_or_latin` / `not_hisp_or_latin`. Notes on those rows are the CDC codes.
- A patient with no medication rows: `GET /api/patient/{pid}/medication` is HTTP 404 with body `null` (PHP notice
  `Undefined variable $muuid`). The same 404 happens for an empty list on the other list GETs. Treat that as no rows.

## OpenMRS reference application 3.4.0 (2026-12-17)
- Writes follow a live instance at `http://localhost:8400/openmrs` (admin user, FHIR2 + REST). Patient create is
  FHIR2 after an idgen identifier. AllergyIntolerance FHIR create is not used; allergies go to the REST allergy
  resource with the non-coded allergen. Medications are drug orders and need an encounter.
- Runtime lookup: location tag `Login Location`, visit type Facility Visit, encounter type Visit Note, provider
  Super User (then the username), encounter role Clinician, idgen source whose name contains OpenMRS ID,
  patient identifier type OpenMRS ID, care setting Outpatient, and `allergy.concept.*` system settings.
  Empty lookups use the reference-application uuids in `OPENMRS_FALLBACK`.
- Unmatched drugs are listed in the visit note and reported as `noted, not ordered`. They are not a failed job.
- Epic medication titles (`levothyroxine (SYNTHROID) 75 MCG PO TABS`) are matched to OpenMRS names
  (`Levothyroxine 75 micrograms`) by generic plus strength after dropping the parenthetical brand and dose-form words.
  `medicationReference.display` is the title when the bundle has no Medication resource.
