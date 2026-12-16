import Link from "next/link";
import { notFound } from "next/navigation";
import { sql } from "@/lib/db";
import CorrectionEditor from "./correction-editor";
export const dynamic="force-dynamic";
type Props={params:Promise<{id:string}>};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export default async function CorrectionPage({params}:Props){
  if(process.env.NODE_ENV!=="development"||process.env.JOURNAL_WRITE_ENABLED!=="true")notFound();
  const {id}=await params;
  if(!UUID.test(id))notFound();
  const company=process.env.ACCOUNTING_COMPANY_NAME||"akmic合同会社";
  const result=await sql`
    select j.id,j.voucher_no,j.entry_date::text,j.description,j.status,j.updated_at,
      fy.name as fiscal_year,fy.is_closed,
      exists(select 1 from accounting.journals r where r.reversal_of_journal_id=j.id) as corrected
    from accounting.journals j
    join accounting.fiscal_years fy on fy.id=j.fiscal_year_id
    join accounting.companies c on c.id=j.company_id
    where j.id=${id}::uuid and c.name=${company}
  `;
  if(result.length!==1)notFound();
  const j=result[0];
  const [lines,accounts,subs]=await Promise.all([
    sql`select l.id,l.line_no,l.side,l.amount::text,l.account_id,l.sub_account_id,
      l.memo,l.tax_name,a.name as account_name
      from accounting.journal_lines l join accounting.accounts a on a.id=l.account_id
      where l.journal_id=${id}::uuid order by l.line_no,l.side`,
    sql`select a.id,a.name from accounting.accounts a
      where a.company_id=(select company_id from accounting.journals where id=${id}::uuid)
      and a.is_active order by a.name`,
    sql`select s.id,s.account_id,s.name from accounting.sub_accounts s
      where s.company_id=(select company_id from accounting.journals where id=${id}::uuid)
      and s.is_active order by s.name`
  ]);
  const blocked=String(j.status)!=="posted"||Boolean(j.is_closed)||Boolean(j.corrected);
  return <main className="journal-page" style={{maxWidth:1150,margin:"0 auto",padding:20}}>
    <p><Link href={`/journals/review/${id}`}>← 仕訳詳細へ戻る</Link></p>
    <h1>確定仕訳の訂正</h1>
    <p>伝票 {String(j.voucher_no)} ／ {String(j.entry_date)} ／ {String(j.fiscal_year)}</p>
    <p>元の仕訳は残し、同日付の取消仕訳と訂正仕訳を作成します。元仕訳と取消仕訳は相殺され、訂正後の仕訳だけが純額として残ります。</p>
    {blocked?<p role="alert">この仕訳は訂正できません（未確定・年度締め済み・訂正済みのいずれか）。</p>:
    <CorrectionEditor journal={{id:String(j.id),updated_at:new Date(String(j.updated_at)).toISOString(),
      description:String(j.description||"")}}
      lines={lines.map(l=>({id:String(l.id),side:String(l.side) as "debit"|"credit",
        amount:String(l.amount),account_id:String(l.account_id),
        sub_account_id:l.sub_account_id?String(l.sub_account_id):null,
        memo:l.memo?String(l.memo):null,tax_name:l.tax_name?String(l.tax_name):null,
        account_name:String(l.account_name)}))}
      accounts={accounts.map(a=>({id:String(a.id),name:String(a.name)}))}
      subAccounts={subs.map(s=>({id:String(s.id),account_id:String(s.account_id),name:String(s.name)}))}
    />}
  </main>;
}
