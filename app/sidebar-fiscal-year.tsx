"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { FISCAL_YEAR_COOKIE } from "@/lib/fiscal-year";

type FiscalYear = { name: string; start_date: string; end_date: string };

export default function SidebarFiscalYear({
  year, years,
}: { year: string; years: FiscalYear[] }) {
  const pathname = usePathname();
  const params = useSearchParams();

  const changeYear = (name: string) => {
    if (!years.some((item) => item.name === name)) return;
    document.cookie = `${FISCAL_YEAR_COOKIE}=${encodeURIComponent(name)}; Path=/; Max-Age=31536000; SameSite=Lax`;
    const next = new URLSearchParams(params.toString());
    // Clear page-local year/date filters to prevent a stale period on switching years.
    next.delete("year");
    next.delete("from");
    next.delete("to");
    const suffix = next.toString();
    window.location.assign(`${pathname}${suffix ? `?${suffix}` : ""}`);
  };

  return <div className="sidebar-fiscal">
    <label htmlFor="global-fiscal-year">会計年度</label>
    <select id="global-fiscal-year" value={year} onChange={(e) => changeYear(e.target.value)}>
      {years.map((item) => (
        <option key={item.name} value={item.name}>{item.name}</option>
      ))}
    </select>
    <span className="sidebar-period">全画面共通</span>
  </div>;
}
