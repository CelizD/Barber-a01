import { readBoundedText, RequestBodyError } from "@/lib/security/bounded-body";
import { recordLoginFailure, walletIssueRateKey } from "@/lib/auth/rate-limit";
import {
  WalletAdmissionError,
  WalletGuardUnavailableError,
} from "@/modules/loyalty/google-wallet-guard";
import { googleTransportRequested } from "@/modules/loyalty/google-wallet-config";
import { requireWalletRecoveryAllowed } from "@/modules/loyalty/google-wallet-recovery";
import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/db";
import { scopeSchema, GrowthError, member } from "@/modules/loyalty/growth";
import { loyaltyFeatureEnabled } from "@/modules/loyalty/analytics";
import { issueAppleWallet } from "@/modules/loyalty/apple-wallet";
import { issueGoogleWallet, revokeGoogleWallet } from "@/modules/loyalty/google-wallet";
export const runtime = "nodejs";
const MAX_BODY_BYTES = 4096;
const MAX_GOOGLE_ISSUES = 12;

function walletError(error: string, status: number, retryAfter?: number) {
  return NextResponse.json(
    { error },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}),
      },
    },
  );
}

async function walletBody(req: Request): Promise<{ data: unknown } | { error: NextResponse }> {
  try {
    return { data: JSON.parse(await readBoundedText(req, MAX_BODY_BYTES)) as unknown };
  } catch (e) {
    return {
      error: walletError(
        e instanceof RequestBodyError ? e.message : "Datos inválidos",
        e instanceof RequestBodyError ? e.status : 400,
      ),
    };
  }
}

export async function POST(req: Request) {
  if (!hasSameRequestOrigin(req)) return walletError("Origen no permitido", 403);
  const a = await requireRole(["CLIENT"]);
  if ("error" in a) {
    a.error.headers.set("Cache-Control", "no-store");
    return a.error;
  }
  if (a.session.impersonatedByAdminId) return walletError("Permisos insuficientes", 403);
  const body = await walletBody(req);
  if ("error" in body) return body.error;
  const p = scopeSchema.extend({ provider: z.enum(["apple", "google"]) }).safeParse(body.data);
  if (!p.success) return walletError("Datos inválidos", 400);
  try {
    await member(db, a.session, p.data);
    if (!(await loyaltyFeatureEnabled(p.data.tenantId, "loyalty_wallet")))
      return walletError("Tarjetas digitales no disponibles en este plan", 403);
    if (p.data.provider === "google") {
      if (!googleTransportRequested())
        return walletError("Google Wallet todavía no está configurado", 503);
      await requireWalletRecoveryAllowed();
      // Reserve before expensive provider/signing work, across all tenants and
      // sessions of this account. Concurrent requests share the atomic DB bucket.
      const reservation = await recordLoginFailure(
        walletIssueRateKey(a.session.sub),
        MAX_GOOGLE_ISSUES,
      );
      if (reservation.failedCount > MAX_GOOGLE_ISSUES) {
        const retryAfter = Math.max(
          1,
          Math.ceil(((reservation.lockedUntil?.getTime() ?? Date.now()) - Date.now()) / 1000),
        );
        return walletError("Demasiadas solicitudes; intenta más tarde", 429, retryAfter);
      }
      return NextResponse.json(
        { url: await issueGoogleWallet(a.session, p.data) },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    return new NextResponse(new Uint8Array(await issueAppleWallet(a.session, p.data)), {
      headers: {
        "Content-Type": "application/vnd.apple.pkpass",
        "Content-Disposition": 'attachment; filename="BARBERTHEUS.pkpass"',
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof WalletAdmissionError) return walletError(e.message, 429, e.retryAfter);
    if (e instanceof WalletGuardUnavailableError) return walletError(e.message, 503, e.retryAfter);
    return walletError(
      e instanceof GrowthError ? e.message : "Proveedor Wallet no disponible",
      503,
    );
  }
}

// Client-requested revocation is local/durable, not a claim of remote completion.
export async function DELETE(req: Request) {
  if (!hasSameRequestOrigin(req)) return walletError("Origen no permitido", 403);
  const a = await requireRole(["CLIENT"]);
  if ("error" in a) {
    a.error.headers.set("Cache-Control", "no-store");
    return a.error;
  }
  if (a.session.impersonatedByAdminId) return walletError("Permisos insuficientes", 403);
  const body = await walletBody(req);
  if ("error" in body) return body.error;
  const p = scopeSchema.extend({ provider: z.literal("google") }).safeParse(body.data);
  if (!p.success) return walletError("Datos inválidos", 400);
  try {
    await revokeGoogleWallet(a.session, p.data);
    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return walletError("No se pudo registrar la solicitud", 503);
  }
}
