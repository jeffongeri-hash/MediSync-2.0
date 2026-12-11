// Retry a FHIR call on 429 or 5xx. Honor Retry-After when it is a small number of seconds.
// Interactive chart reads must not sit in that backoff: a 504 gets one fast retry, and an abort does not retry.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function fhirStatus(err: unknown): number | undefined {
  const status =
    (err as { status?: unknown; statusCode?: unknown })?.status ??
    (err as { statusCode?: unknown })?.statusCode;
  return typeof status === "number" ? status : undefined;
}

export function isAbortError(err: unknown): boolean {
  const name = (err as { name?: unknown })?.name;
  return name === "AbortError" || name === "TimeoutError";
}

/** 429 and 5xx, except 504, which is retried once on a short pause instead of the long backoff. */
export function retryableStatus(status: number | undefined): boolean {
  return (
    status === 429 || (status !== undefined && status >= 500 && status <= 599 && status !== 504)
  );
}

/** Rejects with AbortError when `p` is still pending after `ms`. */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(Object.assign(new Error("timeout"), { name: "AbortError" }));
    }, ms);
    p.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export async function withFhirRetry<T>(
  op: () => Promise<T>,
  opts: { attempts?: number; pause?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const attempts = opts.attempts ?? 4;
  const pause = opts.pause ?? sleep;
  let wait = 200;
  let last: unknown;
  let gatewayRetries = 0;
  for (let i = 0; i < attempts; i++) {
    try {
      return await op();
    } catch (err) {
      last = err;
      if (isAbortError(err)) throw err;
      const status = fhirStatus(err);
      if (status === 504) {
        if (gatewayRetries >= 1 || i === attempts - 1) throw err;
        gatewayRetries++;
        await pause(100);
        continue;
      }
      if (!retryableStatus(status) || i === attempts - 1) throw err;
      const header = (err as { headers?: { get?: (n: string) => string | null } }).headers?.get?.(
        "retry-after",
      );
      const seconds = header ? Number(header) : NaN;
      await pause(
        Number.isFinite(seconds) && seconds >= 0 && seconds <= 30 ? seconds * 1000 : wait,
      );
      wait = Math.min(wait * 2, 5_000);
    }
  }
  throw last;
}
