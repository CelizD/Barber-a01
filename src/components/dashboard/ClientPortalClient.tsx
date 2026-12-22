"use client";

import { useSupportLiveResource } from "@/hooks/useSupportLiveResource";
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  Bell,
  BellRing,
  Calendar,
  Check,
  Crown,
  Heart,
  MapPin,
  QrCode,
  Star,
  Store,
  Tag,
} from "lucide-react";
import { formatCurrency } from "@/lib/format";
import { useDashboardMobileNav } from "./DashboardShell";
import { LoyaltyGrowthWallet } from "./LoyaltyGrowthWallet";
import { LoyaltyPreferences } from "./LoyaltyPreferences";
import { tierNames } from "@/modules/loyalty/types";
import type { LoyaltyWallet } from "@/modules/loyalty/service";
import type { ClientNotificationItem, FollowedShopItem } from "@/modules/client-portal/service";

export interface ClientAppointmentCard {
  id: string;
  tenantSlug: string;
  tenantName: string;
  currency: string;
  locale: string;
  startsAt: string;
  status: string;
  priceCents: number;
  manageToken: string;
  reviewToken: string;
  folio: string;
  qrDataUrl: string;
  barberName: string;
  serviceName: string;
  rating: number | null;
}

export interface ClientActiveOfferItem {
  id: string;
  tenantSlug: string;
  tenantName: string;
  name: string;
  discountPercent: number;
  startHour: string;
  endHour: string;
}

interface Props {
  userName: string;
  appointments: ClientAppointmentCard[];
  initialFollowedShops: FollowedShopItem[];
  initialNotifications: ClientNotificationItem[];
  activeOffers: ClientActiveOfferItem[];
  initialWallets: LoyaltyWallet[];
  activeMembership: {
    planName: string;
    cutsRemaining: number;
    currentPeriodEnd: string;
  } | null;
}

type ClientTab = "citas" | "ofertas" | "seguidas" | "beneficios";

export function ClientPortalClient({
  userName,
  appointments,
  initialFollowedShops,
  initialNotifications,
  activeOffers,
  initialWallets,
  activeMembership,
}: Props) {
  const [tab, setTab] = useState<ClientTab>("citas");
  const { setMobileNav,sessionScope } = useDashboardMobileNav();
  const [followedShops, setFollowedShops] = useState<FollowedShopItem[]>(initialFollowedShops);
  const liveNotifications=useSupportLiveResource<{scope:string;notifications:ClientNotificationItem[];unreadCount:number}>(sessionScope?"/api/client/notifications":null,10000,false,sessionScope);
  const notifications=liveNotifications.status==="unauthorized"?[]:(liveNotifications.data?.notifications??initialNotifications);
  const [notificationBusy,setNotificationBusy]=useState(false);
  const [notificationError,setNotificationError]=useState(false);
  const [expandedQrId, setExpandedQrId] = useState<string | null>(null);

  const [wallets, setWallets] = useState(initialWallets);
  const [walletFeedback, setWalletFeedback] = useState("");
  const [enrolling, setEnrolling] = useState(false);
  const [rewardCode, setRewardCode] = useState<{
    clientId: string;
    token: string;
    qrDataUrl: string;
    expiresAt: string;
  } | null>(null);
  const [codeBusy, setCodeBusy] = useState(false);
  async function generateRewardCode(w: LoyaltyWallet, rewardId: string) {
    setCodeBusy(true);
    setWalletFeedback("");
    setRewardCode(null);
    try {
      const res = await fetch("/api/client/loyalty/code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId: w.tenantId, clientId: w.clientId, rewardId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setWalletFeedback(data.error ?? "No fue posible generar código");
        return;
      }
      setRewardCode({ ...data, clientId: w.clientId });
    } catch {
      setWalletFeedback("Error de conexión");
    } finally {
      setCodeBusy(false);
    }
  }
  async function enroll(w: LoyaltyWallet) {
    setEnrolling(true);
    setWalletFeedback("");
    try {
      const r = await fetch("/api/client/loyalty", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId: w.tenantId, clientId: w.clientId, accepted: true }),
      });
      if (!r.ok) {
        setWalletFeedback((await r.json()).error ?? "No fue posible inscribirse");
        return;
      }
      const updated = await fetch("/api/client/loyalty");
      if (updated.ok) setWallets((await updated.json()).wallets);
      setWalletFeedback("Inscripción confirmada.");
    } catch {
      setWalletFeedback("No fue posible conectar. Puedes reintentar.");
    } finally {
      setEnrolling(false);
    }
  }
  const unreadCount = liveNotifications.data?.unreadCount??notifications.filter((n) => !n.isRead).length;
  const upcoming = appointments.filter(
    (a) => a.status === "CONFIRMED" || a.status === "PENDING" || a.status === "IN_PROGRESS",
  );
  const history = appointments.filter(
    (a) => a.status === "COMPLETED" || a.status === "CANCELLED" || a.status === "NO_SHOW",
  );

  useEffect(() => {
    setMobileNav({
      activeId: tab,
      onSelect: (id) => {
        if (["citas", "ofertas", "seguidas", "beneficios"].includes(id)) setTab(id as ClientTab);
      },
      groups: [
        {
          title: "Mi Cuenta de Cliente",
          items: [
            {
              id: "citas",
              label: `Mis Citas (${appointments.length})`,
              icon: <Calendar className="h-4 w-4" />,
            },
            {
              id: "ofertas",
              label: unreadCount > 0 ? `Ofertas y Avisos (${unreadCount})` : "Ofertas y Avisos",
              icon: <BellRing className="h-4 w-4" />,
            },
            {
              id: "seguidas",
              label: `Barberías seguidas (${followedShops.length})`,
              icon: <Heart className="h-4 w-4" />,
            },
            { id: "beneficios", label: "Puntos y Club VIP", icon: <Crown className="h-4 w-4" /> },
          ],
        },
      ],
    });
    return () => setMobileNav(null);
  }, [tab, unreadCount, followedShops.length, appointments.length, setMobileNav]);

  async function handleUnfollow(tenantId: string) {
    const res = await fetch("/api/client/follows", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId }),
    });
    if (res.ok) {
      setFollowedShops((prev) => prev.filter((s) => s.tenantId !== tenantId));
    }
  }

  async function handleMarkAllRead() {
    const ids=notifications.filter(n=>!n.isRead).map(n=>n.id);
    if(notificationBusy||!sessionScope||!ids.length||liveNotifications.status!=="connected")return;
    setNotificationBusy(true);setNotificationError(false);
    try {
      const res=await fetch("/api/client/notifications",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({ids,scope:sessionScope})});
      if(!res.ok)throw Error();
      liveNotifications.refresh();
    }catch{setNotificationError(true);}finally{setNotificationBusy(false);}
  }

  return (
    <div className="space-y-8">
      {/* Header + Quick Marketplace CTA */}
      <div className="flex flex-wrap items-end justify-between gap-4 pb-5 border-b border-white/[0.09]">
        <div>
          <p className="text-[11px] uppercase tracking-[0.2em] text-[#d4b06a] font-medium">
            Portal Exclusivo de Clientes
          </p>
          <h2 className="text-xl sm:text-2xl font-semibold tracking-[-0.03em] text-[#f5f5f7] mt-1">
            Hola, {userName}
          </h2>
          <p className="text-xs text-[#86868b] mt-1">
            Consulta tus folios y QR, califica a tus barberos y revisa ofertas de tus barberías
            favoritas.
          </p>
        </div>

        <Link
          href="/marketplace"
          className="btn-apple-white px-5 py-2.5 rounded-full text-xs inline-flex items-center gap-1.5"
        >
          <MapPin className="h-3.5 w-3.5" />
          Explorar barberías cerca
          <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      {/* Hairline KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 border-y border-white/[0.09] divide-y lg:divide-y-0 lg:divide-x divide-white/[0.09]">
        <div className="py-4 lg:px-5 first:lg:pl-0">
          <p className="text-xs text-[#86868b]">Próximas citas</p>
          <p className="text-2xl font-semibold text-[#f5f5f7] tabular-nums mt-1">
            {upcoming.length}
          </p>
        </div>
        <div className="py-4 lg:px-5">
          <p className="text-xs text-[#86868b]">Barberías seguidas</p>
          <p className="text-2xl font-semibold text-[#d4b06a] tabular-nums mt-1">
            {followedShops.length}
          </p>
        </div>
        <div className="py-4 lg:px-5">
          <p className="text-xs text-[#86868b]">Notificaciones nuevas</p>
          <p className="text-2xl font-semibold text-[#f5f5f7] tabular-nums mt-1">{unreadCount}</p>
        </div>
        <div className="py-4 lg:px-5 last:lg:pr-0">
          <p className="text-xs text-[#86868b]">Tarjetas de fidelidad</p>
          <p className="text-2xl font-semibold text-[#e6c88a] tabular-nums mt-1">
            {wallets.filter((w) => w.enrolled).length}
          </p>
        </div>
      </div>

      {/* TAB 1: MIS CITAS */}
      {tab === "citas" && (
        <div className="space-y-8">
          <section className="space-y-3">
            <h2 className="text-base font-semibold text-[#f5f5f7] flex items-center gap-2">
              <Calendar className="h-4 w-4 text-[#d4b06a]" />
              Próximas citas ({upcoming.length})
            </h2>
            {upcoming.length === 0 ? (
              <div className="py-8 border-y border-white/[0.09] text-sm text-[#86868b] flex flex-wrap items-center justify-between gap-4">
                <span>
                  No hay citas próximas vinculadas a tu cuenta. Para recuperar un historial previo,
                  consulta con tu barbería.
                </span>
                <Link href="/marketplace" className="btn-gold px-4 py-2 rounded-full text-xs">
                  Reservar en una barbería
                </Link>
              </div>
            ) : (
              <div className="divide-y divide-white/[0.09] border-y border-white/[0.09]">
                {upcoming.map((a) => {
                  const showQr = expandedQrId === a.id;
                  return (
                    <div key={a.id} className="py-5 space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-mono font-semibold text-[#e6c88a] bg-[#d4b06a]/10 border border-[#d4b06a]/30 px-2.5 py-0.5 rounded-full">
                              Folio {a.folio}
                            </span>
                            <span className="text-xs text-[#86868b]">{a.tenantName}</span>
                          </div>
                          <p className="text-base font-semibold text-[#f5f5f7] mt-1.5">
                            {a.serviceName} con {a.barberName}
                          </p>
                          <p className="text-xs text-[#86868b] mt-0.5">
                            {new Date(a.startsAt).toLocaleString(a.locale)} ·{" "}
                            {formatCurrency(a.priceCents, a.currency, a.locale)}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setExpandedQrId(showQr ? null : a.id)}
                            className="btn-ghost px-3.5 py-1.5 rounded-full text-xs inline-flex items-center gap-1.5"
                          >
                            <QrCode className="h-3.5 w-3.5 text-[#d4b06a]" />
                            {showQr ? "Ocultar QR" : "Ver QR"}
                          </button>
                          <Link
                            href={`/b/${a.tenantSlug}/booking/${a.manageToken}`}
                            className="btn-apple-white px-4 py-1.5 rounded-full text-xs"
                          >
                            Gestionar cita
                          </Link>
                        </div>
                      </div>

                      {showQr && a.qrDataUrl && (
                        <div className="pt-4 border-t border-white/[0.08] flex flex-col sm:flex-row items-center gap-5">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={a.qrDataUrl}
                            alt={`QR ${a.folio}`}
                            className="h-36 w-36 rounded-2xl bg-white p-2"
                          />
                          <div className="text-xs text-[#86868b] space-y-1.5">
                            <p className="text-sm font-mono font-semibold text-[#e6c88a]">
                              {a.folio}
                            </p>
                            <p>Presenta este código QR en recepción al llegar a {a.tenantName}.</p>
                            <a
                              href={a.qrDataUrl}
                              download={`cita-${a.folio}.png`}
                              className="inline-block text-[#e6c88a] hover:underline pt-1"
                            >
                              Descargar imagen QR
                            </a>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="space-y-3">
            <h2 className="text-base font-semibold text-[#f5f5f7] flex items-center gap-2">
              <Star className="h-4 w-4 text-[#d4b06a]" />
              Historial y calificaciones ({history.length})
            </h2>
            {history.length === 0 ? (
              <p className="py-6 border-y border-white/[0.09] text-xs text-[#86868b]">
                Aquí aparecerán tus cortes completados para que puedas calificar a tu barbero.
              </p>
            ) : (
              <div className="divide-y divide-white/[0.09] border-y border-white/[0.09]">
                {history.map((a) => (
                  <div
                    key={a.id}
                    className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div>
                      <div className="flex items-center gap-2 text-xs text-[#86868b]">
                        <span className="font-mono text-[#e6c88a]">{a.folio}</span>
                        <span>·</span>
                        <span>{a.tenantName}</span>
                      </div>
                      <p className="text-sm font-medium text-[#f5f5f7] mt-0.5">
                        {a.serviceName} con {a.barberName}
                      </p>
                      <p className="text-xs text-[#86868b] mt-0.5">
                        {new Date(a.startsAt).toLocaleString(a.locale)} · {a.status}
                      </p>
                    </div>
                    <div>
                      {a.rating ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#e6c88a]">
                          <Star className="h-3.5 w-3.5 fill-[#d4b06a] text-[#d4b06a]" />
                          Calificaste {a.rating}/5
                        </span>
                      ) : a.status === "COMPLETED" ? (
                        <Link
                          href={`/b/${a.tenantSlug}/review/${a.reviewToken}`}
                          className="btn-gold px-4 py-1.5 rounded-full text-xs"
                        >
                          Calificar a {a.barberName}
                        </Link>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: OFERTAS Y NOTIFICACIONES */}
      {tab === "ofertas" && (
        <div className="space-y-8">
          {activeOffers.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-base font-semibold text-[#f5f5f7] flex items-center gap-2">
                <Tag className="h-4 w-4 text-[#d4b06a]" />
                Ofertas vigentes de barberías que sigues ({activeOffers.length})
              </h2>
              <div className="divide-y divide-white/[0.09] border-y border-white/[0.09]">
                {activeOffers.map((offer) => (
                  <div
                    key={offer.id}
                    className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-[#e6c88a] bg-[#d4b06a]/15 border border-[#d4b06a]/35 px-2.5 py-0.5 rounded-full">
                          -{offer.discountPercent}% OFF
                        </span>
                        <span className="text-xs text-[#86868b]">{offer.tenantName}</span>
                      </div>
                      <p className="text-sm font-medium text-[#f5f5f7] mt-1">{offer.name}</p>
                      <p className="text-xs text-[#86868b]">
                        Válido de {offer.startHour} a {offer.endHour}
                      </p>
                    </div>
                    <Link
                      href={`/b/${offer.tenantSlug}`}
                      className="btn-apple-white px-4 py-1.5 rounded-full text-xs shrink-0"
                    >
                      Aprovechar oferta
                    </Link>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-[#f5f5f7] flex items-center gap-2">
                <Bell className="h-4 w-4 text-[#d4b06a]" />
                Notificaciones ({notifications.length})
              </h2>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  disabled={notificationBusy||liveNotifications.status!=="connected"}
                  className="btn-ghost px-3 py-1 rounded-full text-xs inline-flex items-center gap-1"
                >
                  <Check className="h-3.5 w-3.5" />
                  Marcar visibles leídas
                </button>
              )}
            </div>

            {liveNotifications.status==="retrying" && <p role="status" className="text-xs text-[#b6b6bf]">Reconectando avisos…</p>}
            {notificationError && <p role="alert" className="text-xs text-red-300">No se confirmó la lectura. Reintenta.</p>}
            {notifications.length === 0 ? (
              <p className="py-8 border-y border-white/[0.09] text-xs text-[#86868b]">
                Aún no tienes notificaciones. Sigue a tus barberías favoritas para recibir alertas
                de promociones y ofertas.
              </p>
            ) : (
              <div className="divide-y divide-white/[0.09] border-y border-white/[0.09]">
                {notifications.map((n) => (
                  <div
                    key={n.id}
                    className={`py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      n.isRead ? "opacity-75" : ""
                    }`}
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        {!n.isRead && <span className="h-2 w-2 rounded-full bg-[#d4b06a]" />}
                        <span className="text-[11px] uppercase tracking-[0.14em] text-[#d4b06a]">
                          {n.category}
                        </span>
                        {n.tenantName && (
                          <span className="text-xs text-[#86868b]">· {n.tenantName}</span>
                        )}
                      </div>
                      <p className="text-sm font-medium text-[#f5f5f7] mt-1">{n.title}</p>
                      <p className="text-xs text-[#86868b] mt-0.5">{n.body}</p>
                    </div>
                    {n.actionUrl && /^\/(?![\/\\])/.test(n.actionUrl) && !/[\u0000-\u001f\u007f\\]/.test(n.actionUrl) && (
                      <Link
                        href={n.actionUrl}
                        className="btn-ghost px-3.5 py-1.5 rounded-full text-xs shrink-0"
                      >
                        Abrir
                      </Link>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 3: BARBERÍAS SEGUIDAS */}
      {tab === "seguidas" && (
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-[#f5f5f7] flex items-center gap-2">
            <Store className="h-4 w-4 text-[#d4b06a]" />
            Barberías que sigues ({followedShops.length})
          </h2>
          {followedShops.length === 0 ? (
            <div className="py-8 border-y border-white/[0.09] text-sm text-[#86868b] flex flex-wrap items-center justify-between gap-4">
              <span>Todavía no sigues ninguna barbería.</span>
              <Link href="/marketplace" className="btn-apple-white px-4 py-2 rounded-full text-xs">
                Ir al Marketplace
              </Link>
            </div>
          ) : (
            <div className="divide-y divide-white/[0.09] border-y border-white/[0.09]">
              {followedShops.map((shop) => (
                <div
                  key={shop.tenantId}
                  className="py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-semibold text-[#f5f5f7]">{shop.name}</h3>
                      {shop.activePromosCount > 0 && (
                        <span className="text-[11px] px-2 py-0.5 rounded-full border border-[#d4b06a]/35 bg-[#d4b06a]/10 text-[#e6c88a]">
                          {shop.activePromosCount} oferta(s) activa(s)
                        </span>
                      )}
                    </div>
                    {shop.address && (
                      <p className="text-xs text-[#86868b] mt-0.5 flex items-center gap-1">
                        <MapPin className="h-3 w-3 text-[#d4b06a]" />
                        {shop.address}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Link
                      href={`/b/${shop.slug}`}
                      className="btn-apple-white px-4 py-1.5 rounded-full text-xs"
                    >
                      Reservar / Calificar
                    </Link>
                    <button
                      type="button"
                      onClick={() => handleUnfollow(shop.tenantId)}
                      className="btn-ghost px-3.5 py-1.5 rounded-full text-xs text-[#86868b]"
                    >
                      Dejar de seguir
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 4: BENEFICIOS */}
      {tab === "beneficios" && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-8 border-y border-white/[0.09] py-6">
          <div className="space-y-4">
            <h2 className="text-base font-semibold">Mis tarjetas de puntos</h2>
            {walletFeedback && (
              <p role="status" className="text-xs text-[#e6c88a]">
                {walletFeedback}
              </p>
            )}
            {!wallets.length && (
              <p className="text-sm text-[#86868b]">
                Vincula tu perfil verificado con una barbería para consultar sus beneficios.
              </p>
            )}
            {wallets.map((w) => (
              <article
                key={w.clientId}
                className="rounded-xl border border-[#c9a45c]/30 bg-[#c9a45c]/5 p-4 space-y-3"
              >
                <p className="text-sm font-semibold">
                  {w.shopName} · {tierNames[w.tier]}
                </p>
                <p className="text-3xl font-semibold text-[#e6c88a] tabular-nums">
                  {Math.max(0, w.balance)} pts
                </p>
                {w.balance < 0 && (
                  <p className="text-xs text-[#a19d94]">
                    Ajuste pendiente por devolución: {Math.abs(w.balance)} pts.
                  </p>
                )}
                {w.program?.isActive && (
                  <p className="text-xs">
                    {w.program.points} puntos{" "}
                    {w.program.mode === "VISIT"
                      ? "por cita pagada"
                      : `por cada ${formatCurrency(w.program.spendStepCents, w.currency, "es-MX")} de cobro elegible`}
                    . Los reembolsos ajustan los puntos de forma proporcional.{" "}
                    {w.program.expiryDays
                      ? `Los puntos nuevos vencen después de ${w.program.expiryDays} días.`
                      : "Los puntos nuevos no caducan."}
                  </p>
                )}
                {w.program?.isActive && !w.enrolled && (
                  <button
                    type="button"
                    disabled={enrolling}
                    className="btn-gold rounded px-3 py-2 text-sm"
                    onClick={() => enroll(w)}
                  >
                    Acepto las reglas y me inscribo
                  </button>
                )}
                {w.enrolled && (
                  <p className="text-xs text-[#a19d94]">
                    {w.program?.isActive ? "Programa activo" : "Acumulación pausada"}
                  </p>
                )}
                {w.enrolled && (
                  <>
                    {w.expiringPoints > 0 && (
                      <p className="rounded-lg border border-[#c9a45c]/40 p-2 text-sm text-[#dfbe7a]">
                        {w.expiringPoints} puntos vencen en los próximos {w.expiryNoticeDays} días.
                      </p>
                    )}
                    {w.notices
                      .filter((n) => n.kind !== "EXPIRY")
                      .map((n) => (
                        <p key={n.id} className="text-sm rounded border border-white/10 p-2">
                          {n.kind === "BIRTHDAY"
                            ? `¡Feliz cumpleaños! Recibiste ${n.points} puntos.`
                            : "¡Te esperamos de nuevo en tu barbería!"}
                        </p>
                      ))}
                    <LoyaltyGrowthWallet tenantId={w.tenantId} clientId={w.clientId} />
                    <LoyaltyPreferences
                      wallet={w}
                      onSaved={async () => {
                        const r = await fetch("/api/client/loyalty");
                        if (r.ok) setWallets((await r.json()).wallets);
                      }}
                    />
                  </>
                )}
                {w.rewards.length > 0 && (
                  <details>
                    <summary className="cursor-pointer text-sm">Recompensas</summary>
                    <ul className="mt-2 space-y-2">
                      {w.rewards.map((r) => (
                        <li
                          key={r.id}
                          className="flex flex-wrap items-center justify-between gap-2 text-xs"
                        >
                          <span>
                            {r.name} · {r.discountPercent}% · {tierNames[r.minTier]}
                          </span>
                          <span>{r.pointsRequired} pts</span>
                          {w.enrolled &&
                            w.program?.isActive &&
                            w.balance >= r.pointsRequired &&
                            w.tier >= r.minTier && (
                              <button
                                type="button"
                                disabled={codeBusy}
                                className="btn-gold rounded px-2 py-1"
                                onClick={() => generateRewardCode(w, r.id)}
                              >
                                Generar QR para caja
                              </button>
                            )}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {rewardCode?.clientId === w.clientId && (
                  <div className="space-y-2 rounded-lg border border-white/10 p-3">
                    <p className="text-sm">
                      Presenta este código en caja. Vence a las{" "}
                      {new Date(rewardCode.expiresAt).toLocaleTimeString("es-MX")}.
                    </p>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      alt="QR de canje de recompensa"
                      src={rewardCode.qrDataUrl}
                      width={240}
                      height={240}
                      className="rounded bg-white max-w-full"
                    />
                    <code className="block break-all text-xs select-all">{rewardCode.token}</code>
                    <button
                      type="button"
                      className="btn-ghost rounded px-2 py-1 text-xs"
                      onClick={() => setRewardCode(null)}
                    >
                      Ocultar código
                    </button>
                  </div>
                )}
                {w.history.length > 0 && (
                  <details>
                    <summary className="cursor-pointer text-sm">Últimos movimientos</summary>
                    <ul className="mt-2 space-y-2">
                      {w.history.map((h) => (
                        <li key={h.id} className="flex justify-between gap-2 text-xs">
                          <span>
                            {h.reason}
                            <span className="block text-[#86868b]">
                              {new Date(h.createdAt).toLocaleDateString("es-MX")}
                            </span>
                          </span>
                          <span>
                            {h.pointsDelta > 0 ? "+" : ""}
                            {h.pointsDelta}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </article>
            ))}
          </div>
          <div className="space-y-2 md:border-l md:border-white/[0.09] md:pl-8">
            <p className="text-xs text-[#86868b] flex items-center gap-1.5">
              <Crown className="h-4 w-4 text-[#d4b06a]" />
              Membresía Club VIP
            </p>
            {activeMembership ? (
              <>
                <p className="text-xl font-semibold text-[#f5f5f7]">{activeMembership.planName}</p>
                <p className="text-xs text-[#e6c88a]">
                  {activeMembership.cutsRemaining} corte(s) disponibles · vence{" "}
                  {new Date(activeMembership.currentPeriodEnd).toLocaleDateString("es-MX")}
                </p>
              </>
            ) : (
              <p className="text-xs text-[#86868b]">
                Aún no tienes una membresía VIP activa. Pregunta en tu barbería favorita para
                suscribirte.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
