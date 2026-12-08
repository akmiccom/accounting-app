import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isLocal = (host: string) => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
type InputLine = { id: string; account_id: string; sub_account_id: string | null; memo: string | null; tax_name: string | null };
type EditBody = { action: "save" | "post"; updated_at: string; description: string; lines: InputLine[] };
const error = (message: string, status: number) => NextResponse.json({ error: message }, { status });

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  // No application login exists yet: never enable writes in deployed production.
  if (process.env.NODE_ENV !== "development" || process.env.JOURNAL_WRITE_ENABLED !== "true") {
    return error("仕訳編集は無効です。ローカル開発環境でのみ利用できます。", 403);
  }
  const host = request.headers.get("host") || "";
  const origin = request.headers.get("origin") || "";
  const expected = new URL(request.url).origin;
  if (!isLocal(host) || origin !== expected) return error("アクセス元を確認できません", 403);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return error("JSONを指定してください", 415);
  }
  const { id } = await context.params;
  if (!UUID.test(id)) return error("不正な仕訳ID", 400);
  let body: EditBody;
  try { body = await request.json() as EditBody; } catch { return error("JSONの形式が不正です", 400); }
  if (!body || !["save", "post"].includes(body.action) ||
      typeof body.updated_at !== "string" || Number.isNaN(Date.parse(body.updated_at)) ||
      typeof body.description !== "string" || body.description.length > 500 ||
      !Array.isArray(body.lines) || body.lines.length < 2 || body.lines.length > 100) {
    return error("入力値を確認してください", 400);
  }
  if (body.lines.some(l => !UUID.test(l.id) || !UUID.test(l.account_id) ||
      (l.sub_account_id !== null && !UUID.test(l.sub_account_id)) ||
      (l.memo !== null && (typeof l.memo !== "string" || l.memo.length > 1000)) ||
      (l.tax_name !== null && (typeof l.tax_name !== "string" || l.tax_name.length > 100)))) {
    return error("明細の入力値が不正です", 400);
  }
  const ids = body.lines.map(l => l.id);
  if (new Set(ids).size !== ids.length) return error("明細IDが重複しています", 400);
  const company = process.env.ACCOUNTING_COMPANY_NAME || "akmic合同会社";

  try {
    const result = await sql.begin(async tx => {
      const current = await tx`
        select j.id,j.company_id,j.status,j.updated_at,j.entry_date,j.total_debit,j.total_credit,
               fy.is_closed,fy.start_date,fy.end_date
        from accounting.journals j
        join accounting.companies c on c.id=j.company_id
        join accounting.fiscal_years fy on fy.id=j.fiscal_year_id
        where j.id=${id}::uuid and c.name=${company}
        for update of j
      `;
      if (!current.length) throw new Error("NOT_FOUND");
      const j = current[0];
      if (j.status !== "draft" || j.is_closed) throw new Error("LOCKED");
      if (new Date(String(j.updated_at)).getTime() !== new Date(body.updated_at).getTime()) throw new Error("STALE");
      const oldLines = await tx`
        select l.id,l.account_id,l.sub_account_id,l.side,l.amount,l.memo,l.tax_name,l.line_no
        from accounting.journal_lines l where l.journal_id=${id}::uuid
        order by l.line_no,l.side
        for update
      `;
      if (oldLines.length !== body.lines.length ||
          oldLines.some(l => !ids.includes(String(l.id)))) throw new Error("STALE");
      const debit = oldLines.filter(l => l.side==="debit").reduce((a,l)=>a+Number(l.amount),0);
      const credit = oldLines.filter(l => l.side==="credit").reduce((a,l)=>a+Number(l.amount),0);
      if (debit <= 0 || Math.abs(debit-credit)>0.001) throw new Error("UNBALANCED");
      // Validate account/subaccount ownership to prevent cross-company links.
      for (const line of body.lines) {
        const valid = await tx`
          select a.id from accounting.accounts a
          where a.id=${line.account_id}::uuid and a.company_id=${j.company_id}::uuid and a.is_active=true
          and (${line.sub_account_id}::uuid is null or exists (
            select 1 from accounting.sub_accounts s
            where s.id=${line.sub_account_id}::uuid and s.account_id=a.id and s.company_id=a.company_id and s.is_active=true))
        `;
        if (valid.length !== 1) throw new Error("INVALID_ACCOUNT");
      }
      const before = {status:j.status,updated_at:j.updated_at,lines:oldLines};
      for (const line of body.lines) {
        await tx`
          update accounting.journal_lines set
            account_id=${line.account_id}::uuid,
            sub_account_id=${line.sub_account_id}::uuid,
            memo=${line.memo},
            tax_name=${line.tax_name}
          where id=${line.id}::uuid and journal_id=${id}::uuid
        `;
      }
      const nextStatus = body.action === "post" ? "posted" : "draft";
      const updated = await tx`
        update accounting.journals set description=${body.description},
          status=${nextStatus},updated_at=now()
        where id=${id}::uuid
        returning updated_at,status
      `;
      await tx`
        insert into accounting.audit_logs
          (company_id,actor_kind,action,target_type,target_id,before_data,after_data)
        values (${j.company_id}::uuid,'local_operator',${body.action==="post"?"journal_post":"journal_draft_edit"},
          'journal',${id}::uuid,${tx.json(before)},${tx.json({
            description:body.description,status:nextStatus,lines:body.lines
          })})
      `;
      return {status:String(updated[0].status),updated_at:String(updated[0].updated_at)};
    });
    return NextResponse.json({ok:true,...result});
  } catch (e) {
    const reason = e instanceof Error ? e.message : "unknown";
    const known: Record<string,[string,number]> = {
      NOT_FOUND:["仕訳が見つかりません",404],LOCKED:["確定済みまたは締め済み年度の仕訳は変更できません",409],
      STALE:["別の操作で変更されています。再読み込みしてください",409],
      UNBALANCED:["借方と貸方の金額が一致しません",422],
      INVALID_ACCOUNT:["勘定科目または補助科目が無効です",422]
    };
    if (known[reason]) return error(...known[reason]);
    console.error("Journal update failed", {id,reason});
    return error("仕訳を更新できませんでした。サーバーログを確認してください",500);
  }
}
