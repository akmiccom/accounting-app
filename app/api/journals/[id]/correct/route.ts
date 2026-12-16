import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad=(error:string,status:number)=>NextResponse.json({error},{status});
type Line={id:string;account_id:string;sub_account_id:string|null;tax_name:string|null;memo:string|null};
type Input={updated_at:string;reason:string;description:string;lines:Line[]};
// Audit-safe correction: original posted + reversal posted + replacement posted.
// Do not change original status to reversed: general_ledger_v excludes it,
// which would cause double reversal of the financial totals.
export async function POST(request:NextRequest,context:{params:Promise<{id:string}>}) {
  if(process.env.NODE_ENV!=="development"||process.env.JOURNAL_WRITE_ENABLED!=="true")
    return bad("訂正機能はローカル開発環境のみ利用できます",403);
  const host=request.headers.get("host")||"";
  const origin=request.headers.get("origin")||"";
  if(!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ||
      origin!==new URL(request.url).origin) return bad("アクセス元を確認できません",403);
  if(!request.headers.get("content-type")?.startsWith("application/json"))return bad("JSONが必要です",415);
  const {id}=await context.params;
  if(!UUID.test(id))return bad("仕訳IDが不正です",400);
  let body:Input;
  try{body=await request.json() as Input;}catch{return bad("JSONが不正です",400);}
  if(!body||typeof body.reason!=="string"||body.reason.trim().length<4||body.reason.length>500||
     typeof body.description!=="string"||body.description.length>500||
     typeof body.updated_at!=="string"||!Number.isFinite(Date.parse(body.updated_at))||
     !Array.isArray(body.lines)||body.lines.length<2||body.lines.length>100||
     body.lines.some(l=>!l||!UUID.test(l.id)||!UUID.test(l.account_id)||
        (l.sub_account_id!==null&&!UUID.test(l.sub_account_id))||
        (l.tax_name!==null&&(typeof l.tax_name!=="string"||l.tax_name.length>100))||
        (l.memo!==null&&(typeof l.memo!=="string"||l.memo.length>1000)))||
     new Set(body.lines.map(l=>l.id)).size!==body.lines.length)
    return bad("訂正理由・明細を確認してください",400);

  try{
    const result=await sql.begin(async tx=>{
      const original=await tx`
        select j.*,fy.is_closed,fy.start_date,fy.end_date
        from accounting.journals j
        join accounting.fiscal_years fy on fy.id=j.fiscal_year_id
        join accounting.companies c on c.id=j.company_id
        where j.id=${id}::uuid and c.name=${process.env.ACCOUNTING_COMPANY_NAME||"akmic合同会社"}
        for update of j
      `;
      if(original.length!==1)throw Error("NOT_FOUND");
      const j=original[0];
      if(j.status!=="posted"||j.is_closed)throw Error("LOCKED");
      if(new Date(String(j.updated_at)).getTime()!==new Date(body.updated_at).getTime())throw Error("STALE");
      if(await tx`select id from accounting.journals where reversal_of_journal_id=${id}::uuid limit 1`.then(r=>r.length))
        throw Error("CORRECTED");

      const old=await tx`
        select id,line_no,side,amount,account_id,sub_account_id,department,tax_name,memo,partner_name
        from accounting.journal_lines where journal_id=${id}::uuid
        order by line_no,side
      `;
      const oldIds=new Set(old.map(l=>String(l.id)));
      if(old.length!==body.lines.length||body.lines.some(l=>!oldIds.has(l.id)))throw Error("STALE");
      const deb=old.filter(l=>l.side==="debit").reduce((v,l)=>v+Number(l.amount),0);
      const cred=old.filter(l=>l.side==="credit").reduce((v,l)=>v+Number(l.amount),0);
      if(deb<=0||Math.abs(deb-cred)>0.001)throw Error("UNBALANCED");
      for(const l of body.lines){
        const valid=await tx`
          select 1 from accounting.accounts a where a.id=${l.account_id}::uuid
            and a.company_id=${j.company_id}::uuid and a.is_active
            and (${l.sub_account_id}::uuid is null or exists (
              select 1 from accounting.sub_accounts s
              where s.id=${l.sub_account_id}::uuid and s.account_id=a.id
                and s.company_id=a.company_id and s.is_active))
        `;
        if(valid.length!==1)throw Error("INVALID_ACCOUNT");
      }

      const stamp=crypto.randomUUID();
      const reason=body.reason.trim();
      const reverseNo="CORR-REV-"+stamp;
      const correctedNo="CORR-NEW-"+stamp;
      const reverse=await tx`
        insert into accounting.journals
          (company_id,fiscal_year_id,entry_date,voucher_no,description,memo,entry_kind,
           status,source_system,source_record_id,reversal_of_journal_id,source_data)
        values(${j.company_id},${j.fiscal_year_id},${j.entry_date},${reverseNo},
          ${"訂正取消: "+String(j.description||"")},${reason},${j.entry_kind},
          'draft','journal_correction',${"reverse:"+id},${id}::uuid,
          ${tx.json({correction_kind:"reversal",original_journal_id:id,reason})})
        returning id
      `;
      const replacement=await tx`
        insert into accounting.journals
          (company_id,fiscal_year_id,entry_date,voucher_no,description,memo,entry_kind,
           status,source_system,source_record_id,source_data)
        values(${j.company_id},${j.fiscal_year_id},${j.entry_date},${correctedNo},
          ${body.description},${reason},${j.entry_kind},
          'draft','journal_correction',${"replacement:"+id},
          ${tx.json({correction_kind:"replacement",original_journal_id:id,
            reversal_journal_id:String(reverse[0].id),reason})})
        returning id
      `;
      const reverseRows=old.map(l=>({
        line_no:Number(l.line_no),side:l.side==="debit"?"credit":"debit",
        amount:String(l.amount),account_id:String(l.account_id),
        sub_account_id:l.sub_account_id?String(l.sub_account_id):null,
        department:l.department,tax_name:l.tax_name,memo:l.memo,partner_name:l.partner_name
      }));
      const changed=new Map(body.lines.map(l=>[l.id,l]));
      const replacementRows=old.map(l=>{
        const v=changed.get(String(l.id))!;
        return {line_no:Number(l.line_no),side:String(l.side),amount:String(l.amount),
          account_id:v.account_id,sub_account_id:v.sub_account_id,department:l.department,
          tax_name:v.tax_name,memo:v.memo,partner_name:l.partner_name};
      });
      // Inserting ALL lines in one SQL statement is required: per-row
      // journal-total triggers observe the complete balanced set.
      for(const [jid,rows] of [[String(reverse[0].id),reverseRows],[String(replacement[0].id),replacementRows]] as const){
        await tx`
          insert into accounting.journal_lines
            (journal_id,line_no,side,amount,account_id,sub_account_id,
             department,tax_name,memo,partner_name)
          select ${jid}::uuid,x.line_no,x.side,x.amount::numeric,x.account_id::uuid,
                 x.sub_account_id::uuid,x.department,x.tax_name,x.memo,x.partner_name
          from jsonb_to_recordset(${tx.json(rows)}::jsonb)
          as x(line_no integer,side text,amount text,account_id text,
               sub_account_id text,department text,tax_name text,memo text,partner_name text)
        `;
      }
      const posted=await tx`
        update accounting.journals set status='posted',updated_at=now()
        where id in (${reverse[0].id}::uuid,${replacement[0].id}::uuid)
        returning id,status
      `;
      if(posted.length!==2)throw Error("POST_FAILED");
      // Original receipt is relevant to both the refund/rebooking audit trail.
      await tx`
        insert into accounting.journal_receipts(journal_id,receipt_id,relation_type)
        select ids.id,jr.receipt_id,'evidence'
        from accounting.journal_receipts jr
        cross join (values(${reverse[0].id}::uuid),(${replacement[0].id}::uuid)) as ids(id)
        where jr.journal_id=${id}::uuid
        on conflict do nothing
      `;
      await tx`
        insert into accounting.audit_logs
          (company_id,actor_kind,action,target_type,target_id,before_data,after_data)
        values(${j.company_id},'local_operator','journal_correct','journal',${id}::uuid,
          ${tx.json({status:j.status,description:j.description,lines:old})},
          ${tx.json({reason,reverse_id:String(reverse[0].id),
            replacement_id:String(replacement[0].id),description:body.description,lines:replacementRows})})
      `;
      return {original_id:id,reverse_id:String(reverse[0].id),replacement_id:String(replacement[0].id)};
    });
    return NextResponse.json({ok:true,...result});
  }catch(e){
    const reason=e instanceof Error?e.message:"unknown";
    const known:Record<string,[string,number]>={
      NOT_FOUND:["元の仕訳が見つかりません",404],
      LOCKED:["確定済み・年度未締めの仕訳のみ訂正可能です",409],
      STALE:["仕訳が更新されています。再読み込みしてください",409],
      CORRECTED:["この仕訳には既に取消仕訳があります",409],
      UNBALANCED:["借貸が一致しません",422],
      INVALID_ACCOUNT:["勘定科目・補助科目が不正です",422]
    };
    if(known[reason])return bad(...known[reason]);
    console.error("Journal correction failed",{journalId:id,reason});
    return bad("訂正に失敗しました。サーバーログを確認してください",500);
  }
}
