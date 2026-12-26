import { escapeEmailHtml, safeEmailSubject } from "./email-safety";
import { reportInternalFailure } from "@/lib/observability/internal";
import { db } from "@/db";
import { notificationLogs, type NotificationChannel } from "@/db/schema";

export interface NotificationMessage {
  tenantId: string;
  appointmentId?: string | null;
  channel: NotificationChannel;
  recipient: string;
  template: string;
  payload: Record<string, unknown>;
}

function renderPlainText(template: string, payload: Record<string, unknown>): string {
  const clientName = String(payload.clientName ?? "Cliente");
  const tenantName = String(payload.tenantName ?? "Vorantheus Barber");
  const serviceName = String(payload.serviceName ?? "tu servicio");
  const barberName = String(payload.barberName ?? "tu barbero");
  const startsAt = payload.startsAt ? String(payload.startsAt) : "";
  const manageUrl = payload.manageUrl ? String(payload.manageUrl) : "";

  if (template === "booking_reminder_24h") {
    return `Hola ${clientName}, te recordamos tu cita en ${tenantName} (${serviceName} con ${barberName}) el ${startsAt}. Gestiona tu cita aquí: ${manageUrl}`;
  }
  if (template === "booking_pending") {
    const deposit = payload.depositAmount ? ` del anticipo de ${String(payload.depositAmount)}` : "";
    const condition = deposit
      ? `Se confirmará cuando se registre el pago${deposit}; la barbería te indicará cómo pagarlo.`
      : "La barbería debe confirmarla.";
    return `Hola ${clientName}, apartamos tu cita en ${tenantName} (${serviceName} con ${barberName}) para ${startsAt}, pero aún está pendiente. ${condition} Gestiona tu cita aquí: ${manageUrl}`;
  }
  if (template === "booking_confirmed") {
    return `Hola ${clientName}, tu cita en ${tenantName} (${serviceName} con ${barberName}) está confirmada para ${startsAt}. Gestiona o reprograma aquí: ${manageUrl}`;
  }
  return String(payload.message ?? `Mensaje de ${tenantName}`);
}

async function sendViaResend(recipient: string, template: string, payload: Record<string, unknown>) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL ?? "Vorantheus Barber <no-reply@vorantheus.com>";
  if (!apiKey) {
    throw new Error("RESEND_API_KEY no configurado");
  }

  const subject =
    template === "booking_reminder_24h"
      ? `Recordatorio de tu cita en ${String(payload.tenantName ?? "Vorantheus Barber")}`
      : template === "booking_confirmed"
        ? `Cita confirmada en ${String(payload.tenantName ?? "Vorantheus Barber")}`
        : template === "booking_pending"
          ? `Cita pendiente en ${String(payload.tenantName ?? "Vorantheus Barber")}`
        : String(payload.campaignName ?? "Novedades de tu barbería");

  const text = renderPlainText(template, payload);
  const html = `<div style="font-family:sans-serif;background:#09090b;color:#f4f1ea;padding:24px;border-radius:8px"><h2 style="color:#c9a45c;margin:0 0 12px">${escapeEmailHtml(subject)}</h2><p style="line-height:1.6">${escapeEmailHtml(text)}</p></div>`;

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from, to: [recipient], subject: safeEmailSubject(subject), text, html }),
  });

  if (!res.ok) {
    throw new Error(`Resend HTTP ${res.status}`);
  }
}

async function sendViaWhatsAppCloud(
  recipient: string,
  template: string,
  payload: Record<string, unknown>,
) {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) {
    throw new Error("WHATSAPP_ACCESS_TOKEN o WHATSAPP_PHONE_NUMBER_ID no configurado");
  }

  const normalizedTo = recipient.replace(/[^\d]/g, "");
  const body = renderPlainText(template, payload);

  const res = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: normalizedTo,
      type: "text",
      text: { body },
    }),
  });

  if (!res.ok) {
    throw new Error(`WhatsApp Cloud HTTP ${res.status}`);
  }
}

export async function dispatchNotification(msg: NotificationMessage): Promise<"SENT" | "SENT_SANDBOX" | "FAILED"> {
  const mode = process.env.NOTIFICATIONS_MODE ?? "sandbox";
  let status: "SENT" | "SENT_SANDBOX" | "FAILED" = "SENT_SANDBOX";
  let errorDetail: string | undefined;

  if (mode === "live") {
    try {
      if (msg.channel === "EMAIL") {
        await sendViaResend(msg.recipient, msg.template, msg.payload);
      } else {
        await sendViaWhatsAppCloud(msg.recipient, msg.template, msg.payload);
      }
      status = "SENT";
    } catch {
      status = "FAILED";
      errorDetail = "NOTIFICATION_PROVIDER_FAILED";
      reportInternalFailure("NOTIFICATION_PROVIDER_FAILED");
      if (msg.channel === "EMAIL") reportInternalFailure("RESEND_REQUEST_FAILED");
    }
  }

  await db.insert(notificationLogs).values({
    tenantId: msg.tenantId,
    appointmentId: msg.appointmentId ?? null,
    channel: msg.channel,
    recipient: msg.recipient,
    template: msg.template,
    payloadJson: errorDetail ? { ...msg.payload, error: errorDetail } : msg.payload,
    status,
  });
  return status;
}

export async function sendBookingConfirmationNotifications(params: {
  tenantId: string;
  tenantName: string;
  appointmentId: string;
  clientName: string;
  clientPhone: string;
  clientEmail?: string | null;
  barberName: string;
  serviceName: string;
  startsAtIso: string;
  manageUrl: string;
  /** True while the appointment is not confirmed yet (e.g. unpaid deposit). */
  pending?: boolean;
  depositAmount?: string | null;
}): Promise<void> {
  const template = params.pending ? "booking_pending" : "booking_confirmed";
  const payload = {
    tenantName: params.tenantName,
    clientName: params.clientName,
    barberName: params.barberName,
    serviceName: params.serviceName,
    startsAt: params.startsAtIso,
    manageUrl: params.manageUrl,
    ...(params.depositAmount ? { depositAmount: params.depositAmount } : {}),
  };

  await dispatchNotification({
    tenantId: params.tenantId,
    appointmentId: params.appointmentId,
    channel: "WHATSAPP",
    recipient: params.clientPhone,
    template,
    payload,
  });

  if (params.clientEmail) {
    await dispatchNotification({
      tenantId: params.tenantId,
      appointmentId: params.appointmentId,
      channel: "EMAIL",
      recipient: params.clientEmail,
      template,
      payload,
    });
  }
}
