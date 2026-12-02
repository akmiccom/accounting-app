import { sql } from "@/lib/db";

export type FiscalYear = { name: string; start_date: string; end_date: string };

export async function fiscalYearOptions(raw: unknown) {
  const years = (await sql`
    select name, start_date::text as start_date, end_date::text as end_date
    from accounting.fiscal_years
    order by start_date desc
  `) as FiscalYear[];

  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const selected = typeof raw === "string" && years.some((year) => year.name === raw)
    ? raw
    : (years.find((year) => year.start_date <= today
          && year.end_date >= today)?.name
      ?? years[0]?.name ?? "");

  return { years, year: selected };
}
