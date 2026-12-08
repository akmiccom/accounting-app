import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { createClient } from "@supabase/supabase-js";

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
  // The private bucket supports authenticated download with the sb_secret_ key.
  // Avoid createSignedUrl here: it returns Invalid Compact JWS for opaque keys
  // on this Storage endpoint. The deployment must remain access-protected.
  const client = createClient(base, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await client.storage.from(bucket).download(path);
  if (error || !data) {
    console.error("Receipt Storage download failed", {
      receiptId: id, code: error?.name ?? "no_data", message: error?.message ?? "No data",
    });
    return new NextResponse("証憑ファイルを取得できませんでした", { status: 502 });
  }

  // This API is only reachable inside the protected accounting application;
  // never expose the Supabase secret key or a permanent public Storage URL.
  const content = await data.arrayBuffer();
  if (content.byteLength > 20 * 1024 * 1024) {
    return new NextResponse("証憑ファイルが大きすぎます", { status: 413 });
  }
  const isPdf = path.toLowerCase().endsWith(".pdf");
  const mime = isPdf ? "application/pdf" : data.type || "application/octet-stream";
  return new NextResponse(content, {
    status: 200,
    headers: {
      "Content-Type": mime,
      "Content-Disposition": `inline; filename="${isPdf ? "receipt.pdf" : "receipt"}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}
