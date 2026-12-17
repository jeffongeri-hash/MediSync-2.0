# OpenMRS receiving target

`TRANSFER_<NAME>_KIND=openmrs` writes an approved US Core bundle into OpenMRS 3 (reference application 3.4.0,
Platform 2.x with the FHIR2 and REST modules). The dry run is still a US Core bundle. Delivery translates it into
one call per resource.

Loopback `http://localhost:8400` needs no `REMOTE` flag. Any other host follows the same HTTPS and SSRF rules as a
FHIR target. The password is HTTP Basic (`username:password`). It is not written to the log, the audit row, or the
delivery report. There is no token URL.

## Environment

Add the name to `TRANSFER_TARGETS` and set:

| Variable | Value |
| --- | --- |
| `TRANSFER_<NAME>_KIND` | `openmrs` |
| `TRANSFER_<NAME>_URL` | `http://localhost:8400/openmrs` |
| `TRANSFER_<NAME>_USERNAME` | an OpenMRS user, such as `admin` |
| `TRANSFER_<NAME>_PASSWORD` | that user's password |
| `TRANSFER_<NAME>_LABEL` | optional label in the demo |
| `TRANSFER_<NAME>_PROFILE` | `us-core` (default). The dry run must use the same profile. |

The user needs these privileges: add patients, add visits and encounters, record allergies, and create drug orders.

## Reference data

These are read at send time. The id in parentheses is the reference-application fallback used when the search is empty.

| What | Lookup | Fallback |
| --- | --- | --- |
| Location | `GET /ws/rest/v1/location?tag=Login Location` | `44c3efb0-2583-4c80-a79e-1f756a03c0a1` |
| Identifier source | `GET /ws/rest/v1/idgen/identifiersource`, name contains OpenMRS ID | `8549f706-7e85-4c1d-9424-217d50a2988b` |
| Identifier type | `GET /ws/rest/v1/patientidentifiertype?q=OpenMRS ID` | `05a29f94-c0ed-11e2-94be-8c13b969e334` |
| Visit type | Facility Visit | `7b0f5697-27e3-40c4-8bae-f4049abfb4ed` |
| Encounter type | Visit Note | `d7151f82-c1f3-4152-a605-2f9ea7414a79` |
| Provider | display Super User, then the configured username | `2d470c7b-16e0-4cce-944e-549d7cec974f` |
| Encounter role | Clinician | `240b26f9-dd88-4172-823d-4a8bfeb7841f` |
| Care setting | Outpatient | `6f0c9a92-6f24-11e3-af88-005056821db0` |
| Allergy concepts | `allergy.concept.*` system settings | CIEL ids below |
| Note concept, tablet units | not looked up | `162169AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`, `1513AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA` |

Allergy fallbacks: other non-coded `5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`, mild `1498AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`,
moderate `1499AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`, severe `1500AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`, reaction other
`1067AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`.

## What is written

| Bundle | OpenMRS | Match on re-send |
| --- | --- | --- |
| Patient | idgen `POST .../identifier` with `{}`, then `POST /ws/fhir2/R4/Patient` | `family`, `given`, and `birthdate`. The source MRN is not sent |
| Condition | `POST /ws/rest/v1/condition` | `condition.coded` is the concept uuid when `GET /ws/rest/v1/concept?source=&code=` finds it. Otherwise `condition.nonCoded` is the source text, which is what the chart displays. Re-send matches `nonCoded` or the coded uuid/display |
| AllergyIntolerance | `POST /ws/rest/v1/patient/{uuid}/allergy` | allergen text. FHIR create is not used |
| Visit + note | `POST /ws/rest/v1/visit`, then `POST /ws/rest/v1/encounter` with a Visit Note | not deduped. One visit per send |
| MedicationRequest, MedicationStatement | `POST /ws/rest/v1/order` when a drug matches generic plus strength | drug uuid or the same generic and strength |

The encounter always includes `encounterProviders`. Without it OpenMRS stores a null provider. The note obs uses
concept Text of encounter note and summarizes the source, counts, document titles and text, immunizations, and any
medication that was not ordered.

A medication title comes from the codeable concept, else the bundled Medication, else `medicationReference.display`.
Drug search uses the generic name (`levothyroxine` from `levothyroxine (SYNTHROID) 75 MCG PO TABS`): the brand in
parentheses and dose-form words (PO, TABS, TABLET, CAPS, ER, and the like) are removed, and MCG matches microgram(s).
The order is placed only when a returned drug has that generic and strength. Otherwise the title is put in the visit
note and the outcome is `noted, not ordered`. `stopped` and `completed` medications are not ordered (`skipped-inactive`)
and are named in the note. A second send skips a patient, condition, allergy, or order that is already on the chart, and
still opens a new visit, so a noted medication is listed again.

Allergy category `medication` is `DRUG`, `food` is `FOOD`, and anything else (including biologic) is `ENVIRONMENT`.
Reaction severity and criticality `high` pick the CIEL severity. Missing severity is mild. The coded allergen and
the coded reaction are the non-coded "other" concepts, and the text is `nonCodedAllergen` / `reactionNonCoded`.

Datetimes are `YYYY-MM-DDTHH:mm:ss.000+0000`.

The job's `delivery.outcomes` has one row per write: `created`, `skipped-duplicate`, `failed` (with HTTP status),
or `noted, not ordered`. Names and note text are not stored there.

## Not written

- Immunization, Procedure, DiagnosticReport, lab Observations, and source Encounter resources. Counts, and
  immunization names, are in the visit note.
- Vitals. There is no vital-form write on this path.
- DocumentReference bytes. Titles and text excerpts are in the visit note.
- The source MRN and other patient identifiers. OpenMRS assigns a new OpenMRS ID.
- A medication whose name does not exactly match a drug record. It is noted, not ordered, including the sig.
- `entered-in-error` rows.
