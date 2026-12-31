import Link from "next/link";
import {notFound} from "next/navigation";
import {sql} from "@/lib/db";
import {fiscalYearOptions} from "@/lib/fiscal-year";
import BulkPostReview from "./bulk-post-review";

export const dynamic="force-dynamic";
export default async function BulkPostPage(){
  if(process.env.NODE_ENV!=="development"||process.env.JOURNAL_WRITE_ENABLED!=="true")notFound();
  const {year}=await fiscalYearOptions();
  const rows=await sql`
    select j.id::text as id,j.voucher_no,j.entry_date::text as entry_date,
      coalesce(j.description,'') as description,j.total_debit::text as amount,
      (select count(*)::int from accounting.journal_receipts r where r.journal_id=j.id) as receipt_count
    from accounting.journals j
    join accounting.fiscal_years fy on fy.id=j.fiscal_year_id
    join accounting.companies c on c.id=j.company_id
    where fy.name=${year} and j.status='draft' and fy.is_closed=false
      and c.name=${process.env.ACCOUNTING_COMPANY_NAME||"akmic合同会社"}
    order by j.entry_date desc,j.voucher_no desc
    limit 200
  ` as Array<{id:string;voucher_no:string;entry_date:string;description:string;amount:string;receipt_count:number}>;
  return <main className="journal-page" style={{padding:20}}>
    <p><Link href="/journals?status=draft">← 下書き仕訳帳へ戻る</Link></p>
    <h1>仕訳の一括確定</h1>
    <p className="lead">{year}：未確定仕訳のうち、最大200件を表示しています。1回につき50件まで選択できます。</p>
    <p>内容を確認した仕訳だけを選択してください。プレビューは保存・確定を行いません。証憑があっても経費区分や税区分の正しさが保証されるわけではありません。</p>
    <BulkPostReview rows={rows} />
  </main>;
}
