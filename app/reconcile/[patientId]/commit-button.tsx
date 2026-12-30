"use client";

import { useFormStatus } from "react-dom";

/** Must sit inside the commit form so the browser cannot submit a second time while the first is in flight. */
export function CommitButton() {
  const { pending } = useFormStatus();
  return (
    <button
      className="au-btn"
      data-variant="primary"
      data-busy={pending ? "true" : undefined}
      type="submit"
      disabled={pending}
      aria-busy={pending}
    >
      <span className="au-btn-mark" aria-hidden="true">
        {pending ? <span className="au-spin" /> : null}
      </span>
      <span className="au-btn-label">{pending ? "Committing…" : "Commit accepted lines"}</span>
    </button>
  );
}
