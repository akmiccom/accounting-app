/**
 * One-time FY2025 migration of 20 posted-journal files from 23 reviewed Google Drive files.\n * The other 3 files are linked only to reversed journals and are excluded.
 * Run: node --env-file=.env.local scripts/migrate-fy2025-extra-24.mjs
 * Run with writes: ... --execute
 * Never changes existing journal entries or deletes Drive files.
 * Immutable new receipt records supersede source records.
 */
import postgres from 'postgres';
import { randomUUID, createHash } from 'node:crypto';
import { createDriveTokenProvider } from './lib/google-drive-oauth.mjs';

const IDS = new Set([
  "1Kc1z-cmlje2VwHXXJPTDf5HkyBMyyNOJ",
  "1yM0TDwjtfliy8ol3rYCA2O_MCv5GZZ00",
  "1vvEUnjyNIpiopBk-zxqPtaPAq3OV8JU-",
  "1F6yqZpScQyh_tZBYckK8dNOU05ciXKjd",
  "1XFJiqgdYp_2znP4ivk5pn4cXiMMlsOpC",
  "1Pyloa6Z_HRsSI86lUIBvskv-JQg3l4pw",
  "1VJuLIkx-1IA8xb4e6hcvVmrfj5DwrMTA",
  "1doA0e5Y5od7EfUlT_RPGRLPpH405TTaL",
  "1TeLUfqhWc3OMxhwDDbcRT3JayheyGoqP",
  "16qWOHgTB6w0tGAmR3Ai2puzx1MjtNp7c",
  "1Ffpl9N-XBl5rt3vZlnbh2Vi7fR5CDESr",
  "1SR-vtHpHbjrD7PDNNi1mj48p_1b5f393",
  "1QpTahF1c3vDm3U1VyvATSiTUqr6f1DOl",
  "1UGedw6yFS9RNW9aaM078aRn4LlnYPCIE",
  "165orlX8iiLV5JdHv3ro6_k5dWVYQEYnd",
  "1o-AZ9NWuaReULzAq24PCgxnJq9uH52nu",
  "1Oeq4dGaiDpkhJfRCQ7jgRT4P8f7G5CTz",
  "14xGJhrwmAMZOPFdmANanGKHPSja0f8f3",
  "1TJtH1glK_1g0f9xITuLWirjO45Bz9XOH",
  "1rj10sTdgIyrywTZ3MWdGfF3PHSSo5wCz",
  "1IWDt1nBKKCt6lc0i3z-CrocPxeFiSGDq",
  "14i-eVkTsfot6HQpVPsWrRMmuXdO5ycit",
  "1GXEgpyH23w6p3B_pyK6KirSA29H3m1Bh"
]);
if (IDS.size !== 23) throw new Error('Expected 23 reviewed Drive IDs (20 posted, 3 reversed)');
const execute = process.argv.includes('--execute');
const env = name => { const v=process.env[name]; if(!v) throw new Error('Missing '+name); return v; };
const sql = postgres(env('DATABASE_URL'), {max:2,connect_timeout:15,idle_timeout:10});
const provider = createDriveTokenProvider();
const companyId='3cb6f6ef-3c74-47d9-8266-2ceafcdb2b73';
const bucket='accounting-receipts';
const url=execute ? env('SUPABASE_URL').replace(/\/$/,'') : '';
const key=execute ? (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '') : '';
if(execute && !key) throw new Error('Missing SUPABASE_SECRET_KEY (or legacy SUPABASE_SERVICE_ROLE_KEY)');
const expectedProject='ammkeymttjfmtembpcnt';
if(execute) {
  let host;
  try {host=new URL(url).hostname;} catch {throw new Error('SUPABASE_URL is not a valid URL');}
  if(host!==expectedProject+'.supabase.co')
    throw new Error('SUPABASE_URL project mismatch; expected '+expectedProject+'.supabase.co, found '+host);
}
const keyKind=key.startsWith('sb_secret_')?'secret':key.startsWith('sb_publishable_')?'publishable':key.split('.').length===3?'jwt':'unknown';
if(execute && keyKind==='publishable')throw new Error('SUPABASE_SERVICE_ROLE_KEY contains a publishable key; use the project secret key or legacy service_role JWT');
if(execute && keyKind==='unknown')throw new Error('SUPABASE_SERVICE_ROLE_KEY is not a recognized secret key or service_role JWT');
if(execute && keyKind==='jwt') {
  let role;
  try {role=JSON.parse(Buffer.from(key.split('.')[1],'base64url').toString()).role;}catch{}
  if(role!=='service_role')throw new Error('SUPABASE_SERVICE_ROLE_KEY JWT role is not service_role');
}
const storageAuthHeaders=keyKind==='secret'?{apikey:key}:{apikey:key,Authorization:'Bearer '+key};
const mimeToExt={'image/jpeg':'jpg','application/pdf':'pdf'};
const fail = message => {throw new Error(message);};

async function driveRead(driveId) {
  const request = async force => fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(driveId)+'?alt=media',{
    headers:{Authorization:'Bearer '+await provider.getToken({force})},signal:AbortSignal.timeout(60000)});
  let r=await request(false);
  if(r.status===401 && provider.refreshEnabled) {await r.body?.cancel();r=await request(true);}
  if(!r.ok) fail('Google Drive HTTP '+r.status);
  const mime=r.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if(!mimeToExt[mime]) fail('Unsupported Drive MIME: '+mime);
  const bytes=new Uint8Array(await r.arrayBuffer());
  if(!bytes.length || bytes.length>25_000_000) fail('Invalid file length '+bytes.length);
  return {mime,bytes,sha:createHash('sha256').update(bytes).digest('hex')};
}
function storageEndpoint(path) {
  return url+'/storage/v1/object/'+bucket+'/'+path.split('/').map(encodeURIComponent).join('/');
}
async function storageRequest(method,path,body,mime) {
  const response=await fetch(storageEndpoint(path),{
    method,headers:{...storageAuthHeaders,...(mime?{'content-type':mime,'cache-control':'private, max-age=0','x-upsert':'false'}:{})},
    ...(body?{body}:{}),signal:AbortSignal.timeout(90000)});
  if(!response.ok) {
    const payload=await response.json().catch(()=>null);
    const code=payload?.error || payload?.code || payload?.statusCode;
    const safe=typeof code==='string' && /^[A-Za-z0-9_ -]{1,80}$/.test(code) ? code : '';
    fail('Storage '+method+' HTTP '+response.status+(safe?' ('+safe+')':''));
  }
  return response;
}
try {
  if(execute) {
    const test=await fetch(url+'/storage/v1/bucket/'+encodeURIComponent(bucket),{
      headers:storageAuthHeaders,signal:AbortSignal.timeout(15000)});
    if(!test.ok) {
      const data=await test.json().catch(()=>null);
      const rawCode=data?.error || data?.code || data?.statusCode;
      const safeCode=typeof rawCode==='string' && /^[A-Za-z0-9_ -]{1,80}$/.test(rawCode)?rawCode:'';
      throw new Error('Supabase Storage authorization preflight failed HTTP '+test.status+
        (safeCode?' ('+safeCode+')':'')+'; verify the key belongs to project '+expectedProject);
    }
    console.log('Storage authorization preflight OK; key type '+keyKind);
  }
  const sources=await sql`
    select distinct on (r.id) r.*, substring(r.external_url from '/d/([^/]+)') as drive_id
    from accounting.receipts r
    join accounting.journal_receipts jr on jr.receipt_id=r.id
    join accounting.journals j on j.id=jr.journal_id and j.status='posted'
    join accounting.fiscal_years fy on fy.id=j.fiscal_year_id and fy.name='2025年度'
    where r.company_id=${companyId}::uuid and r.storage_path is null
      and r.external_url like 'https://drive.google.com/%'
    order by r.id
  `;
  const candidates=sources.filter(r=>IDS.has(r.drive_id));
  const byId=new Map();
  for(const source of candidates){
    if(byId.has(source.drive_id)) fail('Duplicate source records for '+source.drive_id);
    byId.set(source.drive_id,source);
  }
  if(byId.size !== 20) fail('Expected 20 matching posted receipt records; found '+byId.size);
  console.log('MODE='+ (execute?'EXECUTE':'PREVIEW') +' TARGETS='+byId.size);
  let done=0,skipped=0,failed=0;
  for(const [driveId,source] of byId){
    try{
      const previous=await sql`
        select id from accounting.receipts where company_id=${companyId}::uuid
          and storage_bucket=${bucket} and storage_path is not null and (supersedes_receipt_id=${source.id}::uuid
          or source_record_id=${driveId}) limit 1`;
      if(previous.length){console.log('SKIP already stored '+driveId);skipped++;continue;}
      if(!execute){console.log('PLAN '+source.receipt_code+' '+source.original_filename);continue;}
      const {mime,bytes,sha}=await driveRead(driveId);
      const duplicates=await sql`select id,storage_path from accounting.receipts
        where company_id=${companyId}::uuid and storage_bucket=${bucket}
          and sha256=${sha} and storage_path is not null limit 1`;
      if(duplicates.length){
        console.log('SKIP same content already stored '+driveId);skipped++;continue;
      }
      const path='akmic/fy2025/'+source.id+'/'+sha+'.'+mimeToExt[mime];
      await storageRequest('POST',path,bytes,mime);
      const readBack=await storageRequest('GET',path);
      const readBytes=new Uint8Array(await readBack.arrayBuffer());
      if(readBytes.length!==bytes.length || createHash('sha256').update(readBytes).digest('hex')!==sha)
        fail('Storage readback SHA256 mismatch');
      await sql.begin(async tx=>{
        // Protect against races / accidental reruns.
        await tx`select pg_advisory_xact_lock(hashtext(${driveId}))`;
        const again=await tx`select id from accounting.receipts
          where company_id=${companyId}::uuid and storage_bucket=${bucket}
          and storage_path is not null
          and (supersedes_receipt_id=${source.id}::uuid or sha256=${sha}) limit 1`;
        if(again.length) fail('Receipt migrated concurrently: '+driveId);
        const metadata={...(source.source_metadata||{}),storage_migration:{
          from:'google_drive',drive_id:driveId,source_receipt_id:source.id,
          sha256:sha,verified_bytes:bytes.length,original_preserved:true}};
        const newId=randomUUID();
        await tx`insert into accounting.receipts
          (id,company_id,receipt_code,transaction_date,supplier_name,amount,currency,
           document_kind,storage_bucket,storage_path,original_filename,mime_type,sha256,
           supersedes_receipt_id,source_metadata,source_system,source_record_id,external_url)
          values (${newId}::uuid,${companyId}::uuid,${'STG-'+source.id},
           ${source.transaction_date},${source.supplier_name},${source.amount},
           ${source.currency},${source.document_kind},${bucket},${path},
           ${source.original_filename},${mime},${sha},${source.id}::uuid,
           ${tx.json(metadata)},'storage_migrated_from_google_drive',${driveId},${source.external_url})`;
        // Move links instead of copying them: duplicating links double-counts
        // receipts in journal_book_v. Keep source receipt as immutable history.
        const oldLinks=await tx`
          select journal_id,relation_type from accounting.journal_receipts
          where receipt_id=${source.id}::uuid for update`;
        if(oldLinks.length===0) fail('Source receipt has no journal links');
        await tx`
          insert into accounting.journal_receipts(journal_id,receipt_id,relation_type)
          select jr.journal_id,${newId}::uuid,jr.relation_type
          from accounting.journal_receipts jr where jr.receipt_id=${source.id}::uuid
          on conflict(journal_id,receipt_id) do nothing`;
        const deleted=await tx`
          delete from accounting.journal_receipts where receipt_id=${source.id}::uuid
          returning journal_id`;
        if(deleted.length!==oldLinks.length) fail('Journal link move count mismatch');
        await tx`insert into accounting.audit_logs
          (company_id,actor_kind,action,target_type,target_id,after_data)
          values(${companyId}::uuid,'system','drive_to_supabase_storage_migration',
          'receipt',${newId}::uuid,${tx.json({drive_id:driveId,storage_bucket:bucket,
            storage_path:path,sha256:sha,verified_file_size:bytes.length,source_links_replaced:oldLinks.length})})`;
      });
      console.log('OK '+driveId+' '+path);done++;
    }catch(error){failed++;console.error('ERROR '+driveId+' '+error.message);}
  }
  console.log('RESULT completed='+done+' skipped='+skipped+' failed='+failed+' preview='+!execute);
  if(failed)process.exitCode=1;
}finally{await sql.end({timeout:5});}
