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

export async function dispatchNotification(msg: NotificationMessage): Promise<void> {
  const mode = process.env.NOTIFICATIONS_MODE ?? "sandbox";
  const status = mode === "live" ? "SENT" : "SENT_SANDBOX";

  await db.insert(notificationLogs).values({
    tenantId: msg.tenantId,
    appointmentId: msg.appointmentId ?? null,
    channel: msg.channel,
    recipient: msg.recipient,
    template: msg.template,
    payloadJson: msg.payload,
    status,
  });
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
}): Promise<void> {
  const payload = {
    tenantName: params.tenantName,
    clientName: params.clientName,
    barberName: params.barberName,
    serviceName: params.serviceName,
    startsAt: params.startsAtIso,
    manageUrl: params.manageUrl,
  };

  await dispatchNotification({
    tenantId: params.tenantId,
    appointmentId: params.appointmentId,
    channel: "WHATSAPP",
    recipient: params.clientPhone,
    template: "booking_confirmed",
    payload,
  });

  if (params.clientEmail) {
    await dispatchNotification({
      tenantId: params.tenantId,
      appointmentId: params.appointmentId,
      channel: "EMAIL",
      recipient: params.clientEmail,
      template: "booking_confirmed",
      payload,
    });
  }
}
