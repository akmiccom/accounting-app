import Link from "next/link";
import { notFound } from "next/navigation";
import { sql } from "@/lib/db";
import JournalEditor from "./journal-editor";

export const dynamic = "force-dynamic";
type Props = {params:Promise<{id:string}>};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export default async function ReviewJournalPage({params}:Props){
  if (process.env.NODE_ENV!=="development"||process.env.JOURNAL_WRITE_ENABLED!=="true") notFound();
  const {id}=await params;
  if(!UUID.test(id)) notFound();
  const company=process.env.ACCOUNTING_COMPANY_NAME||"akmic合同会社";
  const journals=await sql`
    select j.id,j.voucher_no,j.entry_date::text,j.description,j.status,j.updated_at,
           fy.name as fiscal_year,fy.is_closed,
           exists(select 1 from accounting.journals rev where rev.reversal_of_journal_id=j.id) as corrected
    from accounting.journals j
    join accounting.companies c on c.id=j.company_id
    join accounting.fiscal_years fy on fy.id=j.fiscal_year_id
    where j.id=${id}::uuid and c.name=${company}
  `;
  if(journals.length!==1)notFound();
  const j=journals[0];
  const [lines,accounts,subs,evidence]=await Promise.all([
    sql`select l.id,l.line_no,l.side,l.amount::text,l.account_id,l.sub_account_id,l.memo,l.tax_name,
                a.name as account_name,s.name as sub_account_name
       from accounting.journal_lines l
       join accounting.accounts a on a.id=l.account_id
       left join accounting.sub_accounts s on s.id=l.sub_account_id
       where l.journal_id=${id}::uuid order by l.line_no,l.side`,
    sql`select a.id,a.name,a.category from accounting.accounts a where a.company_id=(select company_id from accounting.journals where id=${id}::uuid) and a.is_active order by a.name`,
    sql`select s.id,s.name,s.account_id from accounting.sub_accounts s
       join accounting.accounts a on a.id=s.account_id
       where a.company_id=(select company_id from accounting.journals where id=${id}::uuid)
       and s.is_active order by s.name`,
    sql`select r.id,r.original_filename from accounting.journal_receipts jr
       join accounting.receipts r on r.id=jr.receipt_id where jr.journal_id=${id}::uuid order by r.created_at`
  ]);
  // Always keep the original account choices available for existing drafts.
  return <main className="journal-page" style={{maxWidth:1050,margin:"0 auto",padding:20}}>
    <p><Link href="/journals?status=draft">← 仕訳帳へ戻る</Link></p>
    <h1>仕訳の確認・編集・確定</h1>
    <p>伝票 {String(j.voucher_no)} ／ {String(j.entry_date)} ／ {String(j.fiscal_year)} ／ {String(j.status)}</p>
    <p>この画面はローカル専用です。確定すると仕訳内容は直接変更できなくなります。</p>
    {String(j.status)==="posted" && !Boolean(j.is_closed) && !Boolean(j.corrected) &&
      <p><Link href={`/journals/review/${id}/correct`} style={{color:"#1d4ed8",textDecoration:"underline",fontWeight:700}}>確定済み仕訳を訂正する</Link></p>}
    {Boolean(j.corrected)&&<p role="status">訂正済み：元仕訳と逆仕訳・訂正仕訳の関連を保持しています。</p>}
    {Boolean(j.is_closed)&&<p>締め済み年度の訂正はこの画面では実行できません。</p>}
    <JournalEditor
      journal={{id:String(j.id),status:String(j.status),description:String(j.description||""),
        updated_at:new Date(String(j.updated_at)).toISOString(),is_closed:Boolean(j.is_closed)}}
      lines={lines.map(l=>({id:String(l.id),line_no:Number(l.line_no),
        side:String(l.side) as "debit"|"credit",amount:String(l.amount),
        account_id:String(l.account_id),sub_account_id:l.sub_account_id?String(l.sub_account_id):null,
        account_name:String(l.account_name),sub_account_name:l.sub_account_name?String(l.sub_account_name):null,
        memo:l.memo?String(l.memo):null,tax_name:l.tax_name?String(l.tax_name):null}))}
      accounts={accounts.map(a=>({id:String(a.id),name:String(a.name)}))}
      subAccounts={subs.map(s=>({id:String(s.id),account_id:String(s.account_id),name:String(s.name)}))}
    />
    <section style={{marginTop:24}}>
      <h2>関連証憑 ({evidence.length}件)</h2>
      {evidence.map(e=><p key={String(e.id)}><a href={`/api/receipts/${e.id}`} target="_blank" rel="noopener noreferrer">{String(e.original_filename||"証憑を開く")}</a></p>)}
      {evidence.length===0&&<p>関連証憑はありません。必要性を確認してください。</p>}
    </section>
  </main>;
}
