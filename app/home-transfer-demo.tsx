"use client";

import { useState } from "react";
import { RollingCounter } from "./motion-primitives";
import { DEFAULT_FLOW, TransferFlow, useInViewOnce, useTransferFlow, type FlowResource } from "./transfer-flow";

type Direction = "epic-to-cerner" | "cerner-to-epic";

type TransferConfig = {
  id: Direction;
  label: string;
  sourceName: string;
  sourceSub: string;
  sourcePayload: string;
  sourceItems: { label: string; meta: string }[];
  destName: string;
  destSub: string;
  destItems: { label: string; meta: string }[];
};

const DIRECTIONS: Record<Direction, TransferConfig> = {
  "epic-to-cerner": {
    id: "epic-to-cerner",
    label: "Epic → Cerner",
    sourceName: "Epic Hyperspace",
    sourceSub: "Source EHR · Outbound SMART on FHIR R4",
    sourcePayload: "1,092 FHIR resources + 6-page cardiology fax",
    sourceItems: [
      { label: "FHIR R4 Bundle", meta: "Observations, MedicationRequest, Allergies" },
      { label: "Cardiology Referral Fax", meta: "6 scanned PDF pages attached" },
      { label: "Patient Context", meta: "Edythe Kassulke · MRN 849201" },
    ],
    destName: "Oracle Health (Cerner)",
    destSub: "Destination EHR · Reconciled & Ready",
    destItems: [
      { label: "Structured FHIR R4 Chart", meta: "LOINC 33762-6 & RxNorm normalized" },
      { label: "Pinned Safety Panel", meta: "Full Code · Penicillin anaphylaxis" },
      { label: "Cited AI Sidebar", meta: "30-sec brief ready in 2.7 ms" },
    ],
  },
  "cerner-to-epic": {
    id: "cerner-to-epic",
    label: "Cerner → Epic",
    sourceName: "Oracle Health (Cerner)",
    sourceSub: "Source EHR · Outbound SMART on FHIR R4",
    sourcePayload: "Outpatient anticoagulation + 6-page referral packet",
    sourceItems: [
      { label: "MedicationRequest Feed", meta: "Apixaban 5 mg PO BID · Active" },
      { label: "Outside Cardiology Packet", meta: "6 scanned PDF pages attached" },
      { label: "Patient Context", meta: "Edythe Kassulke · MRN 849201" },
    ],
    destName: "Epic Hyperspace",
    destSub: "Destination EHR · Reconciled & Ready",
    destItems: [
      { label: "Structured FHIR R4 Chart", meta: "LOINC 33762-6 & RxNorm normalized" },
      { label: "Pinned Safety Panel", meta: "Apixaban bleed risk & allergy pinned" },
      { label: "Cited AI Sidebar", meta: "30-sec brief ready in 2.7 ms" },
    ],
  },
};

const HOME_FLOW: FlowResource[] = DEFAULT_FLOW.map((r) =>
  r.id === "patient" ? { ...r, value: "Edythe Kassulke · MRN 849201" } : r.id === "med" ? { ...r, value: "Apixaban 5 mg", code: "RxNorm 1364445" } : r,
);

export function HomeTransferDemo() {
  const [direction, setDirection] = useState<Direction>("epic-to-cerner");
  const active = DIRECTIONS[direction];
  const flow = useTransferFlow();
  const flowRef = useInViewOnce<HTMLDivElement>(() => flow.start(), true, 0.3);

  return (
    <div className="ht-stage" role="region" aria-label="Interactive Epic and Oracle Health EHR record transfer demonstration">
      <div className="ht-toolbar">
        <div className="ht-toolbar-copy">
          <span className="ht-toolbar-title">Live Cross-EHR Transfer Path</span>
          <span className="ht-toolbar-sub">{active.sourcePayload}</span>
        </div>

        <div className="tf-home-controls">
          <div
            className="ht-toggle ht-toggle-spring"
            role="tablist"
            aria-label="Transfer direction"
            data-active-index={direction === "epic-to-cerner" ? "0" : "1"}
          >
            <span className="ms-seg-thumb" aria-hidden="true" />
            {(["epic-to-cerner", "cerner-to-epic"] as const).map((dir) => {
              const item = DIRECTIONS[dir];
              const selected = direction === dir;
              return (
                <button
                  key={dir}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={selected ? "ht-toggle-btn ht-toggle-btn-active" : "ht-toggle-btn"}
                  onClick={() => {
                    setDirection(dir);
                    flow.start();
                  }}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
          <button type="button" className="ms-quiet-btn" onClick={flow.start} data-testid="home-flow-replay">
            Replay transfer
          </button>
        </div>
      </div>

      <div ref={flowRef} className="tf-home" role="tabpanel">
        <TransferFlow direction={direction} stage={flow.stage} run={flow.run} resources={HOME_FLOW} total={1092} />
        <p className="tf-home-note">
          {active.destName} receives a reconciled chart: NT-proBNP LOINC 33762-6 · <RollingCounter value="1,646.7" /> pg/mL, the pinned safety panel, and the cited sidebar.
        </p>
      </div>
    </div>
  );
}
