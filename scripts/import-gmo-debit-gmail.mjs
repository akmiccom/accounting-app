/**
 * GMO corporate Visa debit email -> PDF in private Supabase Storage -> DB links.
 * Run with: node --env-file=.env.local scripts/import-gmo-debit-gmail.mjs --preview
 *            node --env-file=.env.local scripts/import-gmo-debit-gmail.mjs --execute
 * Supports --from=2026-11-01 --to=2026-11-30 --limit=200.
 * Requires DATABASE_URL, GOOGLE_OAUTH_CLIENT_ID/SECRET/REFRESH_TOKEN with gmail.readonly scope.
 * For execute also SUPABASE_URL, SUPABASE_SECRET_KEY and a Japanese font (GMO_PDF_FONT_PATH).
 * PDF is a copy of a notification, not a merchant invoice.
 */
import postgres from "postgres";
import PDFDocument from "pdfkit";
import { access } from "node:fs/promises";
import { createHash } from "node:crypto";
const opt=(key,def)=>process.argv.find(x=>x.startsWith("--"+key+"="))?.slice(key.length+3)||def;
const execute=process.argv.includes("--execute");
const from=opt("from","2026-11-01"),to=opt("to",new Date().toISOString().slice(0,10));
const limit=Number(opt("limit","200"));
if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from>to||!Number.isInteger(limit)||limit<1||limit>1000)throw Error("Invalid --from/--to/--limit");
const need=k=>{if(!process.env[k])throw Error("Missing "+k);return process.env[k];};
const sql=postgres(need("DATABASE_URL"),{ssl:"require",max:2,prepare:false});
const companyName=process.env.ACCOUNTING_COMPANY_NAME||"akmic合同会社";
const gmailAccount="akmiccom@gmail.com",bucket="accounting-receipts";
const supabaseUrl=execute?need("SUPABASE_URL").replace(/\/$/,""):"";
const expectedSupabaseUrl="https://ammkeymttjfmtembpcnt.supabase.co";
if(execute&&supabaseUrl!==expectedSupabaseUrl)throw Error("SUPABASE_URL points to the wrong project. Expected "+expectedSupabaseUrl+"; check .env.local");
// Storage in this project requires Authorization. Use a legacy service_role JWT
// instead of an opaque sb_secret_ API key (which cannot be used as a Bearer JWT).
const storageKey=execute?(process.env.SUPABASE_SERVICE_ROLE_KEY||"").trim():"";
if(execute&&(!storageKey||storageKey.startsWith("sb_secret_"))){
 throw Error("Supabase Storage requires a legacy service_role JWT in SUPABASE_SERVICE_ROLE_KEY. An sb_secret_ key cannot be used as Bearer JWT. Keep the key in .env.local only.");
}
const headers=execute?{apikey:storageKey,Authorization:"Bearer "+storageKey}:{};
const sha=x=>createHash("sha256").update(x).digest("hex");
const normalize=s=>String(s||"").normalize("NFKC").toLowerCase().replace(/[\s　\-―ー－・＊*／/()（）]/g,"");
const aliases=[
  ["seveneleven","セブンイレブン"],
  ["mybasket","まいばすけっと"],
  ["yaoko","ヤオコー"],
  ["familymart","ファミリーマート"],
  ["フアミリマト","ファミリーマート"],
  ["ministop","ミニストップ"],
  ["lawson","ローソン"],
  ["starbucks","スターバックス"],
  ["mcdonald","マクドナルド"],
  ["kawachiyakuhin","カワチ薬品"],
  ["yoshiya","よしや"],
  ["oshiyokujidokorokameya","御食事処かめや"],
  ["doutor","ドトール"],
  ["hanamaruudon","はなまる"],
  ["yamashitahonki","山下本気うどん"],
  ["tsuruha","ツルハドラッグ"],
  ["belc","ベルク"],
  ["marugameseimen","丸亀製麺"],
  ["aomicoffee","青海珈琲"],
  ["moukotanmen","蒙古タンメン中本"]
];
function merchantKey(s){let x=normalize(s);for(const [a,b] of aliases)if(x.includes(a))return normalize(b);return x;}
function merchantEquals(a,b){const x=merchantKey(a),y=merchantKey(b);return x.length>=3&&y.length>=3&&(x.includes(y)||y.includes(x));}
let token="",expires=0;
async function getToken(){
 if(process.env.GOOGLE_GMAIL_ACCESS_TOKEN)return process.env.GOOGLE_GMAIL_ACCESS_TOKEN;
 if(token&&Date.now()<expires-60000)return token;
 const body=new URLSearchParams({client_id:process.env.GMAIL_OAUTH_CLIENT_ID||need("GOOGLE_OAUTH_CLIENT_ID"),client_secret:process.env.GMAIL_OAUTH_CLIENT_SECRET||need("GOOGLE_OAUTH_CLIENT_SECRET"),refresh_token:process.env.GMAIL_OAUTH_REFRESH_TOKEN||need("GOOGLE_OAUTH_REFRESH_TOKEN"),grant_type:"refresh_token"});
 const r=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body,signal:AbortSignal.timeout(20000)});
 if(!r.ok)throw Error("Google token refresh HTTP "+r.status);
 const d=await r.json();token=d.access_token;expires=Date.now()+Number(d.expires_in||3600)*1000;return token;
}
async function gmailGet(path){
 const r=await fetch("https://gmail.googleapis.com/gmail/v1/users/me/"+path,{headers:{Authorization:"Bearer "+await getToken()},signal:AbortSignal.timeout(60000)});
 if(!r.ok){
  const error=await r.json().catch(()=>({}));
  const reason=error?.error?.errors?.[0]?.reason||error?.error?.status||"unknown";
  const message=String(error?.error?.message||"").slice(0,200);
  throw Error("Gmail HTTP "+r.status+" reason="+reason+" detail="+message+" (check gmail.readonly consent and Gmail API enablement)");
 }
 return r.json();
}
function decode(s){return Buffer.from(s.replace(/-/g,"+").replace(/_/g,"/"),"base64").toString("utf8");}
function bodyText(p){
 if(p.mimeType==="text/plain"&&p.body?.data)return decode(p.body.data);
 for(const c of p.parts||[]){const x=bodyText(c);if(x)return x;}
 if(p.body?.data)return decode(p.body.data).replace(/<br\s*\/?>/gi,"\n").replace(/<\/(div|p)>/gi,"\n").replace(/<[^>]+>/g," ");
 return "";
}
function parse(text){
 const get=(label,pattern)=>{const m=text.match(new RegExp("【"+label+"】\\s*"+pattern));if(!m)throw Error("Missing email field: "+label);return m[1].trim();};
 const stamp=get("ご利用日時","(\\d{4}/\\d{2}/\\d{2}\\s+\\d{2}:\\d{2}:\\d{2})");
 const amount=Number(get("ご利用金額合計","([\\d,]+)\\s*円").replace(/,/g,""));
 const merchant=get("ご利用店名","([^\\r\\n]+)"),ending=get("ご利用口座","([^\\r\\n]+)");
 const date=stamp.slice(0,10).replaceAll("/","-");
 const utc=new Date(stamp.replaceAll("/","-").replace(" ","T")+"+09:00");
 if(!Number.isSafeInteger(amount)||amount<=0||Number.isNaN(utc.valueOf()))throw Error("Invalid amount/date");
 return {date,datetime:utc.toISOString(),localtime:stamp.slice(-8),amount,merchant,ending};
}
async function pdfFont(){
 // TTC files contain multiple font faces; PDFKit requires a PostScript face name.
 // Passing a TTC path alone returns a collection, causing createSubset is not a function.
 const candidates=[
  [process.env.GMO_PDF_FONT_PATH,process.env.GMO_PDF_FONT_FACE||null],
  ["C:/Windows/Fonts/meiryo.ttc","Meiryo"],
  ["C:/Windows/Fonts/YuGothR.ttc","YuGothic-Regular"],
  ["/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc","NotoSansCJKjp-Regular"],
 ];
 for(const [path,face] of candidates){
  if(!path)continue;
  try{
   await access(path);
   if(/\.ttc$/i.test(path)&&!face)throw Error("Set GMO_PDF_FONT_FACE for TTC fonts");
   return {path,face};
  }catch(e){
   if(e.message?.includes("GMO_PDF_FONT_FACE"))throw e;
  }
 }
 throw Error("Japanese font not found: set GMO_PDF_FONT_PATH (and GMO_PDF_FONT_FACE for TTC)");
}
function makePdf(m,info,font,url,rawBody){
 const pdf=new PDFDocument({size:"A4",margin:46,info:{Title:"GMO Visa Debit Email Notification",Author:"akmic accounting"}});
 const chunks=[];pdf.on("data",x=>chunks.push(x));
 const done=new Promise((resolve,reject)=>{pdf.on("end",()=>resolve(Buffer.concat(chunks)));pdf.on("error",reject);});
 pdf.font(font.path,font.face||undefined).fontSize(16).text("GMOあおぞらネット銀行 Visaデビット通知");
 pdf.moveDown().fontSize(10).text("Gmailの通知メールをPDF化した控えです。適格請求書・領収書ではありません。");
 pdf.moveDown().fontSize(12).text("利用日時: "+info.date+" "+info.localtime+" (JST)");
 pdf.text("利用金額: "+info.amount.toLocaleString("ja-JP")+" 円");
 pdf.text("利用店名: "+info.merchant);pdf.text("利用口座: "+info.ending);
 pdf.moveDown().fontSize(10).text("メール件名: "+m.subject);pdf.text("送信元: "+m.from);
 pdf.text("GmailメッセージID: "+m.id);
 pdf.text("原本メール: "+url,{link:url,underline:true});
 pdf.moveDown().text("注文品目や税率はこの通知には記載されていません。");
 pdf.moveDown().fontSize(8).text("メール本文（保存用転記）");
 pdf.moveDown(0.2).text(rawBody,{width:500});
 pdf.end();return done;
}
async function storagePut(path,pdf){
 const key=bucket+"/"+path.split("/").map(encodeURIComponent).join("/");
 const uploadUrl=supabaseUrl+"/storage/v1/object/"+key;
 const readUrl=supabaseUrl+"/storage/v1/object/authenticated/"+key;
 const r=await fetch(uploadUrl,{
  method:"POST",
  headers:{...headers,"content-type":"application/pdf","x-upsert":"false"},
  body:pdf,signal:AbortSignal.timeout(60000)
 });
 if(!r.ok){
  const error=await r.json().catch(()=>({}));
  const code=String(error?.code||error?.error||"unknown").slice(0,100);
  const detail=String(error?.message||"").slice(0,180);
  // A duplicate object is safe only after the stored bytes are verified below.
  if(!(r.status===409 || (r.status===400 && ["keyalreadyexists","resourcealreadyexists","duplicate","already_exists"].includes(code.toLowerCase())))){
   throw Error("Storage upload HTTP "+r.status+" code="+code+" detail="+detail);
  }
 }
 const check=await fetch(readUrl,{headers,signal:AbortSignal.timeout(60000)});
 if(!check.ok){
  const error=await check.json().catch(()=>({}));
  throw Error("Storage readback HTTP "+check.status+" code="+String(error?.code||error?.error||"unknown").slice(0,100));
 }
 if(sha(Buffer.from(await check.arrayBuffer()))!==sha(pdf))throw Error("Storage digest mismatch");
}
function dateOffset(s,days){const d=new Date(s+"T00:00:00Z");d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);}
const gmailUrl=id=>"https://mail.google.com/mail/u/?authuser="+encodeURIComponent(gmailAccount)+"#all/"+id;
const counters={read:0,parsed:0,imported:0,duplicates:0,matched:0,unmatched:0,ambiguous:0,errors:0};
try{
 const profile=await gmailGet("profile");
 if(String(profile.emailAddress||"").toLowerCase()!==gmailAccount)throw Error("Gmail OAuth points to a different mailbox: expected "+gmailAccount);
 const companies=await sql.unsafe("select id from accounting.companies where name=$1",[companyName]);
 if(companies.length!==1)throw Error("Company not found");
 const companyId=companies[0].id;
 const query="from:debit@bank.gmo-aozora.com subject:\"Visaデビットご利用のお知らせ\" after:"+dateOffset(from,-1).replaceAll("-","/")+" before:"+dateOffset(to,2).replaceAll("-","/");
 let cursor="",ids=[];
 do{
  const params=new URLSearchParams({q:query,maxResults:"100"});if(cursor)params.set("pageToken",cursor);
  const x=await gmailGet("messages?"+params.toString());
  ids.push(...(x.messages||[]).map(v=>v.id));cursor=x.nextPageToken||"";
 }while(cursor&&ids.length<limit);
 ids=ids.slice(0,limit);
 const font=(execute||process.argv.includes("--pdf-test"))?await pdfFont():null;
 if(process.argv.includes("--pdf-test")){
   const smoke=await makePdf({id:"font-check",subject:"フォント表示テスト",from:"debit@bank.gmo-aozora.com"},
     {date:"2026-11-01",localtime:"12:30:00",amount:123,merchant:"日本語の表示確認",ending:"****135"},
     font,"https://mail.google.com/","日本語フォントを使用したPDF生成テスト");
   if(smoke.subarray(0,5).toString()!=="%PDF-"||smoke.length<1000)throw Error("PDF test generated invalid output");
   console.log("PDF FONT TEST OK ("+smoke.length+" bytes). No Storage or DB changes.");
   process.exit(0);
 }
 for(const id of ids){
  counters.read++;
  try{
   const m=await gmailGet("messages/"+encodeURIComponent(id)+"?format=full");
   const h=Object.fromEntries((m.payload?.headers||[]).map(x=>[x.name.toLowerCase(),x.value]));
   if(!/debit@bank\.gmo-aozora\.com/i.test(h.from||"")||!/Visaデビットご利用のお知らせ/.test(h.subject||""))continue;
   const rawBody=bodyText(m.payload||{});
   const info=parse(rawBody);
   if(info.date<from||info.date>to)continue;
   counters.parsed++;
   const exists=await sql.unsafe("select id from accounting.gmo_debit_notifications where company_id=$1 and gmail_account=$2 and gmail_message_id=$3",[companyId,gmailAccount,id]);
   if(exists.length){counters.duplicates++;continue;}
   const possible=await sql.unsafe("select id,description from accounting.bank_transactions where company_id=$1 and transaction_date between ($2::date-interval '1 day') and ($2::date+interval '2 days') and amount=$3 and description like 'Visaデビット利用%' and id not in (select bank_transaction_id from accounting.gmo_debit_notifications where bank_transaction_id is not null)",[companyId,info.date,-info.amount]);
   const matched=possible.filter(b=>merchantEquals(info.merchant,String(b.description).normalize("NFKC").replace(/^Visaデビット利用\s*/,"").replace(/\s+承認番号[:：].*$/,"")));
   const bankId=matched.length===1?matched[0].id:null;
   const status=matched.length>1?"ambiguous":bankId?"matched":"unmatched";
   console.log((execute?"IMPORT ":"PREVIEW ")+info.date+" "+info.localtime+" "+info.amount+"円 "+info.merchant+" "+status+" ["+id+"]");
   if(!execute){counters[status]++;continue;}
   const gmailLink=gmailUrl(id);
   const pdf=await makePdf({id,subject:h.subject,from:h.from},info,font,gmailLink,rawBody);
   const pdfPath="akmic/fy2026/gmo-debit-email/"+info.date.slice(0,7)+"/"+id+".pdf";
   await storagePut(pdfPath,pdf);
   await sql.begin(async tx=>{
    const old=await tx.unsafe("select id from accounting.gmo_debit_notifications where company_id=$1 and gmail_account=$2 and gmail_message_id=$3",[companyId,gmailAccount,id]);
    if(old.length)throw Error("Duplicate after preview");
    const receipt=await tx.unsafe("insert into accounting.receipts(company_id,receipt_code,transaction_date,supplier_name,amount,currency,document_kind,storage_bucket,storage_path,original_filename,mime_type,sha256,captured_at,source_system,source_record_id,external_url,source_metadata) values($1,$2,$3,$4,$5,'JPY','other',$6,$7,$8,'application/pdf',$9,$10,$11,$12,$13,$14::jsonb) returning id",[companyId,"GMODEBIT-"+id,info.date,info.merchant,info.amount,bucket,pdfPath,id+".pdf",sha(pdf),info.datetime,"gmo_debit_email",id,gmailLink,JSON.stringify({document_type:"debit_payment_notification_not_invoice",usage_at:info.datetime,account_ending:info.ending,gmail_account:gmailAccount})]);
    await tx.unsafe("insert into accounting.gmo_debit_notifications(company_id,gmail_message_id,gmail_account,email_subject,usage_at,usage_date,amount,merchant_name,account_ending,gmail_url,receipt_id,bank_transaction_id,match_status) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",[companyId,id,gmailAccount,h.subject,info.datetime,info.date,info.amount,info.merchant,info.ending,gmailLink,receipt[0].id,bankId,status]);
    if(bankId){
     const journals=await tx.unsafe("select id from accounting.journals where company_id=$1 and source_system='auto_candidate' and source_record_id=$2 and status in ('draft','posted')",[companyId,"bank:"+bankId]);
     if(journals.length===1)await tx.unsafe("insert into accounting.journal_receipts(journal_id,receipt_id,relation_type) values($1,$2,'evidence') on conflict do nothing",[journals[0].id,receipt[0].id]);
    }
   });
   counters.imported++;counters[status]++;
  }catch(e){counters.errors++;console.error("ERROR "+id+": "+e.message);}
 }
 console.log("GMO EMAIL RESULT "+JSON.stringify({mode:execute?"execute":"preview",...counters}));
 if(counters.errors)process.exitCode=1;
}finally{await sql.end({timeout:5});}
