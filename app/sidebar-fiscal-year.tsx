"use client";

type FiscalYear = { name: string; start_date: string; end_date: string };

export default function SidebarFiscalYear({
  year, years,
}: { year: string; years: FiscalYear[] }) {
  const changeYear = (name: string) => {
    if (!years.some((item) => item.name === name)) return;
    document.cookie = `akmic_fiscal_year=${encodeURIComponent(name)}; Path=/; Max-Age=31536000; SameSite=Lax`;
    const next = new URLSearchParams(window.location.search);
    // Clear page-local year/date filters to prevent a stale period on switching years.
    next.delete("year");
    next.delete("from");
    next.delete("to");
    if (window.location.pathname === "/journals") {
      for (const field of ["q", "account", "sub", "min", "max"]) next.delete(field);
    }
    const suffix = next.toString();
    window.location.assign(`${window.location.pathname}${suffix ? `?${suffix}` : ""}`);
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
