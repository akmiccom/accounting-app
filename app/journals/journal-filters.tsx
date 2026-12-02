"use client";

import { useState } from "react";

export type AccountSubPair = { account_name: string; sub_name: string };

type Props = {
  year: string;
  years: Array<{ name: string }>;
  accounts: string[];
  pairs: AccountSubPair[];
  initial: {
    account: string; sub: string; q: string; from: string; to: string; min: string; max: string;
    status: "posted" | "all" | "reversed" | "draft";
  };
};

export default function JournalFilters({ year, years, accounts, pairs, initial }: Props) {
  const [account, setAccount] = useState(initial.account);
  const [sub, setSub] = useState(initial.sub);

  const availableSubs = [...new Set(
    pairs.filter((pair) => !account || pair.account_name === account).map((pair) => pair.sub_name)
  )].sort((a, b) => a.localeCompare(b, "ja"));

  return (
    <form className="toolbar">
      <label>会計年度<select name="year" defaultValue={year}>
        {years.map((y) => <option value={y.name} key={y.name}>{y.name}</option>)}
      </select></label>
      <label>仕訳状態<select name="status" defaultValue={initial.status}>
        <option value="posted">確定のみ</option>
        <option value="all">すべて</option>
        <option value="reversed">取消済みのみ</option>
        <option value="draft">下書きのみ</option>
      </select></label>
      <label>摘要 / 伝票番号<input name="q" defaultValue={initial.q} placeholder="検索" /></label>
      <label>勘定科目<select name="account" value={account} onChange={(e) => {
        setAccount(e.target.value);
        setSub("");
      }}>
        <option value="">すべて</option>
        {accounts.map((name) => <option value={name} key={name}>{name}</option>)}
      </select></label>
      <label>補助科目<select name="sub" value={sub} onChange={(e) => setSub(e.target.value)}>
        <option value="">すべて</option>
        {availableSubs.map((name) => <option value={name} key={name}>{name}</option>)}
      </select></label>
      <label>開始日<input name="from" type="date" defaultValue={initial.from} /></label>
      <label>終了日<input name="to" type="date" defaultValue={initial.to} /></label>
      <label>金額以上<input name="min" type="number" min="0" step="1" defaultValue={initial.min} placeholder="0" /></label>
      <label>金額以下<input name="max" type="number" min="0" step="1" defaultValue={initial.max} placeholder="上限なし" /></label>
      <button type="submit">絞り込む</button>
      <a href={`/journals?year=${encodeURIComponent(year)}`}>条件をクリア</a>
    </form>
  );
}
