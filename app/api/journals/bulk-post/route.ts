import { createHash, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { isLocalAccountingWriteOrigin } from "@/lib/local-write-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BATCH = 50;
type Selected = { id: string; fingerprint?: string };
type Payload = { action: "preview" | "post"; ids: string[]; snapshots?: Selected[]; acknowledged?: boolean };
type Entry = {
  id:string; voucher_no:string; entry_date:string; description:string;
  company_id:string; fiscal_year_id:string; updated_at:string; status:string;
  is_closed:boolean; fiscal_start:string; fiscal_end:string; fiscal_company_id:string;
  total_debit:string; total_credit:string; receipt_count:number;
};
type Detail = {
  journal_id:string; id:string; line_no:number; side:string; amount:string;
  account_id:string; sub_account_id:string|null; tax_name:string|null; memo:string|null;
  account_company_id:string|null; account_active:boolean|null;
  sub_company_id:string|null; sub_parent_id:string|null; sub_active:boolean|null;
};
type Check = { id:string; voucher_no:string; entry_date:string; description:string; amount:string;
  receipt_count:number; fingerprint:string; errors:string[]; warnings:string[] };
const jsonError=(error:string,status:number,details?:Check[]) =>
  NextResponse.json({error,details},{status});

function digest(j:Entry,lines:Detail[]) {
  return createHash("sha256").update(JSON.stringify({
    id:j.id, updated_at:j.updated_at, status:j.status, fiscal_year_id:j.fiscal_year_id,
    entry_date:j.entry_date, description:j.description,
    total_debit:j.total_debit, total_credit:j.total_credit,
    lines:lines.map(l=>({
      id:l.id,line_no:l.line_no,side:l.side,amount:l.amount,
      account_id:l.account_id,sub_account_id:l.sub_account_id,
      memo:l.memo,tax_name:l.tax_name
    }))
  })).digest("hex");
}

function evaluate(j:Entry,lines:Detail[]):Check {
  const errors:string[]=[];
  const warnings:string[]=[];
  if(j.status!=="draft")errors.push("下書きではありません");
  if(j.is_closed)errors.push("会計年度が締め済みです");
  if(j.entry_date<j.fiscal_start||j.entry_date>j.fiscal_end||j.company_id!==j.fiscal_company_id)
    errors.push("仕訳の日付または法人が会計年度と一致しません");
  if(!lines.length||lines.length<2)errors.push("借方・貸方の明細が不足しています");
  const sum=(side:string)=>lines.filter(l=>l.side===side).reduce((a,l)=>a+Math.round(Number(l.amount)*100),0);
  const debit=sum("debit"),credit=sum("credit");
  if(debit<=0||credit<=0||debit!==credit)errors.push("借方・貸方が一致しません");
  if(Math.round(Number(j.total_debit)*100)!==debit||
     Math.round(Number(j.total_credit)*100)!==credit)errors.push("仕訳合計と明細金額が一致しません");
  if(lines.some(l=>!["debit","credit"].includes(l.side)||Number(l.amount)<=0))
    errors.push("明細に不正な金額・貸借区分があります");
  if(lines.some(l=>!l.account_company_id||l.account_company_id!==j.company_id||l.account_active!==true))
    errors.push("無効または別法人の勘定科目があります");
  if(lines.some(l=>l.sub_account_id&&(
    l.sub_company_id!==j.company_id||l.sub_parent_id!==l.account_id||l.sub_active!==true)))
    errors.push("補助科目と勘定科目の組合せが不正です");
  if(Number(j.receipt_count)===0)warnings.push("関連証憑なし：必要な証憑を個別に確認してください");
  if(lines.some(l=>l.tax_name===null||l.tax_name===""))
    warnings.push("税区分に空欄があります：該当する取引か確認してください");
  return {
    id:j.id,voucher_no:j.voucher_no,entry_date:j.entry_date,description:j.description,
    amount:j.total_debit,receipt_count:Number(j.receipt_count),
    fingerprint:digest(j,lines),errors,warnings
  };
}

export async function POST(request:NextRequest){
  // Read-only preview and writes are intentionally unavailable in deployed instances.
  if(process.env.NODE_ENV!=="development"||process.env.JOURNAL_WRITE_ENABLED!=="true")
    return jsonError("一括確定はローカル開発環境のみ利用できます",403);
  if(!isLocalAccountingWriteOrigin(request.headers.get("host"),request.headers.get("origin")))
    return jsonError("アクセス元を確認できません",403);
  if(!request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
    return jsonError("JSONで送信してください",415);
  let input:Payload;
  try {input=await request.json() as Payload;}
  catch {return jsonError("JSONが不正です",400);}
  if(!input||!["preview","post"].includes(input.action)||!Array.isArray(input.ids)||
    input.ids.length<1||input.ids.length>MAX_BATCH||
    input.ids.some(id=>typeof id!=="string"||!UUID.test(id))||
    new Set(input.ids).size!==input.ids.length)
    return jsonError("1～50件の異なる仕訳IDを選択してください",400);
  if(input.action==="post"&&(
    input.acknowledged!==true||!Array.isArray(input.snapshots)||
    input.snapshots.length!==input.ids.length||
    input.snapshots.some(x=>!x||!input.ids.includes(x.id)||!/^\w{64}$/.test(x.fingerprint||""))||
    new Set(input.snapshots.map(x=>x.id)).size!==input.ids.length
  ))return jsonError("事前検証と内容確認をもう一度実施してください",400);

  const ids=[...input.ids].sort();
  const company=process.env.ACCOUNTING_COMPANY_NAME||"akmic合同会社";
  try {
    return await sql.begin(async tx=>{
      // All documents are locked in stable ID order. Edit and finalize paths
      // also acquire a journal row lock before changing it.
      const journals=await tx`
        select j.id::text as id,j.voucher_no,j.entry_date::text as entry_date,
          coalesce(j.description,'') as description,j.company_id::text as company_id,
          j.fiscal_year_id::text as fiscal_year_id,
          j.updated_at::text as updated_at,j.status,fy.is_closed,
          fy.start_date::text as fiscal_start,fy.end_date::text as fiscal_end,
          fy.company_id::text as fiscal_company_id,
          j.total_debit::text as total_debit,j.total_credit::text as total_credit,
          (select count(*)::int from accounting.journal_receipts r where r.journal_id=j.id) as receipt_count
        from accounting.journals j
        join accounting.fiscal_years fy on fy.id=j.fiscal_year_id
        join accounting.companies c on c.id=j.company_id
        where j.id=any(${tx.array(ids)}::uuid[]) and c.name=${company}
        order by j.id for update of j
      ` as Entry[];
      if(journals.length!==ids.length)
        return jsonError("対象の仕訳が見つからないか、別法人の仕訳が含まれています",409);
      if(new Set(journals.map(j=>j.fiscal_year_id)).size!==1)
        return jsonError("異なる会計年度の仕訳は同時に確定できません",409);
      const details=await tx`
        select l.journal_id::text as journal_id,l.id::text as id,
          l.line_no,l.side,l.amount::text as amount,l.account_id::text as account_id,
          l.sub_account_id::text as sub_account_id,l.tax_name,l.memo,
          a.company_id::text as account_company_id,a.is_active as account_active,
          s.company_id::text as sub_company_id,s.account_id::text as sub_parent_id,
          s.is_active as sub_active
        from accounting.journal_lines l
        left join accounting.accounts a on a.id=l.account_id
        left join accounting.sub_accounts s on s.id=l.sub_account_id
        where l.journal_id=any(${tx.array(ids)}::uuid[])
        order by l.journal_id,l.line_no,l.side,l.id
        for update of l
      ` as Detail[];
      const grouped=new Map<string,Detail[]>();
      for(const l of details)grouped.set(l.journal_id,[...(grouped.get(l.journal_id)||[]),l]);
      const checks=journals.map(j=>evaluate(j,grouped.get(j.id)||[]));
      if(input.action==="preview")
        return NextResponse.json({ok:checks.every(c=>c.errors.length===0),checks,
          total:checks.reduce((n,c)=>n+Number(c.amount),0),count:checks.length,
          warningCount:checks.filter(c=>c.warnings.length>0).length});
      const received=new Map(input.snapshots!.map(x=>[x.id,x.fingerprint]));
      for(const check of checks) {
        if(received.get(check.id)!==check.fingerprint)
          check.errors.push("プレビュー後に内容が変更されました");
      }
      if(checks.some(c=>c.errors.length))
        return jsonError("一括確定を中止しました。再度事前検証してください",409,checks);

      const batchId=randomUUID();
      for(const j of journals){
        const updated=await tx`
          update accounting.journals set status='posted',updated_at=now()
          where id=${j.id}::uuid and status='draft'
          returning id
        `;
        if(updated.length!==1)throw new Error("仕訳の確定中に競合が発生しました");
        await tx`
          insert into accounting.audit_logs
            (company_id,actor_kind,action,target_type,target_id,before_data,after_data)
          values(${j.company_id}::uuid,'local_operator','journal_bulk_post','journal',${j.id}::uuid,
            ${tx.json({batch_id:batchId,status:"draft",updated_at:j.updated_at,
              fingerprint:checks.find(c=>c.id===j.id)?.fingerprint})},
            ${tx.json({batch_id:batchId,status:"posted",voucher_no:j.voucher_no,
              amount:j.total_debit,receipt_count:j.receipt_count,
              warnings:checks.find(c=>c.id===j.id)?.warnings||[]})})
        `;
      }
      return NextResponse.json({ok:true,posted:journals.length,batchId,
        total:checks.reduce((n,c)=>n+Number(c.amount),0)});
    });
  } catch(e){
    console.error("Bulk journal posting failed",e instanceof Error?e.message:"unknown");
    return jsonError("確定処理を中断しました。データは一括でロールバックされます",500);
  }
}
