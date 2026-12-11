# Epic and Oracle Health sandboxes

Synthetic and vendor test patients only. Do not register this app against a production EHR, and do not use a real patient. `DEMO_MODE` must be `0` (or unset in production, which is off) or the app refuses every non-loopback FHIR server.

The app discovers authorize and token URLs from `{iss}/.well-known/smart-configuration`. It does not hardcode those endpoints. PKCE S256 is required.

Presets (`SMART_<NAME>_PRESET`) fill the issuer when `SMART_<NAME>_ISS` is empty:

| Preset | Issuer |
| --- | --- |
| `epic` | `https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4` |
| `oracle-secure` | `https://fhir-ehr-code.cerner.com/r4/ec2458f2-1e24-41c8-b71b-0e701af7583d` |
| `oracle-open` | `https://fhir-open.cerner.com/r4/ec2458f2-1e24-41c8-b71b-0e701af7583d` |
| `smart` | `https://launch.smarthealthit.org/v/r4/fhir` |

Confirm the Oracle tenant id in the code console. The value above is the public sandbox tenant and can change.

## 1. Shared settings

```sh
pnpm secrets
```

Put `DATA_KEYS`, `DATA_KEY_ID`, and `SESSION_SECRET` in `.env`. Then:

```
DEMO_MODE=0
SMART_REDIRECT_URI=http://localhost:3000/smart/callback
SMART_SERVERS=epic,oracle
```

Redirect URI and the EHR launch URL must match the registration character for character. For a host that is not localhost, use `https` so the session cookie is `Secure`. The cookie is always `HttpOnly`. `SameSite=Lax` unless you set `SESSION_COOKIE_SAMESITE=none` (HTTPS only, for an EHR iframe). Sessions last 8 hours and go idle after 30 minutes.

## 2. Epic (fhir.epic.com)

1. Sign in at https://fhir.epic.com and open Build Apps. Create a non-production app.
2. SMART on FHIR, FHIR R4. Incoming API: Patient, Condition, MedicationRequest, Medication, AllergyIntolerance, Encounter, Immunization, DocumentReference (read). Add write only for the resource types you will commit (Condition is the usual first one).
3. Public client for the clinician launch: no client secret. Redirect URI `http://localhost:3000/smart/callback`. Launch URL `http://localhost:3000/smart/launch`.
4. Copy the non-production client id. Epic can take time before a new client id works.
5. Backend services (bulk `$export` and system reads), if you need them: upload or point Epic at `https://<your host>/.well-known/jwks.json`. Set `SMART_BACKEND_PRIVATE_KEY` to the PEM (use `\n` for newlines). The app publishes the public JWK with `kid` `SMART_BACKEND_KID` (default `medisync`) and `alg` RS384. Epic's token URL is the `token_endpoint` from the sandbox smart-configuration.

```
SMART_EPIC_PRESET=epic
SMART_EPIC_CLIENT_ID=<non-production client id>
BULK_EXPORT_TOKEN_URL=<token_endpoint from smart-configuration>
BULK_EXPORT_CLIENT_ID=<backend client id>
BULK_EXPORT_PRIVATE_KEY=<same PEM>
BULK_EXPORT_SCOPES=system/Patient.read system/Condition.read system/DocumentReference.read
```

Test patients are listed on fhir.epic.com (Test Patients). One id Epic has published for tutorials is `erXuFYUfucBZaryVksYEcMg3`. Use the current list on their site if that id no longer resolves. Do not type a real MRN.

Standalone: `pnpm dev`, open http://localhost:3000/smart, choose Epic, sign in with a sandbox user, pick a test patient.

EHR launch: from the app page on fhir.epic.com, launch `http://localhost:3000/smart/launch` with a test patient.

## 3. Oracle Health (Cerner)

1. Open the Oracle Health code console (code-console.cerner.com). Create a provider app, FHIR R4, SMART v2.
2. Public client, PKCE. Redirect URI `http://localhost:3000/smart/callback`. Launch URI `http://localhost:3000/smart/launch`.
3. Grant the User product APIs (`user/<Type>.crus`) for Patient, Condition, MedicationRequest, AllergyIntolerance, Encounter, Immunization, and DocumentReference. Add Medication if the chart should resolve `Medication/{id}`. A newer Provider app does not grant SMART v1 `patient/*.read`. With those scopes Oracle returns only `fhirUser launch openid`, and Patient then fails with 403.
4. Copy the client id and the FHIR base the console shows.

The `oracle-secure` and `oracle-open` presets request this scope when `SMART_ORACLE_SCOPE` is empty. Set `SMART_ORACLE_SCOPE` to replace it (the value must match the registration):

```
SMART_ORACLE_SCOPE="user/Patient.crus user/Condition.crus user/MedicationRequest.crus user/AllergyIntolerance.crus user/Encounter.crus user/Immunization.crus user/DocumentReference.crus"
```

Add `user/Medication.crus` to that list when the registration includes Medication.

Secure sandbox (login):

```
SMART_ORACLE_PRESET=oracle-secure
SMART_ORACLE_CLIENT_ID=<client id>
SMART_ORACLE_ISS=<iss from the console, if it differs from the preset>
```

Open sandbox (no user login, limited writes):

```
SMART_ORACLE_PRESET=oracle-open
```

Patients come from the console's test-patient picker. The open endpoint is `fhir-open.cerner.com`; the secure one is `fhir-ehr-code.cerner.com`. Backend services use the same JWKS URL and `BULK_EXPORT_*` variables, with the token URL from that tenant's smart-configuration and system scopes the registration grants.

## 4. What you should see

The launch banner names the server, user, and patient. The chart read is capped so `/smart/callback` returns in about 20 seconds: a few searches at a time, 4 pages per search, 25 medication lookups, 8 seconds per request, and one fast retry on HTTP 504. A query that hits a cap or times out is marked in the Read at launch table (`capped (page_limit)`, `stopped (time_budget)`, or `timed out`) and the resources that arrived are still shown. Start reconciliation, pick a Synthea outside record, accept or reject lines, then Commit. Writes the sandbox CapabilityStatement declares are POSTed with the access token. A 401 refreshes once when the token response included a refresh token. Anything else stays in the export package. The page says how many were sent and how many were queued.

## 5. CI

The SMART Health IT job launches https://launch.smarthealthit.org headlessly (no secrets). Epic and Oracle steps run only when `SMART_EPIC_CLIENT_ID` or `SMART_ORACLE_CLIENT_ID` is set as a GitHub Actions secret; otherwise they skip. Those steps check smart-configuration and metadata. A full Epic or Oracle login still needs a person, because those sandboxes do not auto-approve.
