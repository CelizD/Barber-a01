import { reportInternalFailure } from "@/lib/observability/internal";
import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { appointments, clients, clientEmailVerifications as proof, clientHistoryClaims as claims, tenants, users } from "@/db/schema";
import { getJwtSecretString, type SessionPayload } from "@/lib/auth/jwt";

export class IdentityError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
const normalize = (value: string) => value.trim().toLowerCase();
const digest = (id: string, email: string, nonce: string, code: string) =>
  createHmac("sha256", getJwtSecretString()).update(JSON.stringify(["client-email-v1", id, email, nonce, code])).digest("hex");
function actor(session: SessionPayload) {
  if (session.role !== "CLIENT" || session.impersonatedByAdminId) throw new IdentityError("Permisos insuficientes", 403);
  return session.sub;
}

export async function isClientEmailVerified(session: SessionPayload) {
  const id = actor(session);
  const [row] = await db.select({ id: users.id }).from(users)
    .innerJoin(proof, and(eq(proof.userId, users.id), eq(proof.email, users.email)))
    .where(and(eq(users.id, id), eq(users.email, normalize(session.email)), eq(users.role, "CLIENT"),
      eq(users.isActive, true), isNotNull(proof.verifiedAt))).limit(1);
  return !!row;
}

export async function sendClientCode(session: SessionPayload) {
  const id = actor(session);
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (process.env.NOTIFICATIONS_MODE !== "live" || !apiKey) throw new IdentityError("Verificación por correo no disponible", 503);
  const code = String(randomInt(0, 100_000_000)).padStart(8, "0");
  const nonce = randomUUID();
  const challenge = await db.transaction(async tx => {
    const [user] = await tx.select().from(users).where(eq(users.id, id)).for("update");
    if (!user || !user.isActive || user.role !== "CLIENT" || user.email !== normalize(session.email)) throw new IdentityError("Sesión no vigente", 403);
    const [old] = await tx.select().from(proof).where(eq(proof.userId, id));
    if (old?.email === user.email && old.verifiedAt) return null;
    const now = new Date();
    if (old && now.getTime() - old.sentAt.getTime() < 60_000) throw new IdentityError("Espera un minuto antes de solicitar otro código", 429);
    const value = { userId: id, email: user.email, nonce, codeHash: digest(id, user.email, nonce, code),
      sentAt: now, expiresAt: new Date(now.getTime() + 600_000), failedAttempts: 0, verifiedAt: null };
    await tx.insert(proof).values(value).onConflictDoUpdate({ target: proof.userId, set: value });
    return user.email;
  });
  if (!challenge) return { verified: true };
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST", redirect: "error", headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.RESEND_FROM_EMAIL || "Vorantheus Barber <no-reply@vorantheus.com>",
        to: [challenge], subject: "Verifica tu correo de BARBERTHEUS",
        text: "Tu código es " + code + ". Caduca en 10 minutos. Si no lo solicitaste, ignora este mensaje." }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("Email delivery failed");
  } catch {
    reportInternalFailure("RESEND_REQUEST_FAILED");
    await db.update(proof).set({ codeHash: null }).where(and(eq(proof.userId, id), eq(proof.nonce, nonce)));
    throw new IdentityError("No se pudo enviar el código; intenta más tarde", 503);
  }
  return { verified: false };
}

export async function verifyClientCode(session: SessionPayload, code: string) {
  const id = actor(session);
  const result = await db.transaction(async tx => {
    const [user] = await tx.select().from(users).where(eq(users.id, id)).for("update");
    if (!user || !user.isActive || user.role !== "CLIENT" || user.email !== normalize(session.email)) return false;
    const [row] = await tx.select().from(proof).where(eq(proof.userId, id));
    if (!row || row.email !== user.email || !row.codeHash || row.verifiedAt ||
        row.failedAttempts >= 5 || row.expiresAt.getTime() <= Date.now()) return false;
    const expected = Buffer.from(row.codeHash, "hex");
    const actual = Buffer.from(digest(id, user.email, row.nonce, code), "hex");
    if (actual.length !== expected.length || !timingSafeEqual(expected, actual)) {
      await tx.update(proof).set({ failedAttempts: row.failedAttempts + 1,
        ...(row.failedAttempts === 4 ? { codeHash: null } : {}) }).where(eq(proof.userId, id));
      return false;
    }
    await tx.update(proof).set({ verifiedAt: new Date(), codeHash: null }).where(eq(proof.userId, id));
    return true;
  });
  if (!result) throw new IdentityError("Código inválido, agotado o vencido; solicita uno nuevo");
  return { verified: true };
}

// A booking token AND verified CRM email are necessary to request a claim; neither alone grants history.
export async function requestClientHistory(session: SessionPayload, slug: string, token: string) {
  const id = actor(session);
  if (!(await isClientEmailVerified(session))) throw new IdentityError("Verifica primero tu correo", 403);
  const [row] = await db.select({ clientId: clients.id, tenantId: clients.tenantId }).from(appointments)
    .innerJoin(tenants, and(eq(tenants.id, appointments.tenantId), eq(tenants.status, "ACTIVE")))
    .innerJoin(clients, and(eq(clients.id, appointments.clientId), eq(clients.tenantId, appointments.tenantId)))
    .where(and(eq(tenants.slug, slug), eq(appointments.manageToken, token),
      sql`lower(trim(${clients.email})) = ${normalize(session.email)}`)).limit(1);
  if (row) await db.insert(claims).values({ ...row, userId: id, email: normalize(session.email) }).onConflictDoNothing();
  // Deliberately identical response for absent/mismatched records.
  return { received: true };
}

export async function listApprovedClientRecords(session: SessionPayload) {
  const id = actor(session);
  return db.select({ id: clients.id, tenantId: clients.tenantId }).from(clients)
    .innerJoin(claims, and(eq(claims.clientId, clients.id), eq(claims.tenantId, clients.tenantId),
      eq(claims.userId, id), eq(claims.status, "APPROVED"), eq(claims.email, normalize(session.email))))
    .innerJoin(proof, and(eq(proof.userId, claims.userId), eq(proof.email, claims.email), isNotNull(proof.verifiedAt)))
    .innerJoin(users, and(eq(users.id, claims.userId), eq(users.email, proof.email), eq(users.role, "CLIENT"), eq(users.isActive, true)))
    .innerJoin(tenants, and(eq(tenants.id, clients.tenantId), eq(tenants.status, "ACTIVE")))
    .where(and(eq(clients.userId, id), sql`lower(trim(${clients.email})) = ${claims.email}`));
}

function owner(session: SessionPayload) {
  if (session.role !== "OWNER" || !session.tenantId || session.impersonatedByAdminId) throw new IdentityError("Permisos insuficientes", 403);
  return session.tenantId;
}
export async function listHistoryClaims(session: SessionPayload) {
  const tenantId = owner(session);
  return db.select({ id: claims.id, email: claims.email, clientName: clients.fullName, requestedAt: claims.requestedAt })
    .from(claims).innerJoin(clients, and(eq(clients.id, claims.clientId), eq(clients.tenantId, claims.tenantId)))
    .where(and(eq(claims.tenantId, tenantId), eq(claims.status, "PENDING"))).limit(50);
}
export async function reviewHistoryClaim(session: SessionPayload, claimId: string, decision: "APPROVE" | "REJECT", identityChecked: boolean) {
  const tenantId = owner(session);
  if (decision === "APPROVE" && !identityChecked) throw new IdentityError("Confirma la identidad por un canal independiente");
  await db.transaction(async tx => {
    const [claim] = await tx.select().from(claims).where(and(eq(claims.id, claimId), eq(claims.tenantId, tenantId))).for("update");
    if (!claim || claim.status !== "PENDING") throw new IdentityError("Solicitud no disponible", 404);
    if (decision === "APPROVE") {
      const [client] = await tx.select().from(clients).where(and(eq(clients.id, claim.clientId), eq(clients.tenantId, tenantId))).for("update");
      const [user] = await tx.select().from(users).where(eq(users.id, claim.userId)).for("update");
      const [verified] = await tx.select().from(proof).where(eq(proof.userId, claim.userId));
      if (!client || normalize(client.email ?? "") !== claim.email || !user?.isActive || user.role !== "CLIENT" ||
          user.email !== claim.email || verified?.email !== claim.email || !verified.verifiedAt)
        throw new IdentityError("La identidad ya no coincide", 409);
      const [existing] = await tx.select({ userId: claims.userId }).from(claims)
        .where(and(eq(claims.clientId, client.id), eq(claims.tenantId, tenantId), eq(claims.status, "APPROVED"))).limit(1);
      if (existing && existing.userId !== claim.userId) throw new IdentityError("Este historial ya tiene una vinculación verificada", 409);
      await tx.update(clients).set({ userId: claim.userId, updatedAt: new Date() })
        .where(and(eq(clients.id, client.id), eq(clients.tenantId, tenantId)));
    }
    await tx.update(claims).set({ status: decision === "APPROVE" ? "APPROVED" : "REJECTED",
      reviewedAt: new Date(), reviewedByUserId: session.sub }).where(eq(claims.id, claim.id));
  });
  return { ok: true };
}
