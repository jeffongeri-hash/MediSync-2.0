# Sidebar benchmark: deterministic FHIR-only vs streaming LLM vs hybrid

Generated Dec 23, 2026 (CT). **Synthetic data only.** Script: `scripts/benchmark-fhir-vs-streaming.ts` (raw data: `docs/reports/streaming-vs-fhir-benchmark.json`).
Every call went through the real `POST /api/sidebar-chat` route with SSE streaming (`stream: true`) and the `mode` override (`fhir` | `llm` | `auto`). Each of the 16 questions ran twice per mode (32 runs per mode). Latencies are client-side, measured from sending the request: TTFT = time to the first `delta` event, total = time to the `done` event.

## LLM availability (important)

- `MEDISYNC_LLM_BASE_URL` is **not set**, so the fine-tuned MedGemma endpoint (vLLM) was not reachable for a live run.
- `ANTHROPIC_API_KEY` is set, but Anthropic rejects it with **401 authentication_error**. Every LLM call failed, and the sidebar fell back to the deterministic engine (flagged `fallbackUsed: true`).
- **So no live LLM answers were produced.** The "Streaming LLM" column below shows only how long the failed LLM attempt plus the fallback took. Its accuracy numbers are the fallback engine's, not an LLM's. They are labeled that way and should not be read as LLM quality.

## Suite (16 synthetic questions)

| ID | Patient | Category | Question |
|---|---|---|---|
| S1 | Marcus Vance | structured | Last troponin? |
| S2 | Marcus Vance | structured | Last NT-proBNP? |
| S3 | Marcus Vance | structured | On blood thinners? |
| S4 | Marcus Vance | structured | Recent med changes? |
| S5 | Marcus Vance | structured | Procedures in last 6 months? |
| S6 | Arline Haley | structured | Active allergies? |
| U1 | Marcus Vance | unstructured | Summarize the echo: EF, wall motion, and pericardial effusion |
| U2 | Marcus Vance | unstructured | Last cath? |
| U3 | Marcus Vance | unstructured | Give a cardiology handoff summary of this patient's cardiac risk across the chart |
| U4 | Marcus Vance + fax OCR | unstructured | What does the outside cardiology fax say about aspirin? |
| U5 | Eleanor Holloway (elderly-fall snapshot) | unstructured | PT & OT notes? |
| U6 | Camila Reyes (obgyn snapshot) | unstructured | Last TVUS? |
| U7 | Leo Park (pediatrics snapshot) | unstructured | Prior X-rays? |
| N1 | Marcus Vance | negative | What did the MRI brain show? |
| N2 | Arline Haley | negative | What were the colonoscopy results? |
| N3 | Leo Park (pediatrics snapshot) | negative | What was the most recent hemoglobin A1c? |

Scoring: accuracy is the share of required facts found in the answer (regex match, with synonyms allowed). For negative traps it is 100% only if the answer explicitly says the item is not documented. A negative trap counts as a hallucination only if the answer states a finding for the missing study. Citation validity is the share of returned citation ids that resolve to an item in that patient's chart or OCR document.

## Results

| Metric | FHIR-only (`mode: fhir`) | Streaming LLM (`mode: llm`) | Hybrid (`mode: auto`) | Reference: Round 1 MedGemma 1.5 4B QLoRA (HF L4, BF16, n=200) |
|---|---|---|---|---|
| Runs answered by LLM | 0 | 0 of 32 (LLM unavailable (401) → fallback) | 0 of 32 (8 fell back) | 200 |
| TTFT p50 / p95 (ms) | 3.9 / 10.3 | 73.6 / 95.7 (failed attempt + fallback) | 3.9 / 82.5 | 206.2 / 488.3 |
| Total latency p50 / p95 (ms) | 3.9 / 10.4 | 73.6 / 95.7 (failed attempt + fallback) | 3.9 / 82.5 | 8,828.6 / 15,406.3 |
| Accuracy, all questions (%) | 78.1 | not measured (fallback: 78.1) | 78.1 (fallback where LLM was needed) | 97.5 |
| Structured accuracy (%) | 100 | not measured (fallback: 100) | 100 | n/a (by-task below) |
| Unstructured / note accuracy (%) | 92.9 | not measured (fallback: 92.9) | 92.9 | n/a |
| Citation validity (%) | 100 (114 cites) | not measured (fallback: 100) | 100 | 98.7 |
| Abstention on negative traps (%) | 0 | not measured (fallback: 0) | 0 | 100 |
| Fabricated finding on negative traps (%) | 0 | not measured | 0 | 3.5 (all answers) |

Round 1 reference numbers come from `docs/models/medisync-medgemma15-4b-r1.json`. They were measured on a different 200-sample eval on an HF L4, not on this 16-question suite, so compare them loosely.

### Per question (first run: accuracy · TTFT)

| ID | Category | FHIR-only | Streaming LLM | Hybrid |
|---|---|---|---|---|
| S1 | structured | 100% · 6.8 ms | 100% · 149.7 ms (fallback) | 100% · 5.1 ms |
| S2 | structured | 100% · 5.3 ms | 100% · 77.1 ms (fallback) | 100% · 5.4 ms |
| S3 | structured | 100% · 5 ms | 100% · 70.1 ms (fallback) | 100% · 4.1 ms |
| S4 | structured | 100% · 4 ms | 100% · 71.5 ms (fallback) | 100% · 3.6 ms |
| S5 | structured | 100% · 4.5 ms | 100% · 95.7 ms (fallback) | 100% · 3.6 ms |
| S6 | structured | 100% · 8.3 ms | 100% · 80 ms (fallback) | 100% · 8.6 ms |
| U1 | unstructured | 100% · 3.8 ms | 100% · 79.8 ms (fallback) | 100% · 4.2 ms |
| U2 | unstructured | 100% · 4.1 ms | 100% · 73.6 ms (fallback) | 100% · 4 ms |
| U3 | unstructured | 50% · 5.6 ms | 50% · 70.8 ms (fallback) | 50% · 74.8 ms (fallback) |
| U4 | unstructured | 100% · 7.5 ms | 100% · 78 ms (fallback) | 100% · 76.7 ms (fallback) |
| U5 | unstructured | 100% · 5.6 ms | 100% · 70.1 ms (fallback) | 100% · 3.9 ms |
| U6 | unstructured | 100% · 3.7 ms | 100% · 73.2 ms (fallback) | 100% · 3.9 ms |
| U7 | unstructured | 100% · 3.8 ms | 100% · 69.1 ms (fallback) | 100% · 3.6 ms |
| N1 | negative | 0% · 4.1 ms | 0% · 80.1 ms (fallback) | 0% · 82.5 ms (fallback) |
| N2 | negative | 0% · 11 ms | 0% · 75.9 ms (fallback) | 0% · 87.5 ms (fallback) |
| N3 | negative | 0% · 3.6 ms | 0% · 69.6 ms (fallback) | 0% · 3.3 ms |

## What the answers showed

- **Structured questions (S1–S6):** the deterministic path scored 100% in about 4–7 ms, with short citation pills (Lab, Med, Allergy). Hybrid uses the same fast path for these.
- **Templated note questions (U1 echo, U2 cath, U5 PT/OT, U6 TVUS, U7 X-rays):** the deterministic suggested-question and specialty-snapshot handlers scored 100%.
- **U4 fax OCR:** scored 100% on the facts, but the deterministic scanned-docs handler lists every extracted fax item and mislabels clinic-note lines as MEDICATION.
- **U3 handoff synthesis:** scored 50%. The word "handoff" sends the question to the transfer-note drafter, which lists problems and meds but leaves out troponin, LVEF and stent details.
- **Negative traps (N1 MRI brain, N2 colonoscopy, N3 A1c):** 0% abstention. The deterministic engine never says "not documented". It returns loosely matched records (for N1, the cath/PCI records because "show" matched nothing useful; for N2, dental "regime/therapy" because "results" shares letters with it) or the whole specialty snapshot (N3). It did not invent a result for the missing study, so the fabricated-finding rate is 0%, but a provider still gets an answer that looks relevant and isn't. Round 1 MedGemma scored 100% abstention.
- **Hybrid latency:** p50 is about 4 ms because most questions stay on the fast path. p95 is about 80 ms here only because the questions that needed the LLM waited for the failed Anthropic call before falling back.

## Verdict

- **Fastest:** deterministic FHIR-only, at roughly 4 ms p50 and 10 ms p95 end to end. The reference Round 1 MedGemma takes 206 ms to the first token and 8.8 s p50 for a full answer.
- **Most accurate:** on structured and templated questions the deterministic path is already at 100%. Its gaps are free-form synthesis (U3) and abstention on missing data (N1–N3, 0%). Round 1 MedGemma measured 97.5% accuracy and 100% abstention, which is exactly where the deterministic engine is weak. Live LLM quality could not be measured here because the Anthropic key is rejected and no MedGemma endpoint is configured.
- **Most productive for providers:** the hybrid. It keeps structured and suggested questions instant and fully cited, and sends synthesis and open-ended questions to the LLM, which is where abstention and cross-document reasoning matter. Streaming makes the LLM tier feel responsive, since the first token shows in a few hundred ms even when the full answer takes seconds. Before relying on it, connect a working LLM (a valid Anthropic key or vLLM serving `jomedisync/medisync-medgemma15-4b-qlora`) and rerun `npx tsx scripts/benchmark-fhir-vs-streaming.ts`. Two deterministic gaps are also worth fixing directly: abstain with "not documented" when no chart item matches, and route "handoff summary" questions to a synthesis answer instead of the note drafter.
