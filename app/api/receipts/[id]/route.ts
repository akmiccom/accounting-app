import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Props = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(_request: NextRequest, { params }: Props) {
  // The MVP has no application login. Enable only when the entire deployment
  // is protected by an authentication layer (e.g. Vercel Deployment Protection).
  if (process.env.RECEIPT_VIEW_ENABLED !== "true") {
    return new NextResponse("証憑閲覧は無効です", { status: 404 });
  }
  const { id } = await params;
  if (!UUID.test(id)) return new NextResponse("Not found", { status: 404 });

  const base = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) return new NextResponse("Storage credentials missing", { status: 503 });

  const companyName = process.env.ACCOUNTING_COMPANY_NAME || "akmic合同会社";
  const rows = await sql`
    select r.storage_bucket, r.storage_path
    from accounting.receipts r
    join accounting.companies c on c.id = r.company_id
    where r.id = ${id}::uuid
      and c.name = ${companyName}
      and r.storage_bucket = 'accounting-receipts'
      and r.storage_path is not null
      and exists (
        select 1 from accounting.journal_receipts jr
        where jr.receipt_id = r.id
      )
    limit 1
  `;
  if (!rows.length) return new NextResponse("Not found", { status: 404 });

  const path = String(rows[0].storage_path);
  const bucket = String(rows[0].storage_bucket);
  const objectPath = [bucket, ...path.split("/")].map(encodeURIComponent).join("/");
  const endpoint = `${base}/storage/v1/object/sign/${objectPath}`;
  const authHeaders = key.startsWith("sb_secret_")
    ? { apikey: key }
    : { apikey: key, Authorization: `Bearer ${key}` };
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { ...authHeaders, "content-type": "application/json" },
    body: JSON.stringify({ expiresIn: 60 }),
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) return new NextResponse("署名付きURLを作成できませんでした", { status: 502 });
  const result = await response.json() as { signedURL?: string; signedUrl?: string };
  const signed = result.signedURL ?? result.signedUrl;
  if (!signed) return new NextResponse("署名付きURLがありません", { status: 502 });
  // Storage REST responds with /object/sign/... whereas storage-js
  // builds a URL relative to the /storage/v1 base.
  const signedPath = signed.startsWith("/object/sign/")
    ? `/storage/v1${signed}`
    : signed;
  const url = new URL(signedPath, base);
  if (url.origin !== new URL(base).origin ||
      !url.pathname.startsWith("/storage/v1/object/sign/")) {
    return new NextResponse("Invalid Storage URL", { status: 502 });
  }
  const redirect = NextResponse.redirect(url, 302);
  redirect.headers.set("Cache-Control", "no-store, private");
  redirect.headers.set("Referrer-Policy", "no-referrer");
  return redirect;
}
