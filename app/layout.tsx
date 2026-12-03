import Link from "next/link";
import "./globals.css";
import SidebarFiscalYear from "./sidebar-fiscal-year";
import { fiscalYearOptions } from "@/lib/fiscal-year";

export const metadata = {
  title: "akmic 会計",
  description: "akmic合同会社 会計確認用MVP",
};

const nav = [
  ["/", "ダッシュボード"],
  ["/journals", "仕訳帳"],
  ["/trial-balance", "残高試算表"],
  ["/reports", "BS / PL"],
  ["/reconciliation", "照合一覧"],
] as const;

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const { years, year } = await fiscalYearOptions();
  return (
    <html lang="ja">
      <body>
        <div className="shell">
          <aside className="sidebar">
            <div className="brand">akmic 会計</div>
            <SidebarFiscalYear years={years} year={year} />
            <nav>
              {nav.map(([href, label]) => (
                <Link href={href} key={href}>{label}</Link>
              ))}
            </nav>
            <div className="sidebar-footer">閲覧専用 MVP</div>
          </aside>
          <main className="main">{children}</main>
        </div>
      </body>
    </html>
  );
}
