# Heavy-Chart Stress Test (synthetic)

Generated: 2026-12-25T04:09:51.054Z  
Patient: **Margaret900 StressTest** · MRN **SYN-STRESS-1000** · source system `stress-test` · DOB 1954-06-15 (age 72). Synthetic data only; isolated from demo and default live-snapshot patient selection.

## Seeded chart

- Canonical FHIR resources: **1092** (Patient 1, AllergyIntolerance 6, Observation 330, DocumentReference 640, Procedure 27, Condition 28, MedicationRequest 60)
- Cited chart items exposed to the sidebar engine: **1091** (uncapped loader; includes all 640 DocumentReference notes)
- Planted needles: Holter 6.4 s sinus pause; 4 mm pulmonary nodule on CT chest; flecainide stopped for QT prolongation (outside fax); ground-level bathroom fall; zolpidem discontinued for nighttime confusion.
- Deliberately absent: MRI brain, colonoscopy, hemoglobin A1c.

## Results

| Metric | Value |
|---|---|
| Accuracy | 16/16 |
| Needle-in-a-haystack (cited the planted note) | 5/5 |
| Missing-data abstention | 3/3 |
| Citation validity | 16/16 queries (69 citations) |
| Cold: Postgres load only — p50 / p95 / max | 15.77 / 25.66 / 36.63 ms |
| Cold: Postgres load + answer — p50 / p95 / max | 22.12 / 34.4 / 41.54 ms |
| Warm: pre-indexed cache + answer — p50 / p95 / max | 2.67 / 8.44 / 12.35 ms |
| Retrieval full scan — p50 / p95 | 7.08 / 8.42 ms |
| Retrieval inverted index — p50 / p95 | 0.2 / 5.83 ms |
| Indexed retrieval identical to full scan | 14/14 |
| Index build (one-time) / approx index size | 11.97 ms / 266 KB |

Latency samples: 25 repeats × 16 queries per mode. Deterministic engine only (no LLM calls).

## Queries

| ID | Kind | Question | Correct | Abstained | Citations | Citations valid | Answer excerpt |
|---|---|---|---|---|---|---|---|
| S1 | structured | Last troponin? | yes | no | 2 | yes | 42 ng/L HIGH · Dec 19, 2026 (elevated) / ↓ −9 ng/L from prior 51 ng/L (same day) |
| S2 | structured | Last NT-proBNP? | yes | no | 2 | yes | 1,480 pg/mL HIGH · Dec 20, 2026 / ↑ +270 pg/mL from prior 1,210 pg/mL (Dec 18, 2026) |
| S3 | structured | On blood thinners? | yes | no | 3 | yes | Yes — 3 antithrombotics / Clopidogrel 75 mg · Nov 21 / Apixaban 5 mg · Aug 10 |
| S4 | structured | Recent med changes? | yes | no | 6 | yes | 6 med changes (last 6 mo) / Started · Clopidogrel 75 mg · Nov 21 / Increased · Atorvastatin 80 mg · Nov 21 |
| S5 | structured | Allergies? | yes | no | 6 | yes | 6 documented allergies / Penicillin (Hives) / Sulfa drugs (Rash) |
| N1 | needle | What did the Holter monitor show? | yes | no | 1 | yes | Matched 1 grounded chart record for your question on Margaret900 StressTest: / • Imaging report — Dr. Owen Blake, MD (Radiology) (2024-01-13): IMAGING REPORT (SYNTHETIC STRESS TEST) Patient: Margaret900 StressTest   MRN: SYN-STRESS-1000   Date: 2024-01-13 Auth |
| N2 | needle | Is there a pulmonary nodule? | yes | no | 1 | yes | Matched 1 grounded chart record for your question on Margaret900 StressTest: / • Cardiology progress note — Dr. Lena Ortiz, MD (Cardiology) (2022-05-11): CARDIOLOGY PROGRESS NOTE (SYNTHETIC STRESS TEST) Patient: Margaret900 StressTest   MRN: SYN-STRESS-1000    |
| N3 | needle | Why was flecainide stopped? | yes | no | 2 | yes | Matched 2 grounded chart records for your question on Margaret900 StressTest: / • Flecainide 50 mg oral tablet: Stopped 2026-09-14 due to QT prolongation · Take as directed (FHIR) / • Imaging report — Dr. Owen Blake, MD (Radiology) (2020-07-13): IMAGING REPORT |
| N4 | needle | Did the patient have a fall? | yes | no | 1 | yes | Matched 1 grounded chart record for your question on Margaret900 StressTest: / • Primary care office visit — Dr. Priya Natarajan, MD (Family Medicine) (2025-03-24): PRIMARY CARE OFFICE VISIT (SYNTHETIC STRESS TEST) Patient: Margaret900 StressTest   MRN: SYN-ST |
| N5 | needle | Why was zolpidem discontinued? | yes | no | 2 | yes | Matched 2 grounded chart records for your question on Margaret900 StressTest: / • Zolpidem 5 mg oral tablet: Discontinued 2026-11-02 due to nighttime confusion · Take as directed (FHIR) / • Consult note — Dr. Marcus Lee, MD (Pulmonology) (2021-06-27): CONSULT  |
| H1 | handoff | Cardiology handoff summary | yes | no | 25 | yes | Cardiology handoff — cardiac risk summary (Non-ST elevation myocardial infarction (NSTEMI)): / • Active problems: Non-ST elevation myocardial infarction (NSTEMI); Heart failure with reduced ejection fraction; Atrial fibrillation; Coronary artery disease; Hyper |
| P1 | snapshot | Chest Pain Workup | yes | no | 9 | yes | Chest pain workup — troponin ↑ · NT-proBNP ↑ · 3 blood thinners / ⚠️ On 3 blood thinners including Apixaban (Eliquis) (DOAC) — review bleeding risk, reversal agents, and timing before urgent catheterization or procedures. Anticoagulant + antiplatelet combinati |
| P2 | snapshot | Fall & Beers Review | yes | no | 9 | yes | Fall workup — Clopidogrel + Apixaban + Aspirin · INR 1.2 · 0 Beers high-risk meds / ⚠️ On Clopidogrel 75 mg oral tablet + Apixaban 5 mg oral tablet + Aspirin 81 mg oral tablet (INR 1.2) — assess intracranial hemorrhage and surgical bleeding risk after a fall.  |
| A1 | abstention | What did the MRI brain show? | yes | yes | 0 | yes | Not documented in the available chart. No record matching “mri brain” was found. / • Available in this chart: allergies (6), labs (330), reports & procedures (667), problems (28), medications (60). Nothing was inferred for the missing item. |
| A2 | abstention | When was the last colonoscopy? | yes | yes | 0 | yes | Not documented in the available chart. No record matching “colonoscopy” was found. / • Available in this chart: allergies (6), labs (330), reports & procedures (667), problems (28), medications (60). Nothing was inferred for the missing item. |
| A3 | abstention | What is the most recent hemoglobin A1c? | yes | yes | 0 | yes | Not documented in the available chart. No record matching “a1c” was found. / • Available in this chart: allergies (6), labs (330), reports & procedures (667), problems (28), medications (60). Nothing was inferred for the missing item. |
