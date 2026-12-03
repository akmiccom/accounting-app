import { sql } from "@/lib/db";
import { cookies } from "next/headers";

export const FISCAL_YEAR_COOKIE = "akmic_fiscal_year";

export type FiscalYear = { name: string; start_date: string; end_date: string };

export async function fiscalYearOptions() {
  const years = (await sql`
    select name, start_date::text as start_date, end_date::text as end_date
    from accounting.fiscal_years
    order by start_date desc
  `) as FiscalYear[];

  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const datePart = (type: string) => parts.find(part => part.type === type)?.value ?? "";
  const today = `${datePart("year")}-${datePart("month")}-${datePart("day")}`;
  const storedYear = (await cookies()).get(FISCAL_YEAR_COOKIE)?.value;
  const selected = typeof storedYear === "string" && years.some((year) => year.name === storedYear)
    ? storedYear
    : (years.find((year) => year.start_date <= today
          && year.end_date >= today)?.name
      ?? years[0]?.name ?? "");

  return { years, year: selected };
}
