# EHR vendors

MediSync reads a chart from one FHIR server, reconciles it, and writes accepted lines to the launching server. Each EHR is a profile in `src/ehr` (host match, SMART notes, and a write rule per resource). Adding another vendor is a new profile. It is not a new branch in the commit code.

Epic and Oracle Health still follow the server CapabilityStatement, and their write bodies are the ones the sandboxes already accept. eClinicalWorks and Veradigm follow their published FHIR docs. When a vendor does not accept a write, the reconcile screen says so and the line stays in the export package.

Discovery for every vendor is `{iss}/.well-known/smart-configuration`. Authorize and token URLs are not hardcoded.

## Capability

Read means the published FHIR API can search or read the resource. Write means MediSync will POST or PUT it. "Contract" means the vendor documents the write, but the public CapabilityStatement does not list it.

| Vendor | Condition | AllergyIntolerance | MedicationRequest | Observation | Immunization | Sandbox |
| --- | --- | --- | --- | --- | --- | --- |
| Epic | read; write if `/metadata` says so | read; write if `/metadata` says so | read; write if `/metadata` says so | not in the launch read; write if `/metadata` says so | read; write if `/metadata` says so | `fhir.epic.com`, open registration. See docs/EPIC_SANDBOX.md |
| Oracle Health | read; write if `/metadata` says so | read; update uses the allergy allow-list | read; write if `/metadata` says so | not in the launch read | read; write if `/metadata` says so | code-console tenant. See docs/ORACLE_SANDBOX.md |
| eClinicalWorks | read; create is contracted; no update | read; create is contracted; no update | read; create is contracted; no update | read (search needs a category); vital-sign create is contracted; no update | read; create and update are contracted | provider sandbox is EHR-launch only, after you register. healow patient sandbox practice `JAFJCD` is public |
| Veradigm (TouchWorks, Professional EHR, Sunrise) | read only | read only | read only | read only | read only | shared sandboxes after you register and email Veradigm for provider passwords |

MedicationStatement matches MedicationRequest: eCW create is contracted and update is not published; Veradigm is read-only. QuestionnaireResponse create on eCW follows `/metadata` (it is the one write the certified statement declares). Anything else on Epic, Oracle, or eCW follows `/metadata`. Anything on Veradigm stays in the export package.

`EHR_CONTRACTED_WRITES=1` sends an eCW contracted create when the required fields are present, even if `/metadata` omits it. It does not enable eCW updates that the docs do not publish, and it does not enable Veradigm writes.

## What each write keeps

Translation (`src/ehr/translate.ts`) points Patient references at the launched patient, turns every other reference into display text, strips `extension` and `modifierExtension`, and keeps SNOMED, ICD-10-CM, RxNorm, LOINC, and CVX on the clinical code fields. ICD-10 and SNOMED OIDs are rewritten to the FHIR R4 system URI. A code from another system is kept as text.

Epic and Oracle package builds do not use that filter. They still use `retarget`, and an Oracle allergy update still uses the allow-list (SNOMED only, one category, notes without an author, `If-Match` from `meta.versionId`). That is the behavior the live sandboxes already run.

eCW creates that are actually sent use the translation. Required fields, or the line stays in the export package:

| Resource | Required on the body MediSync would send |
| --- | --- |
| Condition | clinicalStatus, category, code, subject |
| AllergyIntolerance | clinicalStatus, code, patient |
| MedicationRequest | status, intent, medication, subject |
| MedicationStatement | status, medication, subject |
| Observation | status, category, code, subject |
| Immunization | status, vaccineCode, patient, occurrence (update does not require occurrence) |

## Epic

- Base: `https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4`
- Launch: EHR and standalone. Public client, PKCE S256. Non-production apps accept `http://localhost:3000/smart/callback`.
- Scopes: `patient/<Type>.read` unless `SMART_EPIC_SCOPE` is set.
- Registration: docs/EPIC_SANDBOX.md.

## Oracle Health (Cerner)

- Secure sandbox: `https://fhir-ehr-code.cerner.com/r4/ec2458f2-1e24-41c8-b71b-0e701af7583d`
- Open sandbox: `https://fhir-open.cerner.com/r4/ec2458f2-1e24-41c8-b71b-0e701af7583d` (not a SMART server).
- Provider apps grant `user/<Type>.crus`, not `patient/<Type>.read`. The `oracle-secure` and `oracle-open` presets send that set.
- Registration: docs/ORACLE_SANDBOX.md.

## eClinicalWorks

Sources: [eCW Connect documentation](https://fhir.eclinicalworks.com/ecwopendev/documentation), [portal](https://fhir.eclinicalworks.com/ecwopendev), [endpoint directory](https://fhir.eclinicalworks.com/ecwopendev/fhir-endpoints). Clinical creates are marked "Contract required" on that documentation page. The certified server's public CapabilityStatement does not list them; QuestionnaireResponse create is the write it does list.

- Provider base: `https://fhir4.eclinicalworks.com/fhir/r4/{practiceCode}`
- Patient (healow) base: `https://fhir4.healow.com/fhir/r4/{practiceCode}`
- healow sandbox practice code: `JAFJCD` (`SMART_ECW_PRESET=ecw-healow`)
- Using the healow host for a Connect provider app, or the other way around, fails at authorize before login.
- EHR launch does not accept a localhost redirect. Use a public HTTPS callback that matches `SMART_REDIRECT_URI`.
- Scopes you request must be a subset of the scopes on the registration. An unknown scope fails before login.
- Observation search requires a category. MediSync's launch read does not query Observation.
- USCDI v3 needs eCW 12.0.2.04000407 or 12.0.3.04009267 (or later). An older build returns "not supported" for those scopes.
- Published limit: 25 calls per minute per base URL, including authorize and token. HTTP 429 blocks the app for the rest of that minute.
- Write scopes are not self-serve. Email interop@eclinicalworks.com. The documentation says a signed contract is required before an app can be registered with those scopes.

### What you do to test eCW

1. Open https://fhir.eclinicalworks.com/ecwopendev and sign up. Use a developer account, not a healow patient login.
2. Register a provider SMART app. Public client, PKCE S256, no client secret. MediSync does not send a secret.
3. Set the redirect URI to your public `SMART_REDIRECT_URI` (for local Epic and Oracle this is `http://localhost:3000/smart/callback`; eCW EHR launch will reject localhost). Set the launch URL to the same origin's `/smart/launch`.
4. Request read scopes only, unless you already have the write contract: `patient/Patient.read`, `patient/Condition.read`, `patient/MedicationRequest.read`, `patient/Medication.read`, `patient/AllergyIntolerance.read`, `patient/Immunization.read`, `patient/DocumentReference.read`, `patient/Encounter.read`, plus `launch`, `openid`, and `fhirUser`. Register every scope you will send.
5. For sandbox EHR launch, use Launch on the app tile. The provider and staff profiles are created by the eCW Dev Portal team. The documentation says to ask FHIR Support for sandbox login credentials. They are not published.
6. Copy the issuer from the portal's Add Customer window. For a provider app it looks like `https://fhir4.eclinicalworks.com/fhir/r4/{practiceCode}`. Put that exact URL in `SMART_ECW_ISS`. Do not point a provider app at `fhir4.healow.com`.
7. In `.env` (never commit it):

```
SMART_SERVERS=epic,oracle,ecw
SMART_ECW_ISS=https://fhir4.eclinicalworks.com/fhir/r4/<practice_code>
SMART_ECW_CLIENT_ID=<client id from the portal>
SMART_REDIRECT_URI=<the public callback you registered>
```

The healow patient sandbox, if you only want to prove a read, is `SMART_ECW_PRESET=ecw-healow` plus your client id. It is not the provider write sandbox.

8. Leave `EHR_CONTRACTED_WRITES` unset until eCW has confirmed the write contract and you want MediSync to POST creates that `/metadata` does not list. Problem, allergy, and medication updates still stay in the export package.

## Veradigm (Allscripts)

Sources: [Process overview](https://developer.veradigm.com/content/fhir/ProcessOverview_index.html), [FHIR guide](https://developer.veradigm.com/Account/FhirGuide), [sandboxes](https://developer.allscripts.com/Content/fhir/FHIRSandboxes_index.html), [application testing](https://developer.allscripts.com/Fhir/FHIR_Sandboxes). The process overview says the Veradigm and Altera FHIR API is read-only. The FHIR guide says POST, PUT, and DELETE are not supported, and writes belong to the Unity API. MediSync does not call Unity.

Products covered here: TouchWorks EHR, Professional EHR, and Sunrise (Altera Sunrise Clinical Manager).

Provider sandbox bases published on those pages:

| Product | FHIR base (iss) | Authorize | Token | Preset |
| --- | --- | --- | --- | --- |
| TouchWorks R4, provider | `https://tw181unityfhir.intranet.open.allscripts.com/R4/fhir-veradigmtwr4` | `https://tw181unityfhir.open.allscripts.com/authorizationV2-veradigmtwr4/connect/authorize` | `https://tw181unityfhir.open.allscripts.com/authorizationV2-veradigmtwr4/connect/token` | `veradigm-touchworks` |
| Professional EHR, provider | `https://fhir.fhirpoint.open.allscripts.com/fhirroute/fhir/CustProProdSand201SMART` | `https://fhir.fhirpoint.open.allscripts.com/fhirroute/authorization/CustProProdSand201SMART/connect/authorize` | `https://fhir.fhirpoint.open.allscripts.com/fhirroute/authorization/CustProProdSand201SMART/connect/token` | `veradigm-professional` |
| Sunrise R4, provider | `https://scmfhirconnect.open.allscripts.com:4438/R4/fhir-VeradigmSCMR4` | `https://scmfhirconnect.open.allscripts.com:4438/authorizationV2-VeradigmSCMR4/connect/authorize` | `https://scmfhirconnect.open.allscripts.com:4438/authorizationV2-VeradigmSCMR4/connect/token` | `veradigm-sunrise` |

TouchWorks authorize and token are on a different host from the FHIR base. MediSync still discovers them from `{iss}/.well-known/smart-configuration`. If that document is missing, copy the iss from the credential email rather than guessing. The Professional URL above is the provider base on the sandboxes page; if the email names a different R4 iss, use the email.

Provider scope hint from the sandbox pages: `launch user/*.read`. The presets send one `user/<Type>.read` per type MediSync reads, so the registration can list them individually. Do not mix `patient/` and `user/` scopes on one app. Purpose of Use cannot be changed after production approval.

Patient sandbox logins are published (TouchWorks patient `allison.allscripts@tw181unityfhir.edu`). Provider passwords are not. MediSync is a provider app, so you need the provider account.

### What you do to test Veradigm

1. Sign up at https://developer.veradigm.com/. Accept the user agreement. This is the Veradigm Developer Program, formerly the Allscripts Developer Program.
2. On My Dashboard, My FHIR Applications, choose + and register an R4 app.
3. App Type: Provider. Client Type: Public (MediSync uses PKCE and does not send the client secret). Redirect URL: `http://localhost:3000/smart/callback` if you are running locally, and it must match `SMART_REDIRECT_URI`. Launch URL: `http://localhost:3000/smart/launch`. Their own example redirect is `http://localhost/callback`; use the MediSync one, with the port.
4. Set Purpose of Use to the provider treatment purpose. Read the definitions on that page before you save. It cannot be changed in production.
5. Select `user/` read scopes for Patient, Condition, MedicationRequest, Medication, AllergyIntolerance, Immunization, DocumentReference, and Encounter, plus `launch`, `openid`, and `fhirUser`. Do not select `patient/` scopes on this app.
6. Save. Copy the Client ID. Leave the secret out of the repo and out of `.env`. MediSync will not send it.
7. Email VeradigmConnect@veradigm.com and ask for shared provider credentials for the sandbox you picked (TouchWorks, Professional EHR, or Sunrise). Say you already registered the FHIR app and include the client id. They send the password. It is not on the public sandbox page.
8. In `.env`:

```
SMART_SERVERS=epic,oracle,veradigm
SMART_VERADIGM_PRESET=veradigm-touchworks
SMART_VERADIGM_CLIENT_ID=<client id from the portal>
SMART_REDIRECT_URI=http://localhost:3000/smart/callback
```

Set `SMART_VERADIGM_ISS` only when the credential email shows a different base than the preset. If you do, it replaces the preset iss.

9. Launch from http://localhost:3000/smart. Reads follow the granted scopes. Commit will not POST. The write-back section says Veradigm FHIR is read-only, and each accepted line stays in the export package.
