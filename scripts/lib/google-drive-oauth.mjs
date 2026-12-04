/**
 * Google Drive OAuth 2.0 access-token provider (server/CLI only).
 * Uses refresh-token grant; never logs credentials or persists access tokens.
 * Set GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET,
 * GOOGLE_OAUTH_REFRESH_TOKEN. Legacy short-lived ACCESS_TOKEN is a fallback.
 */
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const env = (name) => process.env[name]?.trim() || "";
export function createDriveTokenProvider({ fetchImpl = fetch } = {}) {
  const clientId = env("GOOGLE_OAUTH_CLIENT_ID");
  const clientSecret = env("GOOGLE_OAUTH_CLIENT_SECRET");
  const refreshToken = env("GOOGLE_OAUTH_REFRESH_TOKEN");
  const hasAnyRefresh = Boolean(clientId || clientSecret || refreshToken);
  if (hasAnyRefresh && !(clientId && clientSecret && refreshToken)) {
    throw new Error("Google OAuth refresh requires GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and GOOGLE_OAUTH_REFRESH_TOKEN");
  }
  const legacyToken = env("GOOGLE_DRIVE_ACCESS_TOKEN");
  if (!hasAnyRefresh && !legacyToken) {
    throw new Error("Missing Google OAuth refresh credentials (or GOOGLE_DRIVE_ACCESS_TOKEN)");
  }
  let cached = null;
  let expiresAt = 0;
  let pending = null;
  const refresh = async () => {
    if (!hasAnyRefresh) return legacyToken;
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });
    const response = await fetchImpl(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      throw new Error(`Google OAuth token refresh failed HTTP ${response.status}; check client credentials, token validity and consent-screen status`);
    }
    const payload = await response.json();
    if (typeof payload.access_token !== "string" ||
        !Number.isFinite(Number(payload.expires_in)) || Number(payload.expires_in) < 60) {
      throw new Error("Google OAuth token refresh returned an invalid response");
    }
    cached = payload.access_token;
    expiresAt = Date.now() + Number(payload.expires_in) * 1000;
    return cached;
  };
  return {
    async getToken({ force = false } = {}) {
      if (!force && cached && Date.now() < expiresAt - 60_000) return cached;
      if (!hasAnyRefresh) return legacyToken;
      if (!pending) pending = refresh().finally(() => { pending = null; });
      return pending;
    },
    refreshEnabled: hasAnyRefresh,
  };
}
