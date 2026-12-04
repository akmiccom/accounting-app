import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Props = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Log only known safe diagnostic fields from Storage errors. Never log raw
// responses, credentials, tokens, signed URLs, or document contents.
async function storageFailureCode(response: Response): Promise<string> {
  const payload = await response.json().catch(() => null) as
    | { code?: unknown; error?: unknown; statusCode?: unknown; message?: unknown }
    | null;
  const candidate = payload?.code ?? payload?.error ?? payload?.statusCode ?? "unknown";
  if (typeof candidate === "number") return String(candidate);
  if (typeof candidate !== "string") return "unknown";
  return /^[a-zA-Z0-9_ -]{1,80}$/.test(candidate) ? candidate : "redacted";
}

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
  // This accounting database and its private Storage bucket must be in the
  // same Supabase project. Fail early rather than requesting another project.
  let storageHost: string;
  try {
    storageHost = new URL(base).hostname;
  } catch {
    return new NextResponse("Storage URLの設定が不正です", { status: 503 });
  }
  if (storageHost !== "ammkeymttjfmtembpcnt.supabase.co") {
    console.error("Receipt Storage project mismatch", { expectedProject: "ammkeymttjfmtembpcnt" });
    return new NextResponse("Storageの接続先設定が会計DBと一致しません", { status: 503 });
  }

  const companyName = process.env.ACCOUNTING_COMPANY_NAME || "akmic合同会社";
  const rows = await sql`
    select r.storage_bucket, r.storage_path, r.mime_type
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
  // Signed URLs are convenient but the Storage sign endpoint can fail even
  // when authenticated object downloads are working. Keep private assets
  // viewable through an authenticated server-side proxy without exposing credentials.
  let response: Response | null = null;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({ expiresIn: 60 }),
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    console.error("Receipt Storage sign request failed", {
      kind: error instanceof Error ? error.name : "unknown",
    });
  }

  if (response?.ok) {
    const result = await response.json().catch(() => null) as {
      signedURL?: string; signedUrl?: string;
    } | null;
    const signed = result?.signedURL ?? result?.signedUrl;
    if (signed) {
      // Storage REST returns /object/sign/... whereas storage-js
      // builds a URL relative to the /storage/v1 base.
      const signedPath = signed.startsWith("/object/sign/")
        ? `/storage/v1${signed}`
        : signed;
      const url = new URL(signedPath, base);
      if (url.origin === new URL(base).origin &&
          url.pathname.startsWith("/storage/v1/object/sign/")) {
        const redirect = NextResponse.redirect(url, 302);
        redirect.headers.set("Cache-Control", "no-store, private");
        redirect.headers.set("Referrer-Policy", "no-referrer");
        return redirect;
      }
    }
    console.error("Receipt Storage sign response missing a valid URL", {
      status: response.status,
    });
  } else if (response) {
    // Avoid printing response bodies: they may contain sensitive diagnostics.
    console.error("Receipt Storage sign request rejected", {
      status: response.status,
      code: await storageFailureCode(response),
      projectMatches: new URL(base).hostname === "ammkeymttjfmtembpcnt.supabase.co",
      keyType: key.startsWith("sb_secret_") ? "secret" : key.split(".").length === 3 ? "jwt" : "unknown",
    });
  }

  // Fallback: the FY2025 migration already verifies private Storage reads using
  // this authenticated endpoint. Proxy only known receipts and safe file types.
  const mime = String(rows[0].mime_type ?? "").toLowerCase().split(";")[0].trim();
  if (!["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(mime)) {
    console.error("Receipt Storage unsupported MIME type");
    return new NextResponse("表示できない証憑形式です", { status: 415 });
  }

  let file: Response;
  try {
    file = await fetch(`${base}/storage/v1/object/authenticated/${objectPath}`, {
      headers: authHeaders,
      cache: "no-store",
      signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    console.error("Receipt Storage download failed", {
      kind: error instanceof Error ? error.name : "unknown",
    });
    return new NextResponse("証憑を取得できませんでした", { status: 502 });
  }
  if (!file.ok || !file.body) {
    console.error("Receipt Storage download rejected", {
      status: file.status,
      code: await storageFailureCode(file),
    });
    // storageFailureCode already consumed the error body; canceling a locked
    // stream causes ERR_INVALID_STATE in Node.js.
    return new NextResponse("証憑を取得できませんでした", { status: 502 });
  }

  return new NextResponse(file.body, {
    status: 200,
    headers: {
      "Content-Type": mime,
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
