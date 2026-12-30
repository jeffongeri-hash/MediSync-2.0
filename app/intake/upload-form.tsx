"use client";

import { useState } from "react";
import { useFormStatus } from "react-dom";
import { AppIcon, CheckMark } from "../app-icons";
import { PendingSkeleton, SegmentRadios, Submit } from "../app-motion";
import { uploadRecord } from "./actions";

const FORMATS = [
  { value: "FHIR_BUNDLE", label: "FHIR bundle" },
  { value: "FHIR_NDJSON", label: "NDJSON" },
  { value: "CCDA", label: "C-CDA" },
];

const STAGES = [
  {
    icon: "upload",
    label: "Upload",
    detail: "File shape and size are checked before anything is stored.",
  },
  {
    icon: "identity",
    label: "Identity gate",
    detail:
      "The patient record is found and kept as its own source, never merged into an existing chart.",
  },
  {
    icon: "normalize",
    label: "Normalize",
    detail: "Codes are mapped to FHIR R4. Anything unmapped goes to the review queue.",
  },
] as const;

function guess(name: string): string | null {
  const n = name.toLowerCase();
  if (n.endsWith(".ndjson") || n.endsWith(".jsonl")) return "FHIR_NDJSON";
  if (n.endsWith(".xml")) return "CCDA";
  if (n.endsWith(".json")) return "FHIR_BUNDLE";
  return null;
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function Stages({ ready }: { ready: boolean }) {
  const { pending } = useFormStatus();
  return (
    <ol
      className="au-stages"
      aria-label="Intake pipeline"
      data-run={pending ? "true" : "false"}
      data-ready={ready ? "true" : "false"}
    >
      {STAGES.map((s, i) => (
        <li key={s.label} className="au-stage" data-i={i}>
          <span className="au-stage-art">
            <AppIcon name={s.icon} />
            <span className="au-stage-done" aria-hidden="true">
              <CheckMark />
            </span>
          </span>
          <span className="au-stage-copy">
            <span className="au-step-label">{s.label}</span>
            <span className="au-step-detail">{s.detail}</span>
          </span>
          <span className="au-stage-bar" aria-hidden="true">
            <span />
          </span>
        </li>
      ))}
    </ol>
  );
}

export function UploadForm() {
  const [format, setFormat] = useState("FHIR_BUNDLE");
  const [file, setFile] = useState<{ name: string; bytes: number } | null>(null);
  const [over, setOver] = useState(false);
  return (
    <form action={uploadRecord} className="au-upload">
      <div className="au-upload-main">
        <div
          className="au-drop"
          data-over={over ? "true" : "false"}
          data-filled={file ? "true" : "false"}
          onDragEnter={() => setOver(true)}
          onDragLeave={() => setOver(false)}
          onDrop={() => setOver(false)}
        >
          <input
            id="file"
            name="file"
            type="file"
            required
            className="au-drop-input"
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              setFile(f ? { name: f.name, bytes: f.size } : null);
              const g = f ? guess(f.name) : null;
              if (g) setFormat(g);
            }}
          />
          <span className="au-drop-art" aria-hidden="true">
            <span className="au-sheet" data-i="2" />
            <span className="au-sheet" data-i="1" />
            <span className="au-sheet" data-i="0">
              <AppIcon name={file ? "record" : "upload"} size="lg" />
            </span>
          </span>
          <label htmlFor="file" className="au-drop-title">
            {file ? "Choose a different file" : "Drop a record here or browse"}
          </label>
          <span className="au-sub">FHIR R4 JSON, Bulk Data NDJSON or C-CDA XML, up to 8 MB</span>
        </div>
        {file ? (
          <div className="au-file" key={file.name}>
            <AppIcon name="record" />
            <span className="au-file-name">{file.name}</span>
            <span className="au-count">{size(file.bytes)}</span>
            <span className="au-file-ok">
              <CheckMark />
            </span>
          </div>
        ) : null}
        <div className="au-upload-actions">
          <SegmentRadios
            name="format"
            legend="Format"
            options={FORMATS}
            value={format}
            onChange={setFormat}
          />
          <Submit>Check and store</Submit>
        </div>
        <PendingSkeleton label="Checking and storing the record…" />
      </div>
      <Stages ready={file !== null} />
    </form>
  );
}
