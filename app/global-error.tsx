"use client";

import "./globals.css";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body>
        <main className="page">
          <header className="masthead">
            <p className="eyebrow">MediSync</p>
            <h1>Something went wrong</h1>
            <p className="lede">
              The reference is {error.digest ?? "unavailable"}. No record content is shown here.
            </p>
          </header>
          <p>
            <button className="button" type="button" onClick={() => reset()}>
              Try again
            </button>
          </p>
        </main>
      </body>
    </html>
  );
}
