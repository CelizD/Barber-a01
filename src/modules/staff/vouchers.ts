import { randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import QRCode from "qrcode";
import { db } from "@/db";
import {
  saasVoucherRedemptions,
  saasVouchers,
  type VoucherType,
} from "@/db/schema";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateVoucherCode(prefix = "VOR"): string {
  const bytes = randomBytes(8);
  let body = "";
  for (let i = 0; i < bytes.length; i += 1) {
    body += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  const cleanPrefix = prefix
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 8) || "VOR";
  return `${cleanPrefix}-${body.slice(0, 4)}-${body.slice(4, 8)}`;
}

export async function createSaasVouchersBatch(params: {
  quantity: number;
  prefix?: string;
  campaignName?: string | null;
  type: VoucherType;
  freeMonths?: number;
  discountPercent?: number;
  fixedCreditCents?: number;
  planCode?: string | null;
  targetTenantId?: string | null;
  maxRedemptions?: number;
  maxPerTenant?: number;
  expiresAt?: Date | null;
  recipientLabel?: string | null;
  createdByUserId: string;
}) {
  const qty = Math.min(200, Math.max(1, Math.floor(params.quantity)));
  const rowsToInsert = [];

  for (let i = 0; i < qty; i += 1) {
    rowsToInsert.push({
      code: generateVoucherCode(params.prefix),
      campaignName: params.campaignName?.trim() || null,
      type: params.type,
      freeMonths: params.type === "FREE_MONTHS" ? Math.max(1, params.freeMonths ?? 1) : 0,
      discountPercent:
        params.type === "PERCENT_DISCOUNT"
          ? Math.min(100, Math.max(1, params.discountPercent ?? 50))
          : 0,
      fixedCreditCents:
        params.type === "FIXED_CREDIT" ? Math.max(100, params.fixedCreditCents ?? 50000) : 0,
      planCode: params.planCode?.trim() || null,
      targetTenantId: params.targetTenantId || null,
      maxRedemptions: Math.max(1, params.maxRedemptions ?? 1),
      maxPerTenant: Math.max(1, params.maxPerTenant ?? 1),
      expiresAt: params.expiresAt ?? null,
      recipientLabel: params.recipientLabel?.trim() || null,
      createdByUserId: params.createdByUserId,
    });
  }

  return db.insert(saasVouchers).values(rowsToInsert).returning();
}

export async function validateSaasVoucher(params: {
  code: string;
  planCode?: string | null;
  tenantId?: string | null;
}) {
  const normalized = params.code.trim().toUpperCase();
  const [voucher] = await db
    .select()
    .from(saasVouchers)
    .where(eq(saasVouchers.code, normalized))
    .limit(1);

  if (!voucher) {
    return { valid: false as const, error: "Código o tarjeta de regalo no encontrado." };
  }
  if (!voucher.isActive) {
    return { valid: false as const, error: "Este código ya fue desactivado." };
  }
  if (voucher.expiresAt && voucher.expiresAt.getTime() < Date.now()) {
    return { valid: false as const, error: "Este código ha expirado." };
  }
  if (voucher.redemptionsCount >= voucher.maxRedemptions) {
    return { valid: false as const, error: "Este código ya alcanzó el límite de canjes." };
  }
  if (voucher.planCode && params.planCode && voucher.planCode !== params.planCode) {
    return {
      valid: false as const,
      error: `Este código aplica únicamente para el plan ${voucher.planCode.toUpperCase()}.`,
    };
  }
  if (voucher.targetTenantId && params.tenantId && voucher.targetTenantId !== params.tenantId) {
    return {
      valid: false as const,
      error: "Este cupón es exclusivo para otra barbería.",
    };
  }

  if (params.tenantId) {
    const existing = await db
      .select({ id: saasVoucherRedemptions.id })
      .from(saasVoucherRedemptions)
      .where(
        and(
          eq(saasVoucherRedemptions.voucherId, voucher.id),
          eq(saasVoucherRedemptions.tenantId, params.tenantId),
        ),
      );
    if (existing.length >= voucher.maxPerTenant) {
      return {
        valid: false as const,
        error: "Esta barbería ya alcanzó el límite de uso para este código.",
      };
    }
  }

  return { valid: true as const, voucher };
}

export async function buildVoucherQrDataUrl(code: string, signupBaseUrl?: string): Promise<string> {
  const base = signupBaseUrl || "https://barberia.vorantheus.com";
  const url = `${base.replace(/\/$/, "")}/registro?voucher=${encodeURIComponent(code)}`;
  return QRCode.toDataURL(url, {
    margin: 1,
    width: 180,
    color: { dark: "#000000", light: "#ffffff" },
  });
}

export async function listSaasVouchers(limit = 100) {
  return db.select().from(saasVouchers).orderBy(desc(saasVouchers.createdAt)).limit(limit);
}
