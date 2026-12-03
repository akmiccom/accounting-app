/**
 * Rehome already-migrated akmic receipts into a fiscal-year Storage prefix.
 * Safe by default: dry run. --execute copies+verifies then atomically updates
 * a superseding immutable receipt and transfers journal links atomically.
 * Original Storage objects and immutable receipt history remain intact.
 */
import postgres from 'postgres';
import { createHash, randomUUID } from 'node:crypto';

const execute = process.argv.includes('--execute');
const limitIndex = process.argv.indexOf('--limit');
const limit = limitIndex < 0 ? 100 : Number(process.argv[limitIndex + 1]);
if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('--limit must be 1..1000');

const must = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
};
const sql = postgres(must('DATABASE_URL'), { max: 2, idle_timeout: 10, connect_timeout: 15 });
const baseUrl = execute ? must('SUPABASE_URL').replace(/\/$/, '') : undefined;
const key = execute ? (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY) : undefined;
if (execute && !key) throw new Error('Missing SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY)');
if (execute && !key.startsWith('sb_secret_') && key.split('.').length !== 3) {
  throw new Error('Unsupported Storage key format');
}
const headers = execute
  ? key.startsWith('sb_secret_')
    ? { apikey: key }
    : { apikey: key, Authorization: `Bearer ${key}` }
  : {};
const companyId = '3cb6f6ef-3c74-47d9-8266-2ceafcdb2b73';
const bucket = 'accounting-receipts';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const url = (path) =>
  `${baseUrl}/storage/v1/object/${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`;

async function download(path) {
  const response = await fetch(url(path), {
    headers,
    signal: AbortSignal.timeout(90000),
  });
  if (!response.ok) throw new Error(`Storage GET failed HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 25_000_000) throw new Error('Unexpected file size');
  return bytes;
}
async function copyAndVerify(oldPath, newPath, expectedHash, mime) {
  const source = await download(oldPath);
  if (hash(source) !== expectedHash) throw new Error('Original SHA256 mismatch; database unchanged');
  const response = await fetch(url(newPath), {
    method: 'POST',
    headers: { ...headers, 'content-type': mime, 'x-upsert': 'false', 'cache-control': 'private, max-age=0' },
    body: source,
    signal: AbortSignal.timeout(90000),
  });
  let reused = response.status === 409;
  if (!response.ok && response.status === 400) {
    const detailText = await response.text().catch(() => '');
    let detail = {};
    try { detail = JSON.parse(detailText); } catch { /* Non-JSON response */ }
    reused = ['resourcealreadyexists', 'already_exists', 'duplicate', 'keyalreadyexists'].includes(
      String(detail.code || detail.error || '').toLowerCase()
    );
    if (!reused) throw new Error(`Storage POST failed HTTP 400: ${detailText.slice(0, 500)}`);
  }
  if (!response.ok && !reused) {
    // A diagnostic message is more useful than an HTTP status alone.
    // Never log response headers or credentials.
    const detail = await response.text().catch(() => '');
    throw new Error(`Storage POST failed HTTP ${response.status}: ${detail.slice(0, 500)}`);
  }
  const copied = await download(newPath);
  if (copied.length !== source.length || hash(copied) !== expectedHash) {
    throw new Error('Copied object SHA256/size mismatch; database unchanged');
  }
  return { bytes: copied.length, reused };
}
try {
  const rows = await sql`
    select r.id, r.receipt_code, r.company_id, r.storage_path, r.sha256, r.mime_type,
           r.source_metadata, r.supersedes_receipt_id,
           array_remove(array_agg(distinct fy.name), null) as fiscal_year_names,
           count(distinct jr.journal_id)::int as journal_links
    from accounting.receipts r
    join accounting.journal_receipts jr on jr.receipt_id = r.id
    join accounting.journals j on j.id = jr.journal_id
    join accounting.fiscal_years fy on fy.id = j.fiscal_year_id
    where r.company_id = ${companyId}::uuid
      and r.storage_bucket = ${bucket}
      and r.source_system = 'storage_migrated_from_google_drive'
      and r.storage_path is not null
      and r.storage_path !~ '^akmic/fy[0-9]{4}/'
    group by r.id
    order by r.id
    limit ${limit}
  `;
  console.log(`mode=${execute ? 'EXECUTE' : 'DRY RUN'} candidates=${rows.length}`);
  let completed = 0, failed = 0, skipped = 0;
  for (const r of rows) {
    try {
      if (r.fiscal_year_names?.length !== 1 ||
          !/^\d{4}年度$/.test(r.fiscal_year_names[0]) ||
          !r.supersedes_receipt_id ||
          !/^[a-f0-9]{64}$/i.test(r.sha256 || '') ||
          !r.storage_path.startsWith('akmic/') ||
          r.journal_links < 1) {
        throw new Error('Invalid fiscal-year/hash/source-path/links; refusing rehome');
      }
      const parts = r.storage_path.split('/');
      if (parts.length !== 4 || parts[2] !== r.supersedes_receipt_id) {
        throw new Error('Unexpected existing Storage path layout');
      }
      const fiscalYearPrefix = `fy${r.fiscal_year_names[0].slice(0, 4)}`;
      const target = `akmic/${fiscalYearPrefix}/${parts[2]}/${parts[3]}`;
      console.log(`${execute ? 'REHOME' : 'PLAN'} ${r.receipt_code}: ${r.storage_path} -> ${target}`);
      if (!execute) continue;

      const result = await copyAndVerify(r.storage_path, target, r.sha256, r.mime_type);
      const originalPath = r.storage_path;
      const replacementCode = `FY-${r.id}`;
      const replacement = await sql.begin(async (tx) => {
        // Preserve append-only receipts: create a new record, never UPDATE old.
        const original = await tx`
          select * from accounting.receipts
          where id = ${r.id}::uuid and company_id = ${companyId}::uuid
            and storage_bucket = ${bucket}
            and storage_path = ${originalPath} and sha256 = ${r.sha256}
          for share
        `;
        if (original.length !== 1) throw new Error('Original receipt changed');
        const prior = original[0];
        const oldLinks = await tx`
          select journal_id, relation_type from accounting.journal_receipts
          where receipt_id = ${r.id}::uuid
          for update
        `;
        if (!oldLinks.length || oldLinks.length !== r.journal_links) {
          throw new Error('Journal links changed before replacement');
        }
        const metadata = {
          ...(prior.source_metadata || {}),
          fiscal_year_rehome: {
            from_receipt_id: r.id,
            from_path: originalPath,
            to_path: target,
            sha256: r.sha256,
            verified_bytes: result.bytes,
            original_receipt_preserved: true,
            original_storage_object_retained: true,
          },
        };
        const newId = randomUUID();
        const created = await tx`
          insert into accounting.receipts (
            id, company_id, receipt_code, transaction_date, supplier_name,
            amount, currency, document_kind, storage_bucket, storage_path,
            original_filename, mime_type, sha256, captured_at,
            supersedes_receipt_id, source_metadata, created_by,
            source_system, source_record_id, external_url, import_file_id
          ) values (
            ${newId}::uuid, ${prior.company_id}::uuid, ${replacementCode},
            ${prior.transaction_date}, ${prior.supplier_name}, ${prior.amount},
            ${prior.currency}, ${prior.document_kind}, ${bucket}, ${target},
            ${prior.original_filename}, ${prior.mime_type}, ${r.sha256},
            ${prior.captured_at}, ${r.id}::uuid, ${tx.json(metadata)},
            ${prior.created_by}, 'storage_fiscal_year_rehome',
            ${prior.source_record_id}, ${prior.external_url},
            ${prior.import_file_id}
          ) returning id
        `;
        if (created.length !== 1) throw new Error('Replacement receipt insert failed');
        const inserted = await tx`
          insert into accounting.journal_receipts (journal_id, receipt_id, relation_type)
          select journal_id, ${newId}::uuid, relation_type
          from accounting.journal_receipts where receipt_id = ${r.id}::uuid
          on conflict (journal_id, receipt_id) do nothing
          returning journal_id
        `;
        if (inserted.length !== oldLinks.length) {
          throw new Error('New journal link count mismatch');
        }
        const deleted = await tx`
          delete from accounting.journal_receipts
          where receipt_id = ${r.id}::uuid
          returning journal_id
        `;
        if (deleted.length !== oldLinks.length) {
          throw new Error('Old journal link count mismatch');
        }
        await tx`
          insert into accounting.audit_logs
            (company_id, actor_kind, action, target_type, target_id, after_data)
          values (${companyId}::uuid, 'system',
            'storage_receipt_fiscal_year_rehome', 'receipt', ${newId}::uuid,
            ${tx.json({
              old_receipt_id: r.id,
              new_receipt_id: newId,
              from_path: originalPath,
              to_path: target,
              sha256: r.sha256,
              bytes: result.bytes,
              source_links_replaced: oldLinks.length,
              reused_target: result.reused,
              original_storage_object_retained: true,
            })})
        `;
        return newId;
      });
      const verified = await sql`
        select n.id, n.storage_path, n.sha256,
          (select count(*)::int from accounting.journal_receipts
           where receipt_id = n.id) as new_links,
          (select count(*)::int from accounting.journal_receipts
           where receipt_id = ${r.id}::uuid) as old_links
        from accounting.receipts n
        where n.id = ${replacement}::uuid and n.company_id = ${companyId}::uuid
          and n.supersedes_receipt_id = ${r.id}::uuid
      `;
      if (verified.length !== 1 || verified[0].storage_path !== target ||
          verified[0].sha256 !== r.sha256 ||
          verified[0].old_links !== 0 || verified[0].new_links !== r.journal_links) {
        throw new Error('Post-commit DB/link verification failed; stop and inspect');
      }
      console.log(`OK ${r.receipt_code}: ${target} bytes=${result.bytes} reused=${result.reused}`);
      completed++;
    } catch (err) {
      console.error(`ERROR ${r.receipt_code}: ${err.message}`);
      failed++;
    }
  }
  console.log(`RESULT completed=${completed} skipped=${skipped} failed=${failed} dry_run=${!execute}`);
  if (failed) process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
