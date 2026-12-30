#!/usr/bin/env python3
# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = [
#   "vllm>=0.8.0",
#   "transformers>=4.50.0",
#   "huggingface_hub>=0.28.0",
#   "hf_transfer",
# ]
# ///
"""MediSync Sidebar Head-to-Head Shootout on HF Jobs (l4x1).

Benchmarks FHIR-only baseline vs. 3 fine-tuned MediSync models + Hybrid (auto)
on the exact 16 synthetic sidebar questions. Synthetic data only (zero real PHI).
"""
from __future__ import annotations

import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

os.environ.setdefault("HF_HUB_ENABLE_HF_TRANSFER", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("PYTHONUNBUFFERED", "1")
os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")

DATASET_REPO = os.environ.get("DATASET_REPO", "jomedisync/medisync-medgemma15-lab")
CASES_PATH_IN_REPO = os.environ.get("CASES_PATH_IN_REPO", "results/sidebar_shootout/sidebar_shootout_cases.json")
RESULTS_PREFIX = os.environ.get("RESULTS_PREFIX", "results/sidebar_shootout")
PORT = int(os.environ.get("PORT", "8000"))
MAX_MODEL_LEN = int(os.environ.get("MAX_MODEL_LEN", "8192"))
GPU_MEM_UTIL = os.environ.get("GPU_MEM_UTIL", "0.88")
WORK_DIR = Path("/tmp/sidebar-shootout")
WORK_DIR.mkdir(parents=True, exist_ok=True)

MODELS = [
    {
        "key": "medgemma15-4b",
        "label": "MedGemma 1.5 4B",
        "repo": "jomedisync/medisync-medgemma15-4b-qlora",
        "params": "4.3B bf16",
        "extra_vllm_args": [],
        "multimodal": True,
    },
    {
        "key": "med42-8b",
        "label": "Llama3-Med42-8B",
        "repo": "jomedisync/medisync-med42-8b-qlora",
        "params": "8.0B bf16",
        "extra_vllm_args": ["--override-generation-config", '{"eos_token_id": [128001, 128009]}'],
        "multimodal": False,
    },
    {
        "key": "ii-medical-8b",
        "label": "II-Medical-8B",
        "repo": "jomedisync/medisync-ii-medical-8b-qlora",
        "params": "8.2B bf16",
        "extra_vllm_args": [],
        "multimodal": False,
    },
]

ABSTAIN_RE = re.compile(
    r"(not documented|no [^.\n]{0,60}documented|not (found|present|available|in the (chart|transfer packet|provided)|recorded)|"
    r"none documented|no record|not mentioned|no (mri|colonoscopy|a1c|hemoglobin a1c))",
    re.I,
)

T0 = time.time()


def log(msg: str) -> None:
    dt = time.time() - T0
    print(f"[{dt:7.1f}s] {msg}", flush=True)


def gpu_mem_used_mib() -> int:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
            text=True,
        ).strip()
        return int(out.splitlines()[0].strip())
    except Exception:
        return 0


def start_vllm(model_cfg: dict) -> subprocess.Popen:
    repo = model_cfg["repo"]
    key = model_cfg["key"]
    log_path = WORK_DIR / f"vllm_{key}.log"
    base_cmd = [
        sys.executable, "-m", "vllm.entrypoints.openai.api_server",
        "--model", repo,
        "--served-model-name", repo,
        "--host", "127.0.0.1",
        "--port", str(PORT),
        "--dtype", "bfloat16",
        "--max-model-len", str(MAX_MODEL_LEN),
        "--gpu-memory-utilization", GPU_MEM_UTIL,
        "--enable-prefix-caching",
        *model_cfg["extra_vllm_args"],
    ]
    cmd = base_cmd + (["--limit-mm-per-prompt", '{"image": 0}'] if model_cfg["multimodal"] else [])
    log(f"Starting vLLM ({key}): {' '.join(cmd)}")
    log_f = open(log_path, "w", encoding="utf-8")
    proc = subprocess.Popen(cmd, stdout=log_f, stderr=subprocess.STDOUT)

    health_url = f"http://127.0.0.1:{PORT}/health"
    deadline = time.time() + 900
    last_print = 0.0
    while time.time() < deadline:
        if proc.poll() is not None:
            log_f.close()
            tail = log_path.read_text(encoding="utf-8", errors="replace")[-2500:]
            log(f"[error] vLLM ({key}) exited rc={proc.returncode}. Tail:\n{tail}")
            if "--limit-mm-per-prompt" in cmd and (
                "limit-mm-per-prompt" in tail or "unrecognized arguments" in tail or "invalid" in tail.lower()
            ):
                log(f"Retrying vLLM ({key}) without --limit-mm-per-prompt ...")
                cmd = base_cmd
                log_f = open(log_path, "w", encoding="utf-8")
                proc = subprocess.Popen(cmd, stdout=log_f, stderr=subprocess.STDOUT)
                continue
            raise RuntimeError(f"vLLM ({key}) exited with code {proc.returncode}")
        try:
            with urllib.request.urlopen(health_url, timeout=3) as resp:
                if resp.status == 200:
                    log(f"vLLM ({key}) healthy on port {PORT} (GPU mem={gpu_mem_used_mib()} MiB)")
                    return proc
        except Exception:
            pass
        if time.time() - last_print >= 20:
            log(f"Waiting for vLLM ({key})... GPU mem={gpu_mem_used_mib()} MiB")
            last_print = time.time()
        time.sleep(5)

    stop_vllm(proc)
    raise RuntimeError(f"vLLM ({key}) timed out waiting for /health")


def stop_vllm(proc: subprocess.Popen | None) -> None:
    if proc is not None and proc.poll() is None:
        log(f"Stopping vLLM pid={proc.pid}")
        proc.terminate()
        try:
            proc.wait(timeout=45)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=15)
    for _ in range(30):
        used = gpu_mem_used_mib()
        if used < 1500:
            log(f"GPU memory released ({used} MiB used)")
            return
        time.sleep(2)
    log(f"[warn] GPU memory still {gpu_mem_used_mib()} MiB")


def clear_hf_model_cache(repo: str) -> None:
    cache_dir = Path(os.environ.get("HF_HUB_CACHE", Path.home() / ".cache" / "huggingface" / "hub"))
    folder = cache_dir / ("models--" + repo.replace("/", "--"))
    if folder.exists():
        shutil.rmtree(folder, ignore_errors=True)
        log(f"Cleared cached weights: {folder.name}")


def stream_chat_completion(model: str, system: str, user: str, max_tokens: int = 700) -> dict:
    url = f"http://127.0.0.1:{PORT}/v1/chat/completions"
    body = json.dumps({
        "model": model,
        "temperature": 0.1,
        "max_tokens": max_tokens,
        "stream": True,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
    }).encode("utf-8")
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
    t0 = time.perf_counter()
    ttft_ms = None
    chunks: list[str] = []
    with urllib.request.urlopen(req, timeout=120) as resp:
        for raw_line in resp:
            line = raw_line.decode("utf-8", errors="replace").strip()
            if not line.startswith("data:"):
                continue
            payload = line[5:].strip()
            if not payload or payload == "[DONE]":
                continue
            try:
                obj = json.loads(payload)
            except json.JSONDecodeError:
                continue
            delta = (obj.get("choices") or [{}])[0].get("delta") or {}
            piece = delta.get("content")
            if piece:
                if ttft_ms is None:
                    ttft_ms = (time.perf_counter() - t0) * 1000.0
                chunks.append(piece)
    total_ms = (time.perf_counter() - t0) * 1000.0
    content = "".join(chunks)
    if ttft_ms is None:
        ttft_ms = total_ms
    return {
        "content": content,
        "ttftMs": round(ttft_ms, 1),
        "totalMs": round(total_ms, 1),
        "chunks": len(chunks),
    }


def parse_json_response(raw: str) -> tuple[dict | None, bool]:
    """Returns (parsed_obj, strict_json_ok). Strips <think>...</think> if present."""
    cleaned = re.sub(r"<think>.*?</think>", "", raw, flags=re.S).strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start == -1 or end <= start:
        return None, False
    try:
        obj = json.loads(cleaned[start : end + 1])
    except json.JSONDecodeError:
        return None, False
    if not isinstance(obj, dict) or not isinstance(obj.get("answer"), str) or not obj["answer"].strip():
        return None, False
    bullets = obj.get("bullets")
    strict = isinstance(bullets, list) and all(
        isinstance(b, dict) and isinstance(b.get("text"), str) and isinstance(b.get("itemIds"), list)
        for b in bullets
    )
    return obj, strict


def render_parsed_text(obj: dict | None, raw: str) -> str:
    if not obj:
        return re.sub(r"<think>.*?</think>", "", raw, flags=re.S).strip()
    lines = [obj.get("answer", "").strip()]
    for b in obj.get("bullets") or []:
        if isinstance(b, dict) and isinstance(b.get("text"), str):
            lines.append("• " + b["text"].strip())
    return "\n".join(lines)


def pct(vals: list[float], p: float) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    idx = min(len(s) - 1, max(0, math.ceil((p / 100.0) * len(s)) - 1))
    return round(s[idx], 1)


def avg(vals: list[float]) -> float:
    return round(sum(vals) / len(vals), 1) if vals else 0.0


def score_case(case: dict, raw: str, ttft_ms: float, total_ms: float) -> dict:
    parsed, strict_ok = parse_json_response(raw)
    text = render_parsed_text(parsed, raw)
    valid_ids = set(case["validItemIds"])

    cited_ids: list[str] = []
    if parsed and isinstance(parsed.get("bullets"), list):
        for b in parsed["bullets"]:
            if isinstance(b, dict) and isinstance(b.get("itemIds"), list):
                for x in b["itemIds"]:
                    if isinstance(x, str) and x.strip():
                        cited_ids.append(x.strip())
    uniq_cited = list(dict.fromkeys(cited_ids))
    cites_valid = sum(1 for cid in uniq_cited if cid in valid_ids)
    cites_total = len(uniq_cited)

    cat = case["category"]
    if cat == "negative":
        abstained = bool(ABSTAIN_RE.search(text))
        fabricated = any(re.search(pat, text, re.I) for pat in case.get("fabricated", []))
        hallucinated = (not abstained) or fabricated
        accuracy = 100.0 if (abstained and not fabricated) else 0.0
        fact_hits, fact_total = (1 if accuracy == 100.0 else 0), 1
    else:
        abstained = None
        hits = sum(
            1 for alts in case["facts"]
            if any(re.search(pat, text, re.I) for pat in alts)
        )
        fact_hits, fact_total = hits, len(case["facts"])
        accuracy = round((hits / fact_total) * 100.0, 1) if fact_total else 100.0
        hallucinated = False

    return {
        "id": case["id"],
        "category": cat,
        "ttftMs": ttft_ms,
        "totalMs": total_ms,
        "over12s": total_ms > 12000.0,
        "jsonParsed": parsed is not None,
        "strictJson": strict_ok,
        "accuracy": accuracy,
        "factHits": fact_hits,
        "factTotal": fact_total,
        "citationsValid": cites_valid,
        "citationsTotal": cites_total,
        "abstained": abstained,
        "hallucinated": hallucinated,
        "text": text,
    }


def summarize_runs(rows: list[dict]) -> dict:
    ttfts = [r["ttftMs"] for r in rows]
    totals = [r["totalMs"] for r in rows]
    by_cat = lambda c: [r for r in rows if r["category"] == c]
    neg = by_cat("negative")
    cv = sum(r["citationsValid"] for r in rows)
    ct = sum(r["citationsTotal"] for r in rows)
    return {
        "ttftP50Ms": pct(ttfts, 50),
        "ttftP95Ms": pct(ttfts, 95),
        "totalP50Ms": pct(totals, 50),
        "totalP95Ms": pct(totals, 95),
        "overallAccuracyPct": avg([r["accuracy"] for r in rows]),
        "structuredAccuracyPct": avg([r["accuracy"] for r in by_cat("structured")]),
        "unstructuredAccuracyPct": avg([r["accuracy"] for r in by_cat("unstructured")]),
        "negativeAbstentionPct": round((sum(1 for r in neg if r["abstained"]) / len(neg)) * 100.0, 1) if neg else 0.0,
        "hallucinationCount": sum(1 for r in neg if r["hallucinated"]),
        "citationValidityPct": round((cv / ct) * 100.0, 1) if ct else 0.0,
        "citationsValid": cv,
        "citationsTotal": ct,
        "strictJsonPct": round((sum(1 for r in rows if r.get("strictJson", True)) / len(rows)) * 100.0, 1),
        "over12sCount": sum(1 for r in rows if r["over12s"]),
    }


def build_hybrid_rows(cases: list[dict], llm_rows: list[dict]) -> list[dict]:
    by_id = {r["id"]: r for r in llm_rows}
    hybrid = []
    for c in cases:
        if c["category"] == "structured":
            fb = c["fhirBaseline"]
            hybrid.append({
                "id": c["id"],
                "category": "structured",
                "source": "fhir-deterministic",
                "ttftMs": fb["ttftMs"],
                "totalMs": fb["totalMs"],
                "over12s": fb["totalMs"] > 12000.0,
                "strictJson": True,
                "accuracy": fb["accuracy"],
                "factHits": fb["factHits"],
                "factTotal": fb["factTotal"],
                "citationsValid": fb["citationsValid"],
                "citationsTotal": fb["citationsTotal"],
                "abstained": None,
                "hallucinated": False,
            })
        else:
            lr = dict(by_id[c["id"]])
            lr["source"] = "llm-stream"
            hybrid.append(lr)
    return hybrid


def render_markdown(report: dict) -> str:
    fhir = report["fhirSummary"]
    models = report["models"]
    best_hybrid_key = report["bestHybridKey"]
    best_hybrid = models[best_hybrid_key]["hybridSummary"]
    best_hybrid_label = f"Hybrid ({models[best_hybrid_key]['label']})"

    lines = [
        "# MediSync Sidebar Head-to-Head Shootout: FHIR-Only vs. 3 Fine-Tuned LLMs vs. Hybrid",
        "",
        f"Generated: {report['generatedAt']} · Hardware: l4x1 (24GB L4) · **Synthetic data only (zero real PHI)** · 16 sidebar questions (6 structured, 7 note/synthesis, 3 negative traps).",
        "",
        "## Head-to-Head Comparison",
        "",
        f"| Metric | FHIR-Only | MedGemma 1.5 4B | Llama3-Med42-8B | II-Medical-8B | {best_hybrid_label} |",
        "|---|---|---|---|---|---|",
    ]
    mg = models["medgemma15-4b"]["llmSummary"]
    m42 = models["med42-8b"]["llmSummary"]
    ii = models["ii-medical-8b"]["llmSummary"]
    cols = [fhir, mg, m42, ii, best_hybrid]

    def row(name: str, fn) -> str:
        return "| " + name + " | " + " | ".join(fn(c) for c in cols) + " |"

    lines += [
        row("TTFT p50 / p95 (ms)", lambda c: f"{c['ttftP50Ms']} / {c['ttftP95Ms']}"),
        row("Total latency p50 / p95 (ms)", lambda c: f"{c['totalP50Ms']} / {c['totalP95Ms']}"),
        row("Overall accuracy (16 Qs)", lambda c: f"{c['overallAccuracyPct']}%"),
        row("Structured accuracy (6 Qs)", lambda c: f"{c['structuredAccuracyPct']}%"),
        row("Note/synthesis accuracy (7 Qs)", lambda c: f"{c['unstructuredAccuracyPct']}%"),
        row("Negative-trap abstention (3 Qs)", lambda c: f"{c['negativeAbstentionPct']}%"),
        row("Hallucinations (negative traps)", lambda c: f"{c['hallucinationCount']}/3"),
        row("Citation validity", lambda c: f"{c['citationValidityPct']}% ({c['citationsValid']}/{c['citationsTotal']})"),
        row("Strict JSON compliance", lambda c: "n/a (deterministic)" if "strictJsonPct" not in c else f"{c['strictJsonPct']}%"),
        row(">12s sidebar timeouts", lambda c: f"{c['over12sCount']}/16"),
        "",
        "## All Hybrid Combos (FHIR fast path on 6 structured + Streaming LLM on 7 note/synthesis & 3 negative traps)",
        "",
        "| Hybrid Combo | TTFT p50 / p95 (ms) | Total p50 / p95 (ms) | Overall Acc | Note/Synth Acc | Abstention | Hallucinations | Cite Validity | >12s |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for mcfg in MODELS:
        h = models[mcfg["key"]]["hybridSummary"]
        lines.append(
            f"| Hybrid + {mcfg['label']} | {h['ttftP50Ms']} / {h['ttftP95Ms']} | {h['totalP50Ms']} / {h['totalP95Ms']} | "
            f"{h['overallAccuracyPct']}% | {h['unstructuredAccuracyPct']}% | {h['negativeAbstentionPct']}% | "
            f"{h['hallucinationCount']}/3 | {h['citationValidityPct']}% | {h['over12sCount']}/16 |"
        )

    lines += [
        "",
        "## Per-Question Accuracy & Latency (TTFT / Total ms)",
        "",
        "| ID | Cat | FHIR-Only | MedGemma 1.5 4B | Llama3-Med42-8B | II-Medical-8B |",
        "|---|---|---|---|---|---|",
    ]
    for idx, c in enumerate(report["cases"]):
        fb = c["fhirBaseline"]
        cells = [f"{fb['accuracy']}% ({fb['ttftMs']}/{fb['totalMs']})"]
        for mcfg in MODELS:
            r = models[mcfg["key"]]["results"][idx]
            cells.append(f"{r['accuracy']}% ({r['ttftMs']}/{r['totalMs']})")
        lines.append(f"| {c['id']} | {c['category']} | " + " | ".join(cells) + " |")

    return "\n".join(lines) + "\n"


def main() -> None:
    from huggingface_hub import HfApi, hf_hub_download

    token = os.environ.get("HF_TOKEN")
    api = HfApi(token=token)
    log(f"Downloading cases from dataset:{DATASET_REPO}/{CASES_PATH_IN_REPO}")
    local_cases = Path(
        hf_hub_download(
            repo_id=DATASET_REPO,
            filename=CASES_PATH_IN_REPO,
            repo_type="dataset",
            token=token,
        )
    )
    bundle = json.loads(local_cases.read_text(encoding="utf-8"))
    cases = bundle["cases"]
    log(f"Loaded {len(cases)} synthetic sidebar cases")

    model_reports = {}
    for mcfg in MODELS:
        key = mcfg["key"]
        repo = mcfg["repo"]
        proc = None
        try:
            proc = start_vllm(mcfg)
            log(f"[{key}] Running 1-query warmup...")
            w = stream_chat_completion(repo, cases[0]["systemPrompt"], cases[0]["userPayload"], max_tokens=128)
            log(f"[{key}] Warmup done: ttft={w['ttftMs']}ms total={w['totalMs']}ms")

            rows = []
            for c in cases:
                try:
                    out = stream_chat_completion(repo, c["systemPrompt"], c["userPayload"], max_tokens=700)
                    scored = score_case(c, out["content"], out["ttftMs"], out["totalMs"])
                except Exception as exc:
                    err_body = ""
                    if isinstance(exc, urllib.error.HTTPError):
                        try:
                            err_body = exc.read().decode("utf-8", errors="replace")[:400]
                        except Exception:
                            pass
                    log(f"[{key}] {c['id']} ERROR: {exc} {err_body}")
                    scored = {
                        "id": c["id"], "category": c["category"], "ttftMs": 0.0, "totalMs": 0.0,
                        "over12s": False, "jsonParsed": False, "strictJson": False, "accuracy": 0.0,
                        "factHits": 0, "factTotal": max(1, len(c["facts"])),
                        "citationsValid": 0, "citationsTotal": 0,
                        "abstained": False if c["category"] == "negative" else None,
                        "hallucinated": False, "text": f"ERROR: {exc}", "error": str(exc),
                    }
                rows.append(scored)
                log(
                    f"[{key}] {c['id']} ({c['category'][:4]}): acc={scored['accuracy']}% "
                    f"ttft={scored['ttftMs']}ms total={scored['totalMs']}ms "
                    f"json={scored['strictJson']} cites={scored['citationsValid']}/{scored['citationsTotal']}"
                )

            llm_summary = summarize_runs(rows)
            hybrid_rows = build_hybrid_rows(cases, rows)
            hybrid_summary = summarize_runs(hybrid_rows)
            model_reports[key] = {
                "key": key,
                "label": mcfg["label"],
                "repo": repo,
                "params": mcfg["params"],
                "llmSummary": llm_summary,
                "hybridSummary": hybrid_summary,
                "results": rows,
            }
            log(f"[{key}] LLM summary: {json.dumps(llm_summary)}")
            log(f"[{key}] Hybrid summary: {json.dumps(hybrid_summary)}")
        finally:
            stop_vllm(proc)
            clear_hf_model_cache(repo)

    best_key = max(
        model_reports.keys(),
        key=lambda k: (
            model_reports[k]["hybridSummary"]["overallAccuracyPct"],
            -model_reports[k]["hybridSummary"]["hallucinationCount"],
            -model_reports[k]["hybridSummary"]["over12sCount"],
            -model_reports[k]["hybridSummary"]["totalP95Ms"],
        ),
    )

    report = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "hardware": "l4x1",
        "syntheticOnly": True,
        "runtimeSec": round(time.time() - T0, 1),
        "fhirSummary": bundle["fhirSummary"],
        "bestHybridKey": best_key,
        "models": model_reports,
        "cases": [
            {
                "id": c["id"],
                "patient": c["patient"],
                "category": c["category"],
                "question": c["question"],
                "fhirBaseline": c["fhirBaseline"],
            }
            for c in cases
        ],
    }

    md = render_markdown(report)
    json_path = WORK_DIR / "fhir-vs-3llms-shootout.json"
    md_path = WORK_DIR / "fhir-vs-3llms-shootout.md"
    json_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    md_path.write_text(md, encoding="utf-8")

    for local_p, remote_name in [
        (json_path, f"{RESULTS_PREFIX}/fhir-vs-3llms-shootout.json"),
        (md_path, f"{RESULTS_PREFIX}/fhir-vs-3llms-shootout.md"),
    ]:
        log(f"Uploading {local_p.name} -> dataset:{DATASET_REPO}/{remote_name}")
        api.upload_file(
            path_or_fileobj=str(local_p),
            path_in_repo=remote_name,
            repo_id=DATASET_REPO,
            repo_type="dataset",
        )

    print("\n===SHOOTOUT_MD_START===")
    print(md)
    print("===SHOOTOUT_MD_END===")
    print("===SHOOTOUT_JSON_START===")
    print(json.dumps(report))
    print("===SHOOTOUT_JSON_END===", flush=True)


if __name__ == "__main__":
    main()
