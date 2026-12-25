# MediSync Sidebar Head-to-Head Shootout: FHIR-Only vs. 3 Fine-Tuned LLMs vs. Hybrid

HF Job: [6b2d9111b24e6835cb6583ea](https://huggingface.co/jobs/jomedisync/6b2d9111b24e6835cb6583ea) · Runtime: 21m 55s (~$0.29 on l4x1) · Generated: 2026-12-24T22:01:21.760518+00:00 · Hardware: l4x1 (24GB L4) · **Synthetic data only (zero real PHI)** · 16 sidebar questions (6 structured, 7 note/synthesis, 3 negative traps).

## Head-to-Head Comparison

| Metric | FHIR-Only | MedGemma 1.5 4B | Llama3-Med42-8B | II-Medical-8B | Hybrid (Llama3-Med42-8B) |
|---|---|---|---|---|---|
| TTFT p50 / p95 (ms) | 5 / 12.8 | 518.1 / 863.1 | 1042.9 / 1639.6 | 1174.2 / 1854.3 | 471.3 / 1612.6 |
| Total latency p50 / p95 (ms) | 5 / 12.9 | 21516.3 / 25061.4 | 10419.1 / 43867.0 | 10715.8 / 37503.4 | 4251.6 / 43867.0 |
| Overall accuracy (16 Qs) | 78.1% | 74.0% | 93.2% | 81.9% | 99.0% |
| Structured accuracy (6 Qs) | 100% | 77.8% | 84.7% | 71.1% | 100.0% |
| Note/synthesis accuracy (7 Qs) | 92.9% | 88.1% | 97.6% | 97.6% | 97.6% |
| Negative-trap abstention (3 Qs) | 0% | 33.3% | 100.0% | 100.0% | 100.0% |
| Hallucinations (negative traps) | 0/3 | 2/3 | 0/3 | 1/3 | 0/3 |
| Citation validity | 100% (57/57) | 100.0% (125/125) | 100.0% (34/34) | 100.0% (71/71) | 100.0% (37/37) |
| Strict JSON compliance | n/a (deterministic) | 68.8% | 93.8% | 93.8% | 93.8% |
| >12s sidebar timeouts | 0/16 | 12/16 | 6/16 | 8/16 | 3/16 |

## All Hybrid Combos (FHIR fast path on 6 structured + Streaming LLM on 7 note/synthesis & 3 negative traps)

| Hybrid Combo | TTFT p50 / p95 (ms) | Total p50 / p95 (ms) | Overall Acc | Note/Synth Acc | Abstention | Hallucinations | Cite Validity | >12s |
|---|---|---|---|---|---|---|---|---|
| Hybrid + MedGemma 1.5 4B | 242.1 / 863.1 | 5759.6 / 25061.4 | 82.3% | 88.1% | 33.3% | 2/3 | 100.0% | 7/16 |
| Hybrid + Llama3-Med42-8B | 471.3 / 1612.6 | 4251.6 / 43867.0 | 99.0% | 97.6% | 100.0% | 0/3 | 100.0% | 3/16 |
| Hybrid + II-Medical-8B | 522.2 / 1828.1 | 4517.6 / 37503.4 | 92.7% | 97.6% | 100.0% | 1/3 | 100.0% | 5/16 |

## Per-Question Accuracy & Latency (TTFT / Total ms)

| ID | Cat | FHIR-Only | MedGemma 1.5 4B | Llama3-Med42-8B | II-Medical-8B |
|---|---|---|---|---|---|
| S1 | structured | 100% (7.2/7.3) | 66.7% (51.1/23839.2) | 33.3% (84.1/7704.8) | 66.7% (79.3/13011.2) |
| S2 | structured | 100% (7/7.2) | 0.0% (523.9/24352.8) | 100.0% (1041.5/6041.3) | 100.0% (1177.9/9445.3) |
| S3 | structured | 100% (6/6) | 100.0% (491.5/5505.9) | 100.0% (1027.4/10419.1) | 100.0% (1175.0/9007.8) |
| S4 | structured | 100% (4.5/4.6) | 100.0% (515.4/22209.7) | 100.0% (1042.9/24728.1) | 60.0% (1162.2/15969.8) |
| S5 | structured | 100% (4.7/4.8) | 100.0% (518.1/21516.3) | 75.0% (1056.8/19250.1) | 0.0% (1174.2/5714.3) |
| S6 | structured | 100% (12.2/12.3) | 100.0% (829.4/20770.3) | 100.0% (1639.6/23368.7) | 100.0% (1854.3/21568.7) |
| U1 | unstructured | 100% (5.1/5.2) | 100.0% (533.9/24355.5) | 100.0% (1083.7/11466.1) | 100.0% (1189.7/33050.6) |
| U2 | unstructured | 100% (4.8/4.8) | 100.0% (532.4/21327.7) | 100.0% (1062.2/9796.5) | 100.0% (1211.0/14353.4) |
| U3 | unstructured | 50% (4.6/4.6) | 100.0% (535.0/24545.7) | 83.3% (1094.2/43867.0) | 83.3% (1191.6/34509.7) |
| U4 | unstructured | 100% (4.7/4.7) | 66.7% (698.9/24807.8) | 100.0% (1364.9/12017.0) | 100.0% (1634.6/8050.9) |
| U5 | unstructured | 100% (4.9/4.9) | 50.0% (255.5/18192.0) | 100.0% (584.6/14570.3) | 100.0% (606.7/37503.4) |
| U6 | unstructured | 100% (3.8/3.8) | 100.0% (242.1/5759.6) | 100.0% (470.2/9540.6) | 100.0% (522.2/10715.8) |
| U7 | unstructured | 100% (3.3/3.4) | 100.0% (250.5/10055.2) | 100.0% (504.0/11199.1) | 100.0% (528.4/17746.2) |
| N1 | negative | 0% (3.6/3.6) | 0.0% (551.2/23917.0) | 100.0% (1077.4/4251.6) | 0.0% (1153.2/3949.8) |
| N2 | negative | 0% (14.4/14.5) | 0.0% (863.1/25061.4) | 100.0% (1612.6/4456.2) | 100.0% (1828.1/4991.5) |
| N3 | negative | 0% (6.2/6.3) | 100.0% (213.4/2236.8) | 100.0% (471.3/3773.0) | 100.0% (497.4/4517.6) |
