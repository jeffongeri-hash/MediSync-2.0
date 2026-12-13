"use client";

import { useFormStatus } from "react-dom";

/** Must sit inside the commit form so the browser cannot submit a second time while the first is in flight. */
export function CommitButton() {
  const { pending } = useFormStatus();
  return (
    <button className="button" type="submit" disabled={pending} aria-busy={pending}>
      {pending ? "Committing…" : "Commit accepted lines"}
    </button>
  );
}
