import { Fragment } from "react";
import Link from "next/link";
import { sql } from "@/lib/db";
import { yen } from "@/lib/format";
import { fiscalYearOptions } from "@/lib/fiscal-year";
import JournalFilters from "./journal-filters";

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
type JournalRow = {
  entry_date: string; voucher_no: string; line_no: number;
  debit_account: string | null; debit_sub: string | null; debit_amount: number | string | null;
  credit_account: string | null; credit_sub: string | null; credit_amount: number | string | null;
  description: string | null; receipt_count: number; status: string | null;
  journal_debit_total: number | string | null; journal_credit_total: number | string | null;
};
type Pair = { account_name: string; sub_name: string };

export default async function JournalsPage({ searchParams }: Props) {
  const p = await searchParams;
  const pageRaw = typeof p.page === "string" ? Number(p.page) : 1;
  const page = Number.isSafeInteger(pageRaw) && pageRaw > 0 && pageRaw <= 10000 ? pageRaw : 1;
  const perPage = 100;
  const { years, year } = await fiscalYearOptions();
  const fiscal = years.find((item) => item.name === year);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  const today = `${part("year")}-${part("month")}-${part("day")}`;
  const yearStart = fiscal?.start_date ?? "";
  const yearEnd = fiscal?.end_date ?? "";
  const defaultEnd = today < yearStart ? yearStart : today > yearEnd ? yearEnd : today;
  // Date filters are bounded again on the server; HTML min/max alone is not enough.
  const requestedFrom = dateParam(p.from);
  const requestedTo = dateParam(p.to);
  const clamp = (date: string) => date < yearStart ? yearStart : date > yearEnd ? yearEnd : date;
  const q = stringParam(p.q);
  // A numeric query is a voucher number, not a fragment of the description.
  const voucherNumberQuery = /^\d+$/.test(q);
  const account = stringParam(p.account);
  const sub = stringParam(p.sub);
  const from = requestedFrom ? clamp(requestedFrom) : yearStart;
  const to = requestedTo ? clamp(requestedTo) : defaultEnd;
  const min = amountParam(p.min);
  const max = amountParam(p.max);
  const status = p.status === "all" || p.status === "reversed" || p.status === "draft"
    ? p.status : "posted";
  const fromDate = from || null;
  const toDate = to || null;
  const minAmount = min ? Number(min) : null;
  const maxAmount = max ? Number(max) : null;
  const invalidRange = Boolean((from && to && from > to) ||
    (min && max && Number(min) > Number(max)));

  // Find matching vouchers first. Return every line in each selected voucher.
  // Never filter the returned journal lines by account/subaccount/amount.
  const [rows, accountPairs, counts] = await Promise.all([
    invalidRange ? Promise.resolve([] as JournalRow[]) : sql`
      with matched_vouchers as (
        select distinct
          "会計年度" as fiscal_year,
          "取引日" as entry_date,
          "伝票番号" as voucher_no
        from accounting.journal_book_readable_v
        where "会計年度" = ${year}
          and (${status} = 'all'
            or (${status} = 'posted' and "仕訳状態" = '確定')
            or (${status} = 'reversed' and "仕訳状態" = '取消済み')
            or (${status} = 'draft' and "仕訳状態" = '下書き'))
          and (${q} = ''
            or (${voucherNumberQuery} and "伝票番号" = ${q})
            or (not ${voucherNumberQuery} and (
              coalesce("仕訳摘要",'') ilike ${'%' + q + '%'}
              or coalesce("伝票番号",'') ilike ${'%' + q + '%'}
            )))
          and (${account} = '' or "借方科目" = ${account} or "貸方科目" = ${account})
          and (${sub} = '' or
            ("借方補助科目" = ${sub} and (${account} = '' or "借方科目" = ${account})) or
            ("貸方補助科目" = ${sub} and (${account} = '' or "貸方科目" = ${account})))
          and (${fromDate}::date is null or "取引日" >= ${fromDate}::date)
          and (${toDate}::date is null or "取引日" <= ${toDate}::date)
          and (${minAmount}::numeric is null or
            greatest(coalesce("借方金額",0),coalesce("貸方金額",0)) >= ${minAmount}::numeric)
          and (${maxAmount}::numeric is null or
            greatest(coalesce("借方金額",0),coalesce("貸方金額",0)) <= ${maxAmount}::numeric)
        order by entry_date desc, voucher_no desc
        limit ${perPage + 1} offset ${(page - 1) * perPage}
      )
      select
        v."取引日"::text as entry_date, v."伝票番号" as voucher_no,
        v."明細番号" as line_no,
        v."借方科目" as debit_account, v."借方補助科目" as debit_sub,
        v."借方金額" as debit_amount, v."貸方科目" as credit_account,
        v."貸方補助科目" as credit_sub, v."貸方金額" as credit_amount,
        v."仕訳摘要" as description, v."証憑件数" as receipt_count,
        v."仕訳状態" as status,
        v."仕訳借方合計" as journal_debit_total,
        v."仕訳貸方合計" as journal_credit_total
      from accounting.journal_book_readable_v v
      join matched_vouchers m
        on v."会計年度" = m.fiscal_year
       and v."取引日" = m.entry_date
       and v."伝票番号" = m.voucher_no
      order by v."取引日" desc, v."伝票番号" desc, v."明細番号"
    ` as Promise<JournalRow[]>,
    sql`
      select distinct account_name, sub_name from (
        select "借方科目" as account_name, "借方補助科目" as sub_name
        from accounting.journal_book_readable_v where "会計年度"=${year}
        union
        select "貸方科目" as account_name, "貸方補助科目" as sub_name
        from accounting.journal_book_readable_v where "会計年度"=${year}
      ) x
      where account_name is not null
      order by account_name, sub_name
    ` as Promise<Array<{ account_name: string; sub_name: string | null }>>,
    invalidRange ? Promise.resolve([{ voucher_count: 0 }]) : sql`
      select count(*)::int as voucher_count from (
        select distinct "会計年度", "取引日", "伝票番号"
        from accounting.journal_book_readable_v
        where "会計年度" = ${year}
          and (${status} = 'all'
            or (${status} = 'posted' and "仕訳状態" = '確定')
            or (${status} = 'reversed' and "仕訳状態" = '取消済み')
            or (${status} = 'draft' and "仕訳状態" = '下書き'))
          and (${q} = ''
            or (${voucherNumberQuery} and "伝票番号" = ${q})
            or (not ${voucherNumberQuery} and (
              coalesce("仕訳摘要",'') ilike ${'%' + q + '%'}
              or coalesce("伝票番号",'') ilike ${'%' + q + '%'}
            )))
          and (${account} = '' or "借方科目" = ${account} or "貸方科目" = ${account})
          and (${sub} = '' or
            ("借方補助科目" = ${sub} and (${account} = '' or "借方科目" = ${account})) or
            ("貸方補助科目" = ${sub} and (${account} = '' or "貸方科目" = ${account})))
          and (${fromDate}::date is null or "取引日" >= ${fromDate}::date)
          and (${toDate}::date is null or "取引日" <= ${toDate}::date)
          and (${minAmount}::numeric is null or
            greatest(coalesce("借方金額",0),coalesce("貸方金額",0)) >= ${minAmount}::numeric)
          and (${maxAmount}::numeric is null or
            greatest(coalesce("借方金額",0),coalesce("貸方金額",0)) <= ${maxAmount}::numeric)
      ) matched
    `
  ]);

  // Fetch receipt identifiers for the selected vouchers only. Private Storage
  // URLs are never persisted or sent to the client.
  const voucherNumbers = [...new Set(rows.map((r) => String(r.voucher_no)))];
  type Evidence = { voucher_no: string; entry_date: string; receipt_id: string; filename: string };
  const evidenceRows: Evidence[] = voucherNumbers.length && process.env.RECEIPT_VIEW_ENABLED === "true"
    ? await sql`
        select j.voucher_no, j.entry_date::text as entry_date,
          r.id::text as receipt_id, r.original_filename as filename
        from accounting.journals j
        join accounting.fiscal_years fy on fy.id = j.fiscal_year_id
        join accounting.journal_receipts jr on jr.journal_id = j.id
        join accounting.receipts r on r.id = jr.receipt_id
        where fy.name = ${year}
          and j.voucher_no = any(${sql.array(voucherNumbers)})
          and r.storage_bucket = 'accounting-receipts'
          and r.storage_path is not null
        order by j.entry_date desc, j.voucher_no, r.created_at
      ` as Evidence[]
    : [];
  const evidenceByVoucher = new Map<string, Evidence[]>();
  for (const item of evidenceRows) {
    const key = `${item.entry_date}-${item.voucher_no}`;
    evidenceByVoucher.set(key, [...(evidenceByVoucher.get(key) ?? []), item]);
  }

  // Review UI is deliberately local-only until application authentication exists.
  const reviewEnabled = process.env.NODE_ENV === "development" &&
    process.env.JOURNAL_WRITE_ENABLED === "true";
  const journalIds = reviewEnabled && voucherNumbers.length
    ? await sql`
      select j.id::text, j.voucher_no, j.entry_date::text as entry_date,
        j.status,fy.is_closed,
        exists(select 1 from accounting.journals r where r.reversal_of_journal_id=j.id) as corrected
      from accounting.journals j
      join accounting.fiscal_years fy on fy.id=j.fiscal_year_id
      where fy.name=${year} and j.voucher_no=any(${sql.array(voucherNumbers)})
        and j.status in ('draft','posted')
    ` as Array<{id:string;voucher_no:string;entry_date:string;status:string;is_closed:boolean;corrected:boolean}>
    : [];
  const reviewByVoucher = new Map(journalIds.map(j => [`${j.entry_date}-${j.voucher_no}`, j]));

  const accounts = [...new Set(accountPairs.map((pair) => pair.account_name))];
  const pairs: Pair[] = accountPairs.filter((pair): pair is Pair => Boolean(pair.sub_name));
  const groups: JournalRow[][] = [];
  for (const row of rows) {
    const last = groups.at(-1);
    if (last && last[0].entry_date === row.entry_date && last[0].voucher_no === row.voucher_no) {
      last.push(row);
    } else {
      groups.push([row]);
    }
  }

  const totalVouchers = Number(counts[0]?.voucher_count ?? 0);
  const totalPages = Math.max(1, Math.ceil(totalVouchers / perPage));
  const hasNext = page < totalPages;
  const visibleGroups = groups.slice(0, perPage);
  const pageParams = new URLSearchParams();
  for (const field of ["status", "q", "account", "sub", "from", "to", "min", "max"]) {
    const value = p[field];
    if (typeof value === "string" && value !== "") pageParams.set(field, value);
  }
  const pageHref = (target: number) => {
    const query = new URLSearchParams(pageParams);
    query.set("page", String(target));
    return `/journals?${query.toString()}`;
  };
  const pagination = <div className="journal-pagination">
    <span>{page}/{totalPages}ページ目表示</span>
    <div className="journal-pagination-links">
      {page > 1 ? <Link href={pageHref(page - 1)}>前の100伝票</Link> : <span>前の100伝票</span>}
      {hasNext ? <Link href={pageHref(page + 1)}>次の100伝票</Link> : <span>次の100伝票</span>}
    </div>
  </div>;

  return <div className="journal-page">
    <h1>仕訳帳</h1>
    <p className="lead">{year}（該当伝票の全明細を表示）</p>
    <JournalFilters
      year={year} years={years} accounts={accounts} pairs={pairs}
      initial={{ account, sub, q, from, to, min, max, status }}
    />
    {invalidRange && <p role="alert" className="lead">開始日・終了日または金額の範囲を確認してください。</p>}
    {reviewEnabled && <p className="journal-bulk-link"><Link href="/journals/bulk-post">下書き仕訳を選択して一括確定する</Link>（確定前に全件検証）</p>}
    {pagination}
    <div className="journal-table-wrap">
      <table className="journal-table">
        <colgroup>
          <col className="col-date" />
          <col className="col-voucher" />
          <col className="col-account" />
          <col className="col-subaccount" />
          <col className="col-amount" />
          <col className="col-account" />
          <col className="col-subaccount" />
          <col className="col-amount" />
          <col className="col-description" />
          <col className="col-receipt" />
          <col className="col-status" />
        </colgroup>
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
          {visibleGroups.length === 0 && <tr><td colSpan={11}>該当する仕訳はありません。</td></tr>}
          {visibleGroups.map((group, groupIndex) => {
            // Underlying readable view may expose a balanced 1:1 journal as
            // separate debit and credit rows. Pair the two sides for display.
            const debitRows = group.filter(row => row.debit_amount != null);
            const creditRows = group.filter(row => row.credit_amount != null);
            const displayRows = Array.from({ length: Math.max(debitRows.length, creditRows.length) }, (_, index) => {
              const debit = debitRows[index];
              const credit = creditRows[index];
              return {
                debit_account: debit?.debit_account ?? null,
                debit_sub: debit?.debit_sub ?? null,
                debit_amount: debit?.debit_amount ?? null,
                credit_account: credit?.credit_account ?? null,
                credit_sub: credit?.credit_sub ?? null,
                credit_amount: credit?.credit_amount ?? null,
                description: debit?.description || credit?.description || null,
              };
            });
            const head = group[0];
            const key = `${head.entry_date}-${head.voucher_no}`;
            const evidence = evidenceByVoucher.get(key) ?? [];
            const groupClass = `journal-voucher ${groupIndex % 2 === 0 ? "voucher-odd" : "voucher-even"}${head.status === "取消済み" ? " voucher-reversed" : ""}`;
            return <Fragment key={key}>
              {displayRows.map((r, index) => (
                <tr className={groupClass} key={`${key}-${index}`}>
                  {index === 0 && (
                    <>
                      <td rowSpan={displayRows.length} className="col-date voucher-shared" title={head.entry_date ?? ""}>{head.entry_date}</td>
                      <td rowSpan={displayRows.length} className="col-voucher voucher-shared" title={String(head.voucher_no ?? "")}>{head.voucher_no}</td>
                    </>
                  )}
                  <td className="col-account" title={r.debit_account ?? ""}>{r.debit_account}</td>
                  <td className="col-subaccount" title={r.debit_sub ?? ""}>{r.debit_sub ?? ""}</td>
                  <td className="col-amount num">{r.debit_amount == null ? "" : yen(r.debit_amount)}</td>
                  <td className="col-account" title={r.credit_account ?? ""}>{r.credit_account}</td>
                  <td className="col-subaccount" title={r.credit_sub ?? ""}>{r.credit_sub ?? ""}</td>
                  <td className="col-amount num">{r.credit_amount == null ? "" : yen(r.credit_amount)}</td>
                  <td className="col-description" title={r.description ?? ""}>{r.description}</td>
                  {index === 0 && (
                    <>
                      <td rowSpan={displayRows.length} className="col-receipt voucher-shared">
                        {Number(head.receipt_count ?? 0) > 0
                          ? evidence.length > 0
                            ? <span className="journal-evidence has-evidence">
                                {evidence.map((r, i) => <span key={r.receipt_id}>
                                  {i > 0 ? " / " : ""}
                                  <a href={`/api/receipts/${r.receipt_id}`} target="_blank" rel="noopener noreferrer" title={r.filename}>
                                    {evidence.length === 1 ? "画像を開く" : `証憑${i + 1}`}
                                  </a>
                                </span>)}
                              </span>
                            : <span className="journal-evidence has-evidence" title="証憑登録済み（Storage画像リンクなし、または閲覧機能が無効）">あり{Number(head.receipt_count) > 1 ? ` ${head.receipt_count}件` : ""}</span>
                          : <span className="journal-evidence no-evidence" title="紐付いた証憑はありません">なし</span>}
                      </td>
                      <td rowSpan={displayRows.length} className="col-status voucher-shared" title={head.status ?? ""}><span className={`journal-status ${head.status === "取消済み" ? "is-reversed" : head.status === "確定" ? "is-posted" : "is-draft"}`}>{head.status}</span>{reviewByVoucher.get(key) && <div><Link href={`/journals/review/${reviewByVoucher.get(key)?.id}`}>{reviewByVoucher.get(key)?.status === "draft" ? "確認・編集・確定" : "詳細・訂正"}</Link>{reviewByVoucher.get(key)?.corrected && <span title="取消仕訳と訂正仕訳を登録済み">（訂正済み）</span>}</div>}</td>
                    </>
                  )}
                </tr>
              ))}
            </Fragment>;
          })}
        </tbody>
      </table>
    </div>
    {pagination}
  </div>;
}
