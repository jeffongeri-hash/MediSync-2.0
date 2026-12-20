// Cross-site posts are refused. Same-origin forms and server actions send Origin or Fetch Metadata.
export function csrfAllows(input: {
  method: string;
  origin: string | null;
  host: string | null;
  fetchSite: string | null;
}): boolean {
  const method = input.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;
  const site = input.fetchSite?.toLowerCase() ?? null;
  if (site === "same-origin" || site === "same-site" || site === "none") return true;
  // A browser cross-site POST always sends Origin. A missing Origin is a non-browser client.
  if (!input.origin) return site !== "cross-site";
  if (!input.host) return false;
  try {
    return new URL(input.origin).host === input.host;
  } catch {
    return false;
  }
}
