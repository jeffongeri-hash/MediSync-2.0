"use client";

import { useState } from "react";
import { StatusPill } from "../../../../site-icons";

function check(text: string): string | null {
  try {
    JSON.parse(text);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : "Invalid JSON";
  }
}

/** Live feedback only. Saving still goes to the server, which validates the copy. */
export function JsonEditor({ draft, resourceType }: { draft: string; resourceType: string }) {
  const [text, setText] = useState(draft);
  const problem = check(text);
  const changed = text !== draft;
  return (
    <div className="au-editor" data-valid={problem ? "false" : "true"}>
      <div className="au-editor-head">
        <label htmlFor="edited" className="au-row-title">
          {resourceType} JSON
        </label>
        <span className="au-inline">
          <StatusPill tone={problem ? "blocked" : changed ? "neutral" : "verified"}>
            {problem ? "Invalid JSON" : changed ? "Edited" : "Unchanged"}
          </StatusPill>
          <button
            type="button"
            className="au-btn"
            data-variant="ghost"
            disabled={Boolean(problem)}
            onClick={() => setText(JSON.stringify(JSON.parse(text), null, 2))}
          >
            Format
          </button>
          <button
            type="button"
            className="au-btn"
            data-variant="ghost"
            disabled={!changed}
            onClick={() => setText(draft)}
          >
            Reset
          </button>
        </span>
      </div>
      <textarea
        id="edited"
        name="edited"
        className="au-json"
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
        spellCheck={false}
        aria-describedby="edited-status"
      />
      <p id="edited-status" className="au-sub au-editor-foot">
        {problem ?? `${text.split("\n").length} lines`}
      </p>
    </div>
  );
}

export function NoteField() {
  const [n, setN] = useState(0);
  const left = 500 - n;
  return (
    <div className="au-field">
      <label htmlFor="note">Note (optional)</label>
      <div className="au-note">
        <input
          id="note"
          name="note"
          maxLength={500}
          className="au-input"
          placeholder="Why this copy differs"
          onChange={(e) => setN(e.currentTarget.value.length)}
        />
        <span className="au-limit" data-warn={left < 50 ? "true" : "false"} aria-hidden="true">
          <svg viewBox="0 0 20 20">
            <circle className="au-ring-track" cx="10" cy="10" r="8" />
            <circle
              className="au-ring-fill"
              cx="10"
              cy="10"
              r="8"
              pathLength={100}
              strokeDasharray={`${(n / 500) * 100} 100`}
              transform="rotate(-90 10 10)"
            />
          </svg>
          {left}
        </span>
      </div>
    </div>
  );
}
