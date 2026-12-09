/**
 * Start the local Next.js development server with accounting-scoped credentials.
 * Node's --env-file normally loses to pre-existing Windows environment variables.
 * This runner overrides only accounting DB/Storage variables from .env.local.
 * It does not change persistent Windows environment variables.
 */
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { spawn } from "node:child_process";
import { resolve } from "node:path";

const file = parseEnv(readFileSync(resolve(".env.local"), "utf8"));
const keys = ["SUPABASE_URL", "SUPABASE_SECRET_KEY", "DATABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "JOURNAL_WRITE_ENABLED"];
const env = { ...process.env };
for (const key of keys) {
  if (Object.hasOwn(file, key)) env[key] = file[key];
  else delete env[key]; // Prevent keys from another Supabase project leaking in.
}
const expected = "https://ammkeymttjfmtembpcnt.supabase.co";
if (env.SUPABASE_URL?.replace(/\/$/, "") !== expected) {
  throw new Error("Accounting SUPABASE_URL in .env.local does not match expected project");
}
if (!env.SUPABASE_SECRET_KEY || !env.DATABASE_URL) {
  throw new Error("Missing accounting SUPABASE_SECRET_KEY or DATABASE_URL in .env.local");
}
console.log("Accounting environment selected from .env.local (no secrets shown).");
const cli = resolve("node_modules/next/dist/bin/next");
const child = spawn(process.execPath, [cli, "dev", "--hostname", "127.0.0.1", ...process.argv.slice(2)], {
  stdio: "inherit",
  env,
  windowsHide: false,
});
child.on("error", (error) => {
  console.error("Cannot start Next.js:", error.message);
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
