// Retry a FHIR call on 429 or 5xx. Honor Retry-After when it is a small number of seconds.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function fhirStatus(err: unknown): number | undefined {
  const status = (err as { status?: unknown; statusCode?: unknown })?.status ??
    (err as { statusCode?: unknown })?.statusCode;
  return typeof status === "number" ? status : undefined;
}

export function retryableStatus(status: number | undefined): boolean {
  return status === 429 || (status !== undefined && status >= 500 && status <= 599);
}

export async function withFhirRetry<T>(
  op: () => Promise<T>,
  opts: { attempts?: number; pause?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const attempts = opts.attempts ?? 4;
  const pause = opts.pause ?? sleep;
  let wait = 200;
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await op();
    } catch (err) {
      last = err;
      const status = fhirStatus(err);
      if (!retryableStatus(status) || i === attempts - 1) throw err;
      const header = (err as { headers?: { get?: (n: string) => string | null } }).headers?.get?.(
        "retry-after",
      );
      const seconds = header ? Number(header) : NaN;
      await pause(Number.isFinite(seconds) && seconds >= 0 && seconds <= 30 ? seconds * 1000 : wait);
      wait = Math.min(wait * 2, 5_000);
    }
  }
  throw last;
}
