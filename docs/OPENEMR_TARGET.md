# OpenEMR receiving target

`TRANSFER_<NAME>_KIND=openemr` writes an approved US Core bundle into OpenEMR 7.0.3 through the Standard API.
OpenEMR's FHIR API does not create Condition, AllergyIntolerance, or MedicationRequest, and it does not accept a
transaction Bundle. The dry run is still a US Core bundle. Delivery translates it.

Loopback `http://localhost:8300` needs no `REMOTE` flag. Any other host follows the same HTTPS and SSRF rules as a
FHIR target. The password stays in the environment and is not written to the log, the audit row, or the delivery report.

## Run OpenEMR 7.0.3

```sh
docker run -d --name openemr-db -e MYSQL_ROOT_PASSWORD=root mariadb:10.11
docker run -d --name openemr -p 8300:80 --link openemr-db:mysql \
  -e MYSQL_HOST=mysql -e MYSQL_ROOT_PASS=root -e MYSQL_USER=openemr -e MYSQL_PASS=openemr \
  -e OE_USER=admin -e OE_PASS=pass openemr/openemr:7.0.3
```

After the first login, turn on the connectors (Administration → Config → Connectors), or set the globals:

- `rest_api` = 1
- `rest_fhir_api` = 1
- `oauth_password_grant` = 3

Register a confidential client at `/oauth2/default/registration`, then enable it:

```sql
UPDATE oauth_clients SET is_enabled = 1 WHERE client_id = '<client id>';
```

Password grant is off until `oauth_password_grant` is set. OpenEMR's own README shows the grant without `client_secret`
in the body. A confidential client on 7.0.3 also accepts `client_id` and `client_secret` in the form body, which is
what MediSync sends, plus `user_role=users`.

## Environment

Add the name to `TRANSFER_TARGETS` and set:

| Variable | Value |
| --- | --- |
| `TRANSFER_<NAME>_KIND` | `openemr` |
| `TRANSFER_<NAME>_URL` | `http://localhost:8300/apis/default` |
| `TRANSFER_<NAME>_TOKEN_URL` | `http://localhost:8300/oauth2/default/token` |
| `TRANSFER_<NAME>_CLIENT_ID` | the registered client id |
| `TRANSFER_<NAME>_CLIENT_SECRET` | the client secret |
| `TRANSFER_<NAME>_USERNAME` | an OpenEMR user, such as `admin` |
| `TRANSFER_<NAME>_PASSWORD` | that user's password |
| `TRANSFER_<NAME>_SCOPES` | `openid offline_access api:oemr user/patient.read user/patient.write user/medical_problem.read user/medical_problem.write user/allergy.read user/allergy.write user/medication.read user/medication.write user/encounter.read user/encounter.write user/soap_note.read user/soap_note.write user/vital.read user/vital.write` |
| `TRANSFER_<NAME>_LABEL` | optional label in the demo |
| `TRANSFER_<NAME>_PROFILE` | `us-core` (default). The dry run must use the same profile. |

Encounter site defaults match a fresh demo clinic: facility `Your Clinic Name Here`, `facility_id` 3,
`billing_facility` 3, `provider_id` 1, `pc_catid` 5, `pos_code` 11, class `AMB`. Override the install-specific ones
with `TRANSFER_<NAME>_FACILITY`, `_FACILITY_ID`, `_BILLING_FACILITY`, `_PROVIDER_ID`, and `_CATEGORY_ID`.

## What is written

| Bundle | OpenEMR | Match on re-send |
| --- | --- | --- |
| Patient | `POST /api/patient` | family name, given name, and `DOB` |
| Condition | `POST /api/patient/{uuid}/medical_problem` | title |
| AllergyIntolerance | `POST /api/patient/{uuid}/allergy` | title. `begdate` is `YYYY-MM-DD HH:MM:SS` |
| MedicationRequest, MedicationStatement | `POST /api/patient/{pid}/medication` | title. Numeric pid, not the uuid. A 404 with a null body from the list GET means the list is empty |
| one encounter | `POST /api/patient/{uuid}/encounter` | not deduped. Reason `MediSync transfer from <source>` |
| SOAP note | `POST /api/patient/{pid}/encounter/{eid}/soap_note` | not deduped. Source, pluralized counts, documents as counts by type |
| latest vital set | `POST /api/patient/{pid}/encounter/{eid}/vital` | weight in lb, height in inches, temperature in F |

Problems prefer an ICD-10-CM code (`ICD10:I10`), then SNOMED CT (`SNOMED-CT:…`). Allergy and medication `diagnosis`
is sent empty. `entered-in-error` rows are not written. A second send of the same patient skips rows whose title
is already on that chart. Each send still adds one encounter and one SOAP note, so a retry after a partial failure
does not duplicate problems, allergies, or medications, and it does add another transfer note.

The job's `delivery.outcomes` has one row per write: `created`, `skipped-duplicate`, or `failed` plus the HTTP
status. Titles and note text are not stored there. The demo shows the counts.

## Not written

- Immunization. The 7.0.3 standard route is GET `/api/immunization` only. Names are listed in the plan section.
- Lab and other Observations that are not a convertible vital sign. The latest vital set is one form.
- Procedure, DiagnosticReport, and the source Encounter resources. Counts are in the SOAP assessment.
- DocumentReference bytes. Titles and text excerpts are in the SOAP objective. There is no document upload.
- Patient identifiers, including SSN and the source MRN.
- A medication title comes from the codeable concept, else the bundled Medication, else `medicationReference.display`.
  Epic requests often have only that display.
- `stopped` and `completed` medications are posted with `enddate` set to the transfer day when the source has no end,
  and their titles are repeated in the SOAP plan so they are not left active.
- Sex other than male or female is sent as `Unknown`. A stock sex list only has Male and Female, so that write can
  fail with HTTP 400 and is recorded as a failed patient.
- Race and ethnicity only when the CDC code maps to a stock list option (`white`, `Asian`, `hisp_or_latin`, …).
