import { sql } from "@/lib/db";
import { yen } from "@/lib/format";
import { fiscalYearOptions } from "@/lib/fiscal-year";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const stringParam = (value: unknown) => typeof value === "string" ? value.trim() : "";
const dateParam = (value: unknown) => {
  const date = stringParam(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) ? date : "";
};
const amountParam = (value: unknown) => {
  const raw = stringParam(value).replaceAll(",", "");
  if (!raw || !/^\d+(?:\.\d{1,2})?$/.test(raw)) return "";
  return raw;
};

export default async function JournalsPage({ searchParams }: Props) {
  const p = await searchParams;
  const { years, year } = await fiscalYearOptions(p.year);
  const q = stringParam(p.q);
  const account = stringParam(p.account);
  const sub = stringParam(p.sub);
  const from = dateParam(p.from);
  const to = dateParam(p.to);
  const min = amountParam(p.min);
  const max = amountParam(p.max);
  const fromDate = from || null;
  const toDate = to || null;
  const minAmount = min ? Number(min) : null;
  const maxAmount = max ? Number(max) : null;
  const invalidRange = Boolean((from && to && from > to) ||
    (min && max && Number(min) > Number(max)));

  const [rows, accounts, subs] = await Promise.all([
    invalidRange ? Promise.resolve([]) : sql`
      select
        "取引日"::text as entry_date, "伝票番号" as voucher_no, "借方科目" as debit_account,
        "借方補助科目" as debit_sub, "借方金額" as debit_amount, "貸方科目" as credit_account,
        "貸方補助科目" as credit_sub, "貸方金額" as credit_amount, "仕訳摘要" as description,
        "証憑件数" as receipt_count, "仕訳状態" as status, "明細番号" as line_no
      from accounting.journal_book_readable_v
      where "会計年度" = ${year}
        and (${q} = '' or coalesce("仕訳摘要",'') ilike ${'%' + q + '%'} or coalesce("伝票番号",'') ilike ${'%' + q + '%'})
        and (${account} = '' or "借方科目" = ${account} or "貸方科目" = ${account})
        and (${sub} = '' or "借方補助科目" = ${sub} or "貸方補助科目" = ${sub})
        and (${fromDate}::date is null or "取引日" >= ${fromDate}::date)
        and (${toDate}::date is null or "取引日" <= ${toDate}::date)
        and (${minAmount}::numeric is null or greatest(coalesce("借方金額",0), coalesce("貸方金額",0)) >= ${minAmount}::numeric)
        and (${maxAmount}::numeric is null or greatest(coalesce("借方金額",0), coalesce("貸方金額",0)) <= ${maxAmount}::numeric)
      order by "取引日" desc, "伝票番号" desc, "明細番号"
      limit 300
    `,
    sql`select distinct account_name from (
      select "借方科目" as account_name from accounting.journal_book_readable_v where "会計年度"=${year}
      union select "貸方科目" as account_name from accounting.journal_book_readable_v where "会計年度"=${year}
    ) x where account_name is not null order by account_name`,
    sql`select distinct sub_name from (
      select "借方補助科目" as sub_name from accounting.journal_book_readable_v where "会計年度"=${year}
      union select "貸方補助科目" as sub_name from accounting.journal_book_readable_v where "会計年度"=${year}
    ) x where sub_name is not null and sub_name <> '' order by sub_name`
  ]);

  return <div className="journal-page">
    <h1>仕訳帳</h1><p className="lead">{year}・最大300行（条件適用後）</p>
    <form className="toolbar">
      <label>会計年度<select name="year" defaultValue={year}>{years.map((y)=><option value={y.name} key={y.name}>{y.name}</option>)}</select></label>
      <label>摘要 / 伝票番号<input name="q" defaultValue={q} placeholder="検索" /></label>
      <label>勘定科目<select name="account" defaultValue={account}><option value="">すべて</option>{accounts.map((a)=><option value={a.account_name} key={a.account_name}>{a.account_name}</option>)}</select></label>
      <label>補助科目<select name="sub" defaultValue={sub}><option value="">すべて</option>{subs.map((s)=><option value={s.sub_name} key={s.sub_name}>{s.sub_name}</option>)}</select></label>
      <label>開始日<input name="from" type="date" defaultValue={from} /></label>
      <label>終了日<input name="to" type="date" defaultValue={to} /></label>
      <label>金額以上<input name="min" type="number" min="0" step="1" defaultValue={min} placeholder="0" /></label>
      <label>金額以下<input name="max" type="number" min="0" step="1" defaultValue={max} placeholder="上限なし" /></label>
      <button type="submit">絞り込む</button>
      <a href={`/journals?year=${encodeURIComponent(year)}`}>条件をクリア</a>
    </form>
    {invalidRange && <p role="alert" className="lead">開始日・終了日または金額の範囲を確認してください。</p>}
    <div className="journal-table-wrap">
      <table className="journal-table">
        <thead><tr>
          <th className="col-date">取引日</th>
          <th className="col-voucher">伝票</th>
          <th className="col-account">借方科目</th>
          <th className="col-subaccount">借方補助</th>
          <th className="col-amount num">借方金額</th>
          <th className="col-account">貸方科目</th>
          <th className="col-subaccount">貸方補助</th>
          <th className="col-amount num">貸方金額</th>
          <th className="col-description">摘要</th>
          <th className="col-receipt">証憑</th>
          <th className="col-status">状態</th>
        </tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={11}>該当する仕訳はありません。</td></tr>}
          {rows.map((r)=><tr key={`${r.voucher_no}-${r.line_no}-${r.entry_date}`}>
            <td className="col-date" title={r.entry_date ?? ""}>{r.entry_date}</td>
            <td className="col-voucher" title={String(r.voucher_no ?? "")}>{r.voucher_no}</td>
            <td className="col-account" title={r.debit_account ?? ""}>{r.debit_account}</td>
            <td className="col-subaccount" title={r.debit_sub ?? ""}>{r.debit_sub ?? ""}</td>
            <td className="col-amount num">{yen(r.debit_amount)}</td>
            <td className="col-account" title={r.credit_account ?? ""}>{r.credit_account}</td>
            <td className="col-subaccount" title={r.credit_sub ?? ""}>{r.credit_sub ?? ""}</td>
            <td className="col-amount num">{yen(r.credit_amount)}</td>
            <td className="col-description" title={r.description ?? ""}>{r.description}</td>
            <td className="col-receipt">{r.receipt_count}</td>
            <td className="col-status" title={r.status ?? ""}>{r.status}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
  </div>;
}
