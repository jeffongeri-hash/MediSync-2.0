import "dotenv/config";
import { loadLiveSpecialtySuite } from "../src/lib/clinical-snapshot-live";
import { answerSpecialtySnapshotQuestion } from "../src/lib/clinical-snapshot";
import { renderResponseText } from "../src/lib/clinical-stream";

async function main() {
  const suite = await loadLiveSpecialtySuite();
  console.log(suite.sources.map((s) => s.source + ": " + (s.reachable ? "reachable" : "not reachable") + " (" + s.detail + ", patients " + s.patients + ")").join("\n"));
  const qs = {
    "chest-pain": ["Chest Pain Workup", "Last NT-proBNP?", "Any CT abdomen results?"],
    "elderly-fall": ["Fall & Beers Review", "On blood thinners?"],
    obgyn: ["OB/GYN Summary", "LMP & hemoglobin?", "What was the most recent hemoglobin A1c?"],
    pediatrics: ["Pediatric Summary", "Weight & allergies?", "What did the MRI brain show?"],
  } as const;
  for (const id of ["chest-pain", "elderly-fall", "obgyn", "pediatrics"] as const) {
    const s = suite[id];
    console.log("\n=== " + id + " | " + s.dataSource + " | " + (s.patient?.name ?? "-") + (s.fallbackReason ? " | " + s.fallbackReason : ""));
    if (id === "chest-pain") console.log("NT-proBNP LOINC", s.snapshot && "ntProbnp" in s.snapshot ? s.snapshot.ntProbnp.loinc + " " + s.snapshot.ntProbnp.latest?.display : "");
    for (const q of qs[id]) {
      const a = answerSpecialtySnapshotQuestion(id, q, s.snapshot as never);
      console.log("-- Q: " + q + "\n" + renderResponseText(a));
    }
  }
  // explicit elderly patient to exercise the live elderly-fall builder
  const e = await loadLiveSpecialtySuite({ patients: { "elderly-fall": "Edythe31 Margie619 Kassulke119" } });
  console.log("\n=== elderly-fall explicit Edythe | " + e["elderly-fall"].dataSource);
  console.log(renderResponseText(answerSpecialtySnapshotQuestion("elderly-fall", "Fall & Beers Review", e["elderly-fall"].snapshot)));
}
main().catch((err) => { console.error(err); process.exit(1); });
