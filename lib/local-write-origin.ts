/**
 * CSRF origin check for the local-only accounting write endpoints.
 * NextRequest.url can be normalized to an internal loopback address by Next.js.
 * Compare the browser Origin to the incoming Host header instead.
 * Both must be HTTP loopback with the identical host and port.
 */
export function isLocalAccountingWriteOrigin(host: string | null, origin: string | null): boolean {
  if (!host || !origin || !/^(localhost|127\.0\.0\.1)(?::\d{1,5})?$/i.test(host)) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" || parsed.username || parsed.password ||
        parsed.pathname !== "/" || parsed.search || parsed.hash) return false;
    return parsed.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}
