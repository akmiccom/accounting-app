import test from "node:test";
import assert from "node:assert/strict";
import { createDriveTokenProvider } from "../scripts/lib/google-drive-oauth.mjs";

function withEnv(env, run) {
  const names = ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "GOOGLE_OAUTH_REFRESH_TOKEN", "GOOGLE_DRIVE_ACCESS_TOKEN"];
  const original = Object.fromEntries(names.map((key) => [key, process.env[key]]));
  for (const key of names) delete process.env[key];
  Object.assign(process.env, env);
  return Promise.resolve().then(run).finally(() => {
    for (const key of names) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });
}

test("legacy token without refresh credentials", async () => {
  await withEnv({ GOOGLE_DRIVE_ACCESS_TOKEN: "legacy" }, async () => {
    const provider = createDriveTokenProvider();
    assert.equal(provider.refreshEnabled, false);
    assert.equal(await provider.getToken(), "legacy");
  });
});

test("refresh credentials take precedence and cache short-lived access token", async () => {
  await withEnv({
    GOOGLE_OAUTH_CLIENT_ID: "test-client",
    GOOGLE_OAUTH_CLIENT_SECRET: "test-secret",
    GOOGLE_OAUTH_REFRESH_TOKEN: "test-refresh",
    GOOGLE_DRIVE_ACCESS_TOKEN: "legacy",
  }, async () => {
    let calls = 0;
    const provider = createDriveTokenProvider({
      fetchImpl: async (url, options) => {
        calls++;
        assert.equal(url, "https://oauth2.googleapis.com/token");
        assert.equal(options.method, "POST");
        assert.equal(new URLSearchParams(options.body).get("grant_type"), "refresh_token");
        return { ok: true, json: async () => ({ access_token: "new-token-" + calls, expires_in: 3600 }) };
      },
    });
    assert.equal(await provider.getToken(), "new-token-1");
    assert.equal(await provider.getToken(), "new-token-1");
    assert.equal(await provider.getToken({ force: true }), "new-token-2");
    assert.equal(calls, 2);
  });
});

test("bad refresh credentials fail without exposing secrets", async () => {
  await withEnv({
    GOOGLE_OAUTH_CLIENT_ID: "test-client",
    GOOGLE_OAUTH_CLIENT_SECRET: "do-not-leak",
    GOOGLE_OAUTH_REFRESH_TOKEN: "also-do-not-leak",
  }, async () => {
    const provider = createDriveTokenProvider({
      fetchImpl: async () => ({ ok: false, status: 400 }),
    });
    await assert.rejects(
      () => provider.getToken(),
      (error) => error.message.includes("HTTP 400") &&
        !error.message.includes("do-not-leak")
    );
  });
});

test("incomplete configuration fails before API calls", async () => {
  await withEnv({ GOOGLE_OAUTH_CLIENT_ID: "test-client" }, () => {
    assert.throws(() => createDriveTokenProvider(), /refresh requires/);
  });
});
