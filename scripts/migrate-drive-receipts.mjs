/**
 * akmic合同会社: Google Drive受付画像 → Supabase Storage (正式保管)
 * Node.js 20+ / postgres
 * Safe default: dry run. --execute is required to write.
 *
 * Required: DATABASE_URL
 * Execute mode also requires SUPABASE_URL, SUPABASE_SECRET_KEY (preferred),
 * GOOGLE_DRIVE_ACCESS_TOKEN (Drive read-only OAuth scope).
 * Legacy SUPABASE_SERVICE_ROLE_KEY is accepted as a fallback.
 *
 * Existing receipt and original Google Drive source are never altered.
 * Journal links move atomically to the new receipt to avoid double counting.
 * Storage is downloaded and SHA-256 verified before any DB write.
 */
import postgres from 'postgres';
import { createHash, randomUUID } from 'node:crypto';

const execute = process.argv.includes('--execute');
const limitPos = process.argv.indexOf('--limit');
const limit = limitPos >= 0 ? Number(process.argv[limitPos + 1]) : 1000;
if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('--limit must be 1..1000');
const must = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
};
const sql = postgres(must('DATABASE_URL'), { max: 2, idle_timeout: 10, connect_timeout: 15 });
const baseUrl = execute ? must('SUPABASE_URL').replace(/\/$/, '') : undefined;
const storageKey = execute
  ? (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)
  : undefined;
if (execute && !storageKey) {
  throw new Error('Missing SUPABASE_SECRET_KEY (or legacy SUPABASE_SERVICE_ROLE_KEY)');
}
if (execute && !storageKey.startsWith('sb_secret_') && storageKey.split('.').length !== 3) {
  throw new Error('Unsupported Storage API key format: expected sb_secret_ key or legacy JWT');
}
// New sb_secret_ keys belong only in the apikey header; they are NOT JWTs.
const storageAuthHeaders = execute
  ? (storageKey.startsWith('sb_secret_')
      ? { apikey: storageKey }
      : { apikey: storageKey, Authorization: `Bearer ${storageKey}` })
  : {};
const driveToken = execute ? must('GOOGLE_DRIVE_ACCESS_TOKEN') : undefined;
const companyId = '3cb6f6ef-3c74-47d9-8266-2ceafcdb2b73';
const bucket = 'accounting-receipts';

function driveIdFrom(record) {
  const match = (record.external_url || '').match(/drive\.google\.com\/file\/d\/([\w-]+)/);
  if (match) return match[1];
  if (
    record.source_record_id &&
    /^[\w-]{20,}$/.test(record.source_record_id) &&
    record.source_system?.startsWith('google_drive')
  ) return record.source_record_id;
  return null;
}
const validMime = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'image/heic': 'heic', 'image/tiff': 'tif',
};
function extension(name) {
  const ext = name?.split('.').pop()?.toLowerCase();
  return ['jpg','jpeg','png','webp','heic','tiff','tif'].includes(ext) ? ext : null;
}
async function fetchDriveImage(id) {
  const response = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`,
    { headers: { Authorization: `Bearer ${driveToken}` }, signal: AbortSignal.timeout(60000) }
  );
  if (!response.ok) throw new Error(`Drive read failed with HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length === 0 || bytes.length > 25_000_000) throw new Error(`Invalid image size: ${bytes.length}`);
  const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  return { bytes, mime };
}
function storageObjectUrl(path) {
  return `${baseUrl}/storage/v1/object/${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`;
}
async function verifyStorage(path, sha256, expectedLength) {
  const response = await fetch(storageObjectUrl(path), {
    headers: storageAuthHeaders,
    signal: AbortSignal.timeout(90000),
  });
  if (!response.ok) throw new Error(`Storage read-back failed with HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const actualHash = createHash('sha256').update(bytes).digest('hex');
  if (actualHash !== sha256 || bytes.length !== expectedLength) {
    throw new Error('Storage read-back SHA-256/size mismatch; DB was NOT modified');
  }
  return bytes.length;
}
async function uploadStorage(path, bytes, mime, sha256) {
  const response = await fetch(storageObjectUrl(path), {
    method: 'POST',
    headers: {
      ...storageAuthHeaders,
      'content-type': mime,
      'cache-control': 'private, max-age=0',
      'x-upsert': 'false',
    },
    body: bytes,
    signal: AbortSignal.timeout(90000),
  });
  // A prior run may have uploaded the file but failed before the DB transaction.
  // Reuse only a byte-for-byte verified object; never overwrite or silently skip.
  let reused = response.status === 409;
  if (!response.ok && response.status === 400) {
    // Some Storage API versions report duplicate-object errors as HTTP 400.
    const detailText = await response.text().catch(() => '');
    let detail = {};
    try { detail = JSON.parse(detailText); } catch { /* Non-JSON response */ }
    const code = String(detail.code || detail.error || '').toLowerCase();
    reused = code === 'resourcealreadyexists' || code === 'already_exists' ||
      code === 'duplicate' || code === 'keyalreadyexists';
    if (!reused) throw new Error(`Storage upload failed HTTP 400: ${detailText.slice(0, 500)}`);
  }
  if (!response.ok && !reused) {
    throw new Error(`Storage upload failed with HTTP ${response.status}`);
  }
  const verifiedBytes = await verifyStorage(path, sha256, bytes.length);
  return { reused, verifiedBytes };
}

try {
  const sources = await sql`
    select distinct on (r.id)
      r.id as old_receipt_id, r.company_id, r.receipt_code, r.transaction_date,
      r.transaction_date::text as transaction_date_text,
      fy.name as fiscal_year_name,
      r.supplier_name, r.amount, r.currency, r.document_kind, r.original_filename,
      r.mime_type, r.source_system, r.source_record_id, r.external_url,
      r.source_metadata
    from accounting.receipts r
    join accounting.journal_receipts jr on jr.receipt_id = r.id
    join accounting.journals j on j.id = jr.journal_id and j.status = 'posted'
    join accounting.fiscal_years fy on fy.id = j.fiscal_year_id and fy.name = '2025年度'
    where r.company_id = ${companyId}::uuid
      and r.mime_type like 'image/%'
      -- Migrated receipt rows retain the original Drive URL for provenance.
      -- Exclude them explicitly to avoid recursively migrating Storage objects.
      and r.source_system is distinct from 'storage_migrated_from_google_drive'
      and r.storage_path is null
      and (r.external_url like '%drive.google.com%' or r.source_system like '%google_drive%')
      and not exists (
        select 1 from accounting.receipts newer
        where newer.supersedes_receipt_id = r.id
          and newer.storage_bucket = ${bucket}
      )
    order by r.id
    limit ${limit}
  `;
  console.log(`mode=${execute ? 'EXECUTE' : 'DRY RUN'} candidates=${sources.length}`);
  let completed = 0, skipped = 0, failed = 0;

  for (const source of sources) {
    const driveId = driveIdFrom(source);
    if (!driveId) {
      console.log(`SKIP ${source.receipt_code}: no usable Drive file ID`);
      skipped++;
      continue;
    }
    console.log(`${execute ? 'COPY' : 'PLAN'} ${source.receipt_code} Drive ID ${driveId}`);
    if (!execute) continue;

    try {
      const { bytes, mime: receivedMime } = await fetchDriveImage(driveId);
      const mime = validMime[receivedMime] ? receivedMime : source.mime_type;
      if (!validMime[mime]) throw new Error(`Unsupported MIME type: ${mime}`);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const ext = validMime[mime] || extension(source.original_filename);
      // Prefer the accounting period of the posted journal over calendar year.
      // The source query filters for 2025年度, so every candidate belongs here.
      const fiscalYear = source.fiscal_year_name;
      if (!/^\d{4}年度$/.test(fiscalYear || '')) {
        throw new Error(`Invalid fiscal year for receipt ${source.receipt_code}`);
      }
      const path = `akmic/fy${fiscalYear.slice(0, 4)}/${source.old_receipt_id}/${sha256}.${ext}`;

      const already = await sql`
        select id from accounting.receipts
        where supersedes_receipt_id = ${source.old_receipt_id}::uuid
          and storage_bucket = ${bucket}
        limit 1
      `;
      if (already.length) {
        console.log('SKIP: already migrated');
        skipped++;
        continue;
      }

      const storageResult = await uploadStorage(path, bytes, mime, sha256);
      await sql.begin(async (tx) => {
        const sourceMetadata = {
          ...(source.source_metadata || {}),
          storage_migration: {
            from: 'google_drive', drive_id: driveId,
            source_receipt_id: source.old_receipt_id, sha256,
            verified_bytes: bytes.length, original_preserved: true,
          },
        };
        const [created] = await tx`
          insert into accounting.receipts
            (id, company_id, receipt_code, transaction_date, supplier_name, amount,
             currency, document_kind, storage_bucket, storage_path, original_filename,
             mime_type, sha256, supersedes_receipt_id, source_metadata, source_system,
             source_record_id, external_url)
          values
            (${randomUUID()}::uuid, ${source.company_id}::uuid,
             ${'STG-' + source.old_receipt_id}, ${source.transaction_date},
             ${source.supplier_name}, ${source.amount}, ${source.currency},
             ${source.document_kind}, ${bucket}, ${path},
             ${source.original_filename}, ${mime}, ${sha256},
             ${source.old_receipt_id}::uuid, ${tx.json(sourceMetadata)},
             'storage_migrated_from_google_drive', ${driveId}, ${source.external_url})
          returning id
        `;

        // Preserve the original receipt as history, but MOVE its journal links.
        // journal_book_v counts journal_receipts rows, so linking both would
        // double the visible receipt count. All linked journals are preserved.
        const oldLinks = await tx`
          select journal_id, relation_type from accounting.journal_receipts
          where receipt_id = ${source.old_receipt_id}::uuid
          for update
        `;
        if (oldLinks.length === 0) throw new Error('Source receipt lost its journal links');
        await tx`
          insert into accounting.journal_receipts(journal_id, receipt_id, relation_type)
          select jr.journal_id, ${created.id}::uuid, jr.relation_type
          from accounting.journal_receipts jr
          where jr.receipt_id = ${source.old_receipt_id}::uuid
          on conflict (journal_id, receipt_id) do nothing
        `;
        const removed = await tx`
          delete from accounting.journal_receipts
          where receipt_id = ${source.old_receipt_id}::uuid
          returning journal_id
        `;
        if (removed.length !== oldLinks.length) {
          throw new Error('Journal link transfer count mismatch');
        }
        await tx`
          insert into accounting.audit_logs
            (company_id, actor_kind, action, target_type, target_id, after_data)
          values (${source.company_id}::uuid, 'system',
                  'drive_to_supabase_storage_migration', 'receipt',
                  ${created.id}::uuid,
                  ${tx.json({
                    old_receipt_id: source.old_receipt_id, storage_bucket: bucket,
                    storage_path: path, sha256, drive_id: driveId,
                    verified_file_size: storageResult.verifiedBytes,
                    source_links_replaced: oldLinks.length,
                    storage_object_reused: storageResult.reused,
                  })})
        `;
      });
      const verification = await sql`
        select id, sha256, storage_path from accounting.receipts
        where supersedes_receipt_id = ${source.old_receipt_id}::uuid
          and storage_bucket = ${bucket}
      `;
      if (!verification.some((r) => r.sha256 === sha256 && r.storage_path === path)) {
        throw new Error('Post-upload DB verification failed');
      }
      const remainingLinks = await sql`
        select count(*)::int as n from accounting.journal_receipts
        where receipt_id = ${source.old_receipt_id}::uuid
      `;
      if (Number(remainingLinks[0]?.n ?? -1) !== 0) {
        throw new Error('Post-migration check: source links were not fully transferred');
      }
      console.log(`OK ${source.receipt_code}: ${path} SHA256=${sha256} bytes=${storageResult.verifiedBytes} reused=${storageResult.reused}`);
      completed++;
    } catch (error) {
      failed++;
      console.error(`ERROR ${source.receipt_code}: ${error.message}`);
    }
  }
  console.log(`RESULT completed=${completed} skipped=${skipped} failed=${failed} dry_run=${!execute}`);
  if (failed) process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
