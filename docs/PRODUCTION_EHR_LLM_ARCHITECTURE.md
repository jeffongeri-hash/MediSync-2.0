# MediSync 2.0 — Production EHR Integration & Multi-LLM Benchmark Plan

**Status:** Saved architectural plan (ready to execute once `@MediSync LLM Lab` finishes training and live FHIR backend work starts)  
**Scope:** Turn the MediSync clinical AI sidebar into a fast, production-grade EHR app and systematically benchmark candidate LLMs to select the **lightest, most effective model**.  
**Data rule:** All development and benchmarking uses **synthetic clinical data only** (zero real PHI).

---

## Latency & Safety Targets

| Query Tier | Examples | Target Latency (p95) | Model Used |
| --- | --- | --- | --- |
| **Tier 1: Deterministic Structured FHIR** | Last troponin & delta, NT-proBNP (`33762-6`), blood thinners, 6-month med changes, 6-month procedures, allergies, specialty snapshots | **< 150 ms** | None (direct FHIR/SQL rules) |
| **Tier 2: Pre-Indexed Hybrid RAG + LLM** | Echo EF & wall motion, cath details, PT/OT mobility notes, scanned outside consults, multi-note synthesis | **< 1.5 s TTFT**, **< 3.0 s full** | Lightest passing clinical LLM |

---

## 1. EHR Integration Layer

1. **Primary (Real EHRs — Epic, Oracle Health / Cerner, eCW, Veradigm):**
   - Launch MediSync via **SMART on FHIR R4 EHR Launch** inside the EHR's native side-panel slot (same pattern used by Evidently in Epic App Orchard / Hyperdrive and Oracle Health CODE).
   - On chart open, the EHR passes a short-lived, patient-scoped OAuth 2.0 + PKCE token.
   - Read-only FHIR R4 scopes: `patient/Patient.read`, `Observation.read`, `MedicationRequest.read`, `Procedure.read`, `Condition.read`, `AllergyIntolerance.read`, `DiagnosticReport.read`, `DocumentReference.read`, `Immunization.read`.
2. **Fallback (Web EHRs without native SMART side panels):**
   - Collapsible embedded side panel (`app/embed/ehr/page.tsx`) injected via browser extension or reverse proxy, matching the current OpenEMR (`:8300`) and OpenMRS (`:8400`) demos.

---

## 2. Event-Driven Ingestion, OCR & Pre-Indexing Pipeline

The sidebar stays fast because **the LLM never reads the whole chart at query time**:

1. **On Chart Open / Background Delta Sync:**
   - Fetch structured FHIR R4 resources in parallel and normalize them into the canonical Postgres cache (`src/canonical/fhir.ts`) keyed by `(tenantId, patientId, lastSyncedAt)`.
   - Pull new or updated `DocumentReference` attachments (scanned PDFs, faxes, outside consults) and C-CDA documents (`src/ingest/ccda/parse.ts`).
   - Run async OCR (`src/lib/clinical-ocr.ts`) on non-searchable PDFs/images and cache extracted text + page numbers.
2. **Clinical Section Chunking & Hybrid Index:**
   - Split notes into 300–500 token clinical sections (Impression, Echo/Cath Findings, Discharge Meds, PT/OT Assessment, Procedures) with metadata (`resourceId`, `date`, `docType`, `page`).
   - Index chunks with **BM25 full-text search + clinical embeddings** (`pgvector` in Postgres) so retrieval takes `< 50 ms`.
3. **Two-Tier Query Router (`app/api/sidebar-chat/route.ts`, `src/lib/clinical-ai.ts`):**
   - **Tier 1 (Deterministic Fast Path):** Intent matcher routes structured asks and suggested chips (`src/lib/clinical-suggested.ts`, `src/lib/clinical-snapshot.ts`) straight to pre-indexed FHIR records. Returns provider-first formatted answers + clickable source pills in `< 150 ms` with zero hallucination risk.
   - **Tier 2 (Grounded RAG + Streaming LLM):** Note-heavy or open-ended questions retrieve only the top 4–6 relevant chunks, pass them to the clinical LLM with strict citation instructions, and stream provider-first output with source pills (`TTE`, `Lab`, `Cath`, `Med`, `Proc`, `Note`).

---

## 3. Pluggable LLM Serving Layer

- Keep a single OpenAI-compatible inference client configured via environment variables:
  - `MEDISYNC_LLM_BASE_URL`
  - `MEDISYNC_LLM_MODEL`
  - `MEDISYNC_LLM_API_KEY`
- **Serving stack:** **vLLM** (or Hugging Face TGI) serving Hugging Face weights with streaming + structured JSON/citation support.
- **Quantization path:** Benchmark BF16 first, then **4-bit AWQ / GPTQ / GGUF (`Q4_K_M`)** to fit on a single low-cost GPU (e.g., NVIDIA L4 24GB or A10G) with high tokens/sec.
- **Production HIPAA requirement:** Dedicated private VPC / BAA-covered GPU inference with zero prompt/completion logging and encrypted-in-transit/at-rest storage (no shared consumer APIs for PHI).

---

## 4. Multi-LLM Benchmark Harness (Finding the Lightest, Most Effective Model)

### Candidate Ladder (Lightest → Heavier)
1. **Fine-tuned MedGemma 4B** (from `@MediSync LLM Lab` on Hugging Face — test both BF16 and 4-bit quantized)
2. **Base MedGemma 4B** (control to measure exact fine-tuning lift)
3. **3B-class ultra-light baseline** (e.g., `Qwen2.5-3B-Instruct` or `Llama-3.2-3B-Instruct`)
4. **7B–8B-class mid-size ceiling** (e.g., `Qwen2.5-7B-Instruct` or `Llama-3.1-8B-Instruct`)
5. **Frontier reference model** (synthetic data only) as the **gold-standard accuracy ceiling**

### Evaluation Dataset (Extending `src/ai/eval-cases.ts`)
Build **40–60 synthetic clinical eval cases** (zero real PHI) covering:
- **Chest Pain / Cardiac:** troponin deltas, NT-proBNP, TTE EF & wall motion, cath stenoses/stents, 6-month med changes & procedures.
- **Elderly Fall:** anticoagulants/INR, AGS Beers Criteria flags, PT/OT mobility notes, joint replacement laterality.
- **OB/GYN & Pediatrics:** Rh status/RhoGAM, LMP/TVUS/Pap/STI, immunizations, pediatric dosing/allergies.
- **Noisy OCR & Scanned PDFs:** multi-page faxed consults with typos and rotated tables.
- **Negative / Abstention Controls (at least 20% of suite):** questions whose answer is *not* in the chart, verifying the model says "Not documented" instead of guessing.

### Scoring Rubric & Selection Gate
Run every candidate through the exact same RAG context via a CLI harness (`scripts/benchmark-llms.ts`) and score:

| Metric | Target Gate | Why It Matters |
| --- | --- | --- |
| **Clinical Factual Accuracy & Recall** | **≥ 95%** of frontier ceiling | Must not miss abnormal labs, EF, or med changes |
| **Critical Hallucination Rate** | **0%** | Fabricating a lab value, dose, or negative result is disqualifying |
| **Abstention Accuracy (Negative Controls)** | **≥ 95%** | Must clearly state when data is absent |
| **Citation Precision** | **≥ 95%** | Every claim links to the exact FHIR resource / note snippet |
| **Provider-First Format Compliance** | **≥ 95%** | Concise bold headline + date + scannable bullets, no filler |
| **Latency (TTFT p95 / Total p95)** | **< 1.5 s / < 3.0 s** | Must feel instant during a clinical visit |
| **Hardware Footprint & Cost** | Single 16–24 GB GPU | Determines margin and scaling economics |

**Decision rule:** Select the **lightest (smallest VRAM / fastest) model** that clears all safety and accuracy gates. If the fine-tuned 4B model passes every gate, it wins over any 7B–8B model; if it falls short on a specific clinical category, inspect the failure cases and feed them back into `@MediSync LLM Lab`'s next fine-tune round.

---

## 5. Phased Implementation Roadmap

1. **Phase 1 — Live FHIR & Pre-Indexer (`SWE-22`):** Wire `GET /api/snapshot` and chart pre-indexing against Postgres, OpenEMR (`8300`), and OpenMRS (`8400`) with measured latency.
2. **Phase 2 — Benchmark Harness & Model Shootout:** Add `scripts/benchmark-llms.ts` + 40–60 synthetic eval cases (`src/ai/eval-cases.ts`), plug in the Hugging Face model from `@MediSync LLM Lab`, and run the full candidate ladder.
3. **Phase 3 — Production Serving & Sandbox Verification:** Deploy the winning quantized model on vLLM, connect `MEDISYNC_LLM_BASE_URL`, and verify end-to-end inside Epic / Oracle Health SMART-on-FHIR sandboxes.
4. **Phase 4 — HIPAA Hardening & Clinic Pilot:** BAA-covered VPC deployment, audit trails, zero-retention inference, and pilot testing.

---

## Round 1 Benchmark Results — Recorded (Dec 23, 2026)

- **Model:** [`jomedisync/medisync-medgemma15-4b-qlora`](https://huggingface.co/jomedisync/medisync-medgemma15-4b-qlora) (QLoRA fine-tune + merged BF16 of `google/medgemma-1.5-4b-it`)
- **Job & Dataset:** HF Job `6b2c5ae9b24e6835cb6280dd` (~$1.43 on `l4x1`), full results in [`jomedisync/medisync-medgemma15-lab`](https://huggingface.co/datasets/jomedisync/medisync-medgemma15-lab)
- **Manifest:** `docs/models/medisync-medgemma15-4b-r1.json`

| Metric (n=200 synthetic, vLLM BF16 + prefix caching, L4) | Base 4B | Round 1 Fine-Tuned | Target Gate | Status |
| --- | ---: | ---: | --- | --- |
| Strict JSON format compliance | 3.5% | **100.0%** | ≥ 95% | PASS |
| Grounding / Citation validity | 0.8% / 17.9% | **98.3% / 98.7%** | ≥ 95% | PASS |
| Answer accuracy | 11.5% | **97.5%** | ≥ 95% | PASS |
| Abstention accuracy (missing data / NPO traps) | 0.0% | **100.0%** | ≥ 95% | PASS |
| Hallucination rate | 95.5% | **3.5%** | 0% critical | CLOSE (audit 7 remaining cases) |
| Conflict recall | 54.4% | **87.7%** | ≥ 95% | IMPROVE in Round 2 |
| TTFT p50 / p95 | 179 / 464 ms | **206 / 488 ms** | < 1,500 ms | PASS |
| Total latency p50 / p95 | 24.1s / 24.5s | **8.8s / 15.4s** | < 3.0s (< 12s sidebar timeout) | NEEDS FP8/AWQ + streaming |

### Additional Round 1 Handoff from `@MediSync LLM Lab` (Dec 24, 2026)
- **Second trained & merged model:** [`jomedisync/medisync-med42-8b-qlora`](https://huggingface.co/jomedisync/medisync-med42-8b-qlora) (`m42-health/Llama3-Med42-8B`, 8.03B, 16.1 GB BF16 + `adapter/`, `94/94` steps, `eval_loss 0.00281`, `99.94%` token acc; vLLM eval reached `181/200` before the 4.5h cap with `20/20` `format=Y answer=Y halluc=N` on `eval-0162..0181`). Manifest saved at `docs/models/medisync-med42-8b-r1.json`.
- **Not saved (no-partial-models rule):** `qvac/MedPsy-4B` (timed out at 82%) and `Intelligent-Internet/II-Medical-8B` (timed out at 86%).
- **Serving contract copied to:** `docs/models/sidebar_endpoint.example.json` (from `/workspace/medisync-llm/serve/sidebar_endpoint.example.json`).
- **Prompt alignment to add before live shootout:** Pass numbered `documents` in the `clinical-ai.ts` user payload so `[doc_id:SECTION]` provenance citations match the fine-tuned training contract.

### Complete 3-Model Fine-Tune Shootout Summary (`eval_200.jsonl`, n=200, vLLM BF16 on L4 — Dec 24, 2026)

| Metric | MedGemma 1.5 4B (`4.3B`) | Llama3-Med42-8B (`8.0B`) | II-Medical-8B (`8.2B`) |
| --- | ---: | ---: | ---: |
| Answer accuracy | 97.5% | **98.5%** | **98.5%** |
| Conflict recall | 87.7% | **98.2%** | 97.4% |
| Grounding / Cite valid | 98.3% / 98.7% | **98.9% / 99.3%** | 97.4% / 98.3% |
| Abstention (NPO traps) | **100.0%** | 87.5% | 87.5% |
| Hallucination rate | 3.5% | **2.5%** | 3.5% |
| TTFT p50 / p95 | **206 / 488 ms** | 397 / 946 ms | 411 / 1,002 ms |
| Total latency p50 / p95 | **8.8s / 15.4s** | 15.4s / 26.1s | 17.0s / 28.3s |
| Over 12s sidebar timeout | **46 / 200** | 117 / 200 | 129 / 200 |

- Manifests saved in `docs/models/`: `medisync-medgemma15-4b-r1.json`, `medisync-med42-8b-r1.json`, `medisync-ii-medical-8b-r1.json`.
- **Key takeaway:** **MedGemma 1.5 4B** is nearly 2× faster, half the VRAM, and hit **100% abstention**; **Llama3-Med42-8B** leads on **conflict recall (98.2%)** and lowest hallucination (**2.5%**), but needs quantization (FP8/AWQ) to stay under the 12s timeout (and requires `--override-generation-config '{"eos_token_id": [128001, 128009]}'`).
