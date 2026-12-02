"use client";

import { useState } from "react";

export type AccountSubPair = { account_name: string; sub_name: string };
type FiscalYear = { name: string; start_date: string; end_date: string };
type Props = {
  year: string;
  years: FiscalYear[];
  today: string;
  accounts: string[];
  pairs: AccountSubPair[];
  initial: {
    account: string; sub: string; q: string; from: string; to: string; min: string; max: string;
    status: "posted" | "all" | "reversed" | "draft";
  };
};

export default function JournalFilters({ year, years, today, accounts, pairs, initial }: Props) {
  const [selectedYear, setSelectedYear] = useState(year);
  const [account, setAccount] = useState(initial.account);
  const [sub, setSub] = useState(initial.sub);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const fiscal = years.find((item) => item.name === selectedYear);
  const minDate = fiscal?.start_date ?? "";
  const maxDate = fiscal?.end_date ?? "";
  const defaultEnd = fiscal ? (today < fiscal.start_date ? fiscal.start_date : today > fiscal.end_date ? fiscal.end_date : today) : "";
  const availableSubs = [...new Set(
    pairs.filter((pair) => !account || pair.account_name === account).map((pair) => pair.sub_name)
  )].sort((a, b) => a.localeCompare(b, "ja"));

  const updateYear = (name: string) => {
    const next = years.find((item) => item.name === name);
    setSelectedYear(name);
    setFrom(next?.start_date ?? "");
    setTo(next ? (today < next.start_date ? next.start_date : today > next.end_date ? next.end_date : today) : "");
    setAccount("");
    setSub("");
  };

  return (
    <form className="journal-filters" action="/journals">
      <div className="journal-filter-field journal-field-year">
        <label htmlFor="filter-year">会計年度</label>
        <select id="filter-year" name="year" value={selectedYear} onChange={(e) => updateYear(e.target.value)}>
          {years.map((item) => <option value={item.name} key={item.name}>{item.name}</option>)}
        </select>
      </div>
      <div className="journal-filter-field journal-field-status">
        <label htmlFor="filter-status">仕訳状態</label>
        <select id="filter-status" name="status" defaultValue={initial.status}>
          <option value="posted">確定のみ</option>
          <option value="all">すべて</option>
          <option value="reversed">取消済みのみ</option>
          <option value="draft">下書きのみ</option>
        </select>
      </div>
      <div className="journal-filter-field journal-field-query">
        <label htmlFor="filter-query">摘要 / 伝票番号</label>
        <input id="filter-query" name="q" defaultValue={initial.q} placeholder="検索" />
      </div>

      <div className="journal-filter-pair journal-pair-account">
        <div className="journal-filter-field">
          <label htmlFor="filter-account">勘定科目</label>
          <select id="filter-account" name="account" value={account} onChange={(e) => {
            setAccount(e.target.value);
            setSub("");
          }}>
            <option value="">すべて</option>
            {accounts.map((name) => <option value={name} key={name}>{name}</option>)}
          </select>
        </div>
        <div className="journal-filter-field">
          <label htmlFor="filter-sub">補助科目</label>
          <select id="filter-sub" name="sub" value={sub} onChange={(e) => setSub(e.target.value)}>
            <option value="">すべて</option>
            {availableSubs.map((name) => <option value={name} key={name}>{name}</option>)}
          </select>
        </div>
      </div>

      <div className="journal-filter-pair journal-pair-dates">
        <div className="journal-filter-field">
          <label htmlFor="filter-from">開始日</label>
          <input id="filter-from" name="from" type="date" min={minDate} max={maxDate}
            value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div className="journal-filter-field">
          <label htmlFor="filter-to">終了日</label>
          <input id="filter-to" name="to" type="date" min={minDate} max={maxDate}
            value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
      </div>

      <div className="journal-filter-pair journal-pair-amounts">
        <div className="journal-filter-field">
          <label htmlFor="filter-min">金額以上</label>
          <input id="filter-min" name="min" type="number" min="0" step="1" defaultValue={initial.min} placeholder="0" />
        </div>
        <div className="journal-filter-field">
          <label htmlFor="filter-max">金額以下</label>
          <input id="filter-max" name="max" type="number" min="0" step="1" defaultValue={initial.max} placeholder="上限なし" />
        </div>
      </div>

      <div className="journal-filter-actions">
        <button type="submit">絞り込む</button>
        <a className="journal-filter-clear" href={`/journals?year=${encodeURIComponent(selectedYear)}`}>条件をクリア</a>
      </div>
    </form>
  );
}
