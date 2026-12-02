import { sql } from "@/lib/db";

export type FiscalYear = { name: string; start_date: string; end_date: string };

export async function fiscalYearOptions(raw: unknown) {
  const years = (await sql`
    select name, start_date::text as start_date, end_date::text as end_date
    from accounting.fiscal_years
    order by start_date desc
  `) as FiscalYear[];

  const selected = typeof raw === "string" && years.some((year) => year.name === raw)
    ? raw
    : (years.find((year) => year.start_date <= new Date().toISOString().slice(0, 10)
          && year.end_date >= new Date().toISOString().slice(0, 10))?.name
      ?? years[0]?.name ?? "");

  return { years, year: selected };
}
