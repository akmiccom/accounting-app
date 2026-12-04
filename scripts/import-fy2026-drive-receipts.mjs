/**
 * FY2026: Google Drive folder -> private Storage -> immutable receipts + journal link.
 * Conservative importer: only machine-readable filenames are eligible:
 *   YYYY-MM-DD_1234_merchant.jpg (or png/webp)
 * The transaction date and amount MUST match a unique posted expense journal,
 * and the merchant MUST appear in its description or memo.
 *
 * Default is PREVIEW (read-only). --execute performs writes. Never auto-post.
 * Requires DATABASE_URL, GOOGLE_DRIVE_FOLDER_ID and either Google OAuth
 * refresh credentials or a legacy GOOGLE_DRIVE_ACCESS_TOKEN. Execute mode
 * additionally needs SUPABASE_URL and SUPABASE_SECRET_KEY.
 * Tokens refresh automatically; scheduling remains external.
 */
import postgres from "postgres";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createDriveTokenProvider } from "./lib/google-drive-oauth.mjs";

const execute = process.argv.includes("--execute");
const option = (name) => process.argv.find((v) => v.startsWith(`--${name}=`))?.split("=").slice(1).join("=") ?? null;
const folder = option("folder") || process.env.GOOGLE_DRIVE_FOLDER_ID;
const manifestPath = option("manifest") || process.env.RECEIPT_METADATA_MANIFEST;
const limit = option("limit") == null ? 100 : Number(option("limit"));
if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error("--limit= must be 1..1000");
if (!folder || !/^[\w-]{15,}$/.test(folder)) throw new Error("Set GOOGLE_DRIVE_FOLDER_ID or --folder=ID");
const required = (key) => { if (!process.env[key]) throw new Error(`Missing ${key}`); return process.env[key]; };
const companyName = process.env.ACCOUNTING_COMPANY_NAME || "akmic合同会社";
const tokenProvider = createDriveTokenProvider();
const sql = postgres(required("DATABASE_URL"), { max: 2, idle_timeout: 10, connect_timeout: 15 });
const baseUrl = execute ? required("SUPABASE_URL").replace(/\/$/, "") : "";
const secret = execute ? (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY) : "";
if (execute && !secret) throw new Error("Missing SUPABASE_SECRET_KEY");
const auth = !execute ? {} : secret.startsWith("sb_secret_")
  ? { apikey: secret }
  : { apikey: secret, Authorization: `Bearer ${secret}` };
const bucket = "accounting-receipts";
const sourceSystem = "google_drive_fy2026_auto";
const allowed = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const expenseCodes = [
  "MF-2B343EAC1E57",  // 通信費
  "MF-37CC386215C9",  // 福利厚生費
  "MF-3D8221758B7E",  // 会議費
  "MF-439C2D69C6B2",  // 接待交際費
  "MF-C1F967D6EC4F",  // 旅費交通費
  "MF21-6D5DCE425D85", // 新聞図書費
];
// Additional account codes can be explicitly opted in without fuzzy names.
const moreCodes = (process.env.RECEIPT_EXPENSE_ACCOUNT_CODES || "")
  .split(",").map((v) => v.trim()).filter(Boolean);
const matchingCodes = [...new Set([...expenseCodes, ...moreCodes])];
const hash = (data) => createHash("sha256").update(data).digest("hex");
const normalize = (s) => String(s || "").normalize("NFKC").toLowerCase().replace(/[\s　]+/g, "");
const metadataByDriveId = new Map();
if (manifestPath) {
  const parsed = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!Array.isArray(parsed)) throw new Error("Metadata manifest must be a JSON array");
  for (const item of parsed) {
    if (!item || !/^[\w-]{15,}$/.test(item.drive_id || "")) {
      throw new Error("Invalid drive_id in metadata manifest");
    }
    if (metadataByDriveId.has(item.drive_id)) throw new Error("Duplicate drive_id in manifest");
    const amount = Number(item.amount);
    const date = String(item.transaction_date || "");
    const merchant = String(item.supplier_name || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isSafeInteger(amount) ||
        amount < 1 || merchant.length < 2) {
      throw new Error("Incomplete metadata manifest entry");
    }
    const parsedDate = new Date(`${date}T00:00:00Z`);
    if (Number.isNaN(parsedDate.valueOf()) || parsedDate.toISOString().slice(0, 10) !== date) {
      throw new Error("Invalid manifest transaction_date");
    }
    metadataByDriveId.set(item.drive_id, { date, amount, merchant });
  }
}
const parseName = (name) => {
  const m = name.match(/^(\d{4}-\d{2}-\d{2})_(\d{1,10})_(.+)\.(jpg|jpeg|png|webp)$/i);
  if (!m || !m[3].trim() || Number(m[2]) <= 0) return null;
  const date = new Date(`${m[1]}T00:00:00Z`);
  if (Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== m[1]) return null;
  return { date: m[1], amount: Number(m[2]), merchant: m[3].trim() };
};
const driveFetch = async (url) => {
  const request = async (force = false) => fetch(url, {
    headers: { Authorization: `Bearer ${await tokenProvider.getToken({ force })}` },
    signal: AbortSignal.timeout(60000),
  });
  let res = await request();
  // One forced refresh for revoked/expired in-memory access tokens.
  if (res.status === 401 && tokenProvider.refreshEnabled) {
    await res.body?.cancel();
    res = await request(true);
  }
  if (!res.ok) {
    // Restrict diagnostics to known Google error identifiers; never dump
    // arbitrary response bodies, authorization URLs, or credentials.
    const payload = await res.json().catch(() => null);
    const reason = payload?.error?.errors?.[0]?.reason;
    const status = payload?.error?.status;
    const safe = (value) => typeof value === "string" &&
      /^[a-zA-Z][a-zA-Z0-9_]{0,79}$/.test(value) ? value : null;
    const parts = [safe(reason), safe(status)].filter(Boolean);
    throw new Error(`Drive HTTP ${res.status}${parts.length ? " (" + parts.join(", ") + ")" : ""}`);
  }
  return res;
};
const storageUrl = (path) =>
  `${baseUrl}/storage/v1/object/${bucket}/${path.split("/").map(encodeURIComponent).join("/")}`;
async function downloadStorage(path) {
  const res = await fetch(storageUrl(path), { headers: auth, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`Storage GET HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}
async function copyStorage(path, bytes, mime, digest) {
  const res = await fetch(storageUrl(path), {
    method: "POST", headers: { ...auth, "content-type": mime, "x-upsert": "false" },
    body: bytes, signal: AbortSignal.timeout(60000),
  });
  let reused = res.status === 409;
  if (!res.ok && res.status === 400) {
    const response = await res.json().catch(() => ({}));
    reused = ["keyalreadyexists", "resourcealreadyexists", "duplicate", "already_exists"]
      .includes(String(response.code || response.error || "").toLowerCase());
  }
  if (!res.ok && !reused) throw new Error(`Storage POST HTTP ${res.status}`);
  const verified = await downloadStorage(path);
  if (verified.byteLength !== bytes.byteLength || hash(verified) !== digest) {
    throw new Error("Storage readback hash/size mismatch");
  }
  return reused;
}
try {
  const companies = await sql`
    select c.id as company_id, fy.id as fiscal_year_id,
      fy.start_date::text as start_date, fy.end_date::text as end_date
    from accounting.companies c
    join accounting.fiscal_years fy on fy.company_id = c.id
    where c.name = ${companyName} and fy.name = '2026年度'
  `;
  if (companies.length !== 1) throw new Error("FY2026 company/year not uniquely found");
  const { company_id: companyId, fiscal_year_id: fyId, start_date: start, end_date: end } = companies[0];

  const files = [];
  let pageToken = "";
  do {
    const params = new URLSearchParams({
      q: `'${folder}' in parents and trashed = false`,
      fields: "nextPageToken,files(id,name,mimeType,size,webViewLink)",
      pageSize: "1000",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const page = await (await driveFetch(`https://www.googleapis.com/drive/v3/files?${params}`)).json();
    for (const file of page.files || []) files.push(file);
    pageToken = page.nextPageToken || "";
  } while (pageToken && files.length < 20000);

  let planned = 0, completed = 0, rejected = 0, failed = 0, duplicates = 0;
  for (const file of files.slice(0, limit)) {
    try {
      // Prefer reviewed AI/OCR metadata when supplied; fall back to structured filename.
      const info = metadataByDriveId.get(file.id) || parseName(file.name || "");
      if (!info || !(file.mimeType in allowed)) {
        console.log(`REVIEW ${file.name}: unsupported filename or type`);
        rejected++; continue;
      }
      if (info.date < start || info.date > end) {
        console.log(`REVIEW ${file.name}: outside FY2026`); rejected++; continue;
      }
      const existing = await sql`
        select id from accounting.receipts
        where company_id=${companyId}::uuid and source_system=${sourceSystem}
          and source_record_id=${file.id} limit 1
      `;
      if (existing.length) { console.log(`SKIP ${file.name}: imported`); duplicates++; continue; }
      const candidates = await sql`
        select distinct j.id, j.description, j.memo, j.total_debit
        from accounting.journals j
        join accounting.journal_lines jl on jl.journal_id=j.id and jl.side='debit'
        join accounting.accounts a on a.id=jl.account_id
        where j.company_id=${companyId}::uuid and j.fiscal_year_id=${fyId}::uuid
          and j.status='posted' and j.entry_date=${info.date}::date
          and j.total_debit=${info.amount}
          and a.code=any(${sql.array(matchingCodes)})
          and not exists(select 1 from accounting.journal_receipts jr where jr.journal_id=j.id)
      `;
      const matches = candidates.filter((j) => {
        const merchant = normalize(info.merchant);
        return merchant.length >= 2 &&
          [normalize(j.description), normalize(j.memo)]
            .some((s) => s.includes(merchant));
      });
      if (matches.length !== 1) {
        console.log(`REVIEW ${file.name}: matching posted expense journals=${matches.length}`);
        rejected++; continue;
      }
      console.log(`${execute ? "IMPORT" : "PLAN"} ${file.name} -> journal ${matches[0].id}`);
      planned++;
      if (!execute) continue;

      const drive = await driveFetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`
      );
      const actualMime = drive.headers.get("content-type")?.split(";")[0]?.toLowerCase();
      if (!(actualMime in allowed)) throw new Error("Invalid downloaded MIME");
      const bytes = new Uint8Array(await drive.arrayBuffer());
      if (!bytes.length || bytes.length > 25_000_000) throw new Error("Unexpected image size");
      const digest = hash(bytes);
      const sameBytes = await sql`
        select id from accounting.receipts
        where company_id=${companyId}::uuid and sha256=${digest}
        limit 1
      `;
      if (sameBytes.length) {
        console.log(`REVIEW ${file.name}: SHA256 already registered (manual check)`);
        rejected++; continue;
      }
      const path = `akmic/fy2026/drive-${file.id}/${digest}.${allowed[actualMime]}`;
      const reused = await copyStorage(path, bytes, actualMime, digest);
      await sql.begin(async (tx) => {
        // Recheck all idempotency/matching invariants inside the transaction.
        const previous = await tx`
          select id from accounting.receipts
          where company_id=${companyId}::uuid and
            (sha256=${digest}
             or (storage_bucket=${bucket} and storage_path=${path})
             or (source_system=${sourceSystem} and source_record_id=${file.id}))
          limit 1
        `;
        if (previous.length) throw new Error("Receipt already registered");
        const journal = await tx`
          select id from accounting.journals where id=${matches[0].id}::uuid
            and status='posted' and fiscal_year_id=${fyId}::uuid for share
        `;
        const links = await tx`
          select journal_id from accounting.journal_receipts
          where journal_id=${matches[0].id}::uuid for update
        `;
        if (journal.length !== 1 || links.length) throw new Error("Journal no longer eligible");
        const receiptCode = `FY26-${file.id}`;
        const inserted = await tx`
          insert into accounting.receipts (
            company_id, receipt_code, transaction_date, supplier_name,
            amount, currency, document_kind, storage_bucket, storage_path,
            original_filename, mime_type, sha256, source_system, source_record_id,
            external_url, source_metadata
          ) values (
            ${companyId}::uuid, ${receiptCode}, ${info.date}::date, ${info.merchant},
            ${info.amount}, 'JPY', 'electronic_original', ${bucket}, ${path},
            ${file.name}, ${actualMime}, ${digest}, ${sourceSystem}, ${file.id},
            ${file.webViewLink || null},
            ${tx.json({ matched_journal_id: matches[0].id, parsing_method: "structured_filename", fiscal_year: "2026年度", bytes: bytes.length, storage_reused: reused })}
          ) returning id
        `;
        await tx`
          insert into accounting.journal_receipts(journal_id,receipt_id,relation_type)
          values(${matches[0].id}::uuid,${inserted[0].id}::uuid,'evidence')
        `;
        await tx`
          insert into accounting.audit_logs(company_id,actor_kind,action,target_type,target_id,after_data)
          values(${companyId}::uuid,'system','fy2026_drive_receipt_import','receipt',
            ${inserted[0].id}::uuid,
            ${tx.json({ drive_id: file.id, journal_id: matches[0].id, sha256: digest, storage_path: path })})
        `;
      });
      completed++;
      console.log(`OK ${file.name}: ${path}`);
    } catch (e) {
      failed++; console.error(`ERROR ${file.name}: ${e.message}`);
    }
  }
  console.log(`RESULT mode=${execute ? "EXECUTE" : "PREVIEW"} scanned=${Math.min(files.length,limit)} planned=${planned} completed=${completed} review=${rejected} duplicate=${duplicates} failed=${failed}`);
  if (failed) process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
