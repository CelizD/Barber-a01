"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Calendar, CheckCircle2, Clock, Scissors, Star, UserCheck } from "lucide-react";
import { formatCurrency } from "@/lib/format";
import { PublicWaitlistCard } from "./PublicWaitlistCard";
import { PublicPortfolioGallery } from "./PublicPortfolioGallery";
import type { PortfolioItemView } from "@/modules/portfolio/service";

interface PublicService {
  id: string;
  name: string;
  description: string | null;
  category: string;
  durationMinutes: number;
  priceCents: number;
}

interface PublicBarber {
  id: string;
  displayName: string;
  specialty: string;
  bio: string | null;
  avatarUrl?: string | null;
  averageRating: number;
  reviewsCount: number;
}

interface Slot {
  startsAt: string;
  endsAt: string;
  label: string;
}

interface Props {
  tenant: {
    slug: string;
    name: string;
    currency: string;
    locale: string;
    depositRequired: boolean;
    depositPercent: number;
    publicRankingsEnabled: boolean;
  };
  services: PublicService[];
  barbers: PublicBarber[];
  portfolioItems?: PortfolioItemView[];
  initialContact?: { name: string; phone: string; email: string };
  initialDate?: string;
  minimumDate?: string;
}

function getDefaultDateYmd(initialDate?: string): string {
  const tomorrow = initialDate ? new Date(initialDate + "T00:00:00Z") : new Date(Date.now() + 24 * 60 * 60 * 1000);
  // If Sunday (0), advance to Monday
  if (tomorrow.getUTCDay() === 0) {
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  }
  return tomorrow.toISOString().slice(0, 10);
}

export function PublicBookingFlow({ tenant, services, barbers, portfolioItems = [], initialContact, initialDate, minimumDate }: Props) {
  const [selectedServiceId, setSelectedServiceId] = useState<string>(services[0]?.id ?? "");
  const [selectedBarberId, setSelectedBarberId] = useState<string>(barbers[0]?.id ?? "");
  const [selectedDate, setSelectedDate] = useState<string>(getDefaultDateYmd(initialDate));
  const [slots, setSlots] = useState<Slot[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState<Slot | null>(null);

  const [clientName, setClientName] = useState(initialContact?.name ?? "");
  const [clientPhone, setClientPhone] = useState(initialContact?.phone ?? "");
  const [clientEmail, setClientEmail] = useState(initialContact?.email ?? "");
  const [notes, setNotes] = useState("");
  const [voucherCode, setVoucherCode] = useState("");
  const [voucherPreview, setVoucherPreview] = useState<{
    code: string;
    title: string;
    type: string;
    discountCents: number;
    remainingCredits: number;
  } | null>(null);
  const [voucherError, setVoucherError] = useState<string | null>(null);
  const [validatingVoucher, setValidatingVoucher] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<{
    barberName: string;
    serviceName: string;
    startsAt: string;
    priceCents: number;
    depositCents: number;
    recognizedReturningClient: boolean;
    manageUrl: string;
    folio: string;
    qrDataUrl: string;
  } | null>(null);
  const [copiedFolio, setCopiedFolio] = useState(false);

  const selectedService = services.find((s) => s.id === selectedServiceId);

  useEffect(() => {
    if (!selectedBarberId || !selectedServiceId || !selectedDate) return;
    let cancelled = false;
    setLoadingSlots(true);
    setSelectedSlot(null);
    setError(null);

    fetch(
      `/api/public/${tenant.slug}/availability?barberId=${encodeURIComponent(selectedBarberId)}&serviceId=${encodeURIComponent(selectedServiceId)}&date=${encodeURIComponent(selectedDate)}`,
    )
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled) {
          setSlots(Array.isArray(data.slots) ? data.slots : []);
        }
      })
      .catch(() => {
        if (!cancelled) setSlots([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingSlots(false);
      });

    return () => {
      cancelled = true;
    };
  }, [tenant.slug, selectedBarberId, selectedServiceId, selectedDate]);

  async function handleValidateVoucher() {
    if (!voucherCode.trim() || !selectedService) return;
    setValidatingVoucher(true);
    setVoucherError(null);
    setVoucherPreview(null);
    try {
      const res = await fetch(`/api/public/${tenant.slug}/giftcards/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: voucherCode.trim(),
          targetAmountCents: selectedService.priceCents,
          serviceId: selectedService.id,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setVoucherError(data.error ?? "Código no válido");
        return;
      }
      setVoucherPreview(data.validation);
    } catch {
      setVoucherError("No se pudo validar el código");
    } finally {
      setValidatingVoucher(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedSlot || !selectedBarberId || !selectedServiceId) {
      setError("Selecciona un horario disponible antes de confirmar.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/public/${tenant.slug}/bookings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          barberId: selectedBarberId,
          serviceId: selectedServiceId,
          startsAtIso: selectedSlot.startsAt,
          clientName,
          clientPhone,
          clientEmail,
          voucherCode: voucherCode.trim() || undefined,
          notes,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "No se pudo confirmar la cita.");
        return;
      }

      setConfirmation({
        barberName: data.barberName,
        serviceName: data.serviceName,
        startsAt: data.appointment.startsAt,
        priceCents: data.appointment.priceCents,
        depositCents: data.appointment.depositCents,
        recognizedReturningClient: Boolean(data.recognizedReturningClient),
        manageUrl: data.manageUrl,
        folio: data.folio ?? `VB-${String(data.appointment.manageToken ?? "").slice(0, 8).toUpperCase()}`,
        qrDataUrl: data.qrDataUrl ?? "",
      });
    } catch {
      setError("Error de conexión al confirmar la cita.");
    } finally {
      setSubmitting(false);
    }
  }

  if (confirmation) {
    return (
      <section className="border-y border-white/[0.1] py-8 max-w-2xl mx-auto">
        <div className="flex items-center gap-3 text-[#d4b06a] mb-3">
          <CheckCircle2 className="h-5 w-5" />
          <span className="text-xs uppercase tracking-[0.2em] font-semibold">
            Cita confirmada 24/7
          </span>
        </div>
        <h2 className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em] text-[#f5f5f7]">
          Tu lugar está reservado en {tenant.name}
        </h2>
        {confirmation.recognizedReturningClient && (
          <div className="mt-4 flex items-center gap-2 border-y border-[#d4b06a]/30 bg-[#d4b06a]/[0.07] px-4 py-2.5 text-xs text-[#e6c88a]">
            <UserCheck className="h-4 w-4 shrink-0" />
            <span>Te reconocimos automáticamente como cliente registrado. ¡Bienvenido de vuelta!</span>
          </div>
        )}

        {/* Folio + QR Pass */}
        <div className="mt-6 py-6 border-y border-white/[0.1] flex flex-col sm:flex-row items-center gap-6">
          {confirmation.qrDataUrl && (
            <div className="shrink-0 flex flex-col items-center gap-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={confirmation.qrDataUrl}
                alt={`QR de cita ${confirmation.folio}`}
                className="h-40 w-40 rounded-2xl bg-white p-2"
              />
              <a
                href={confirmation.qrDataUrl}
                download={`cita-${confirmation.folio}.png`}
                className="text-[11px] text-[#e6c88a] hover:underline"
              >
                Descargar QR
              </a>
            </div>
          )}

          <div className="flex-1 w-full space-y-3 text-center sm:text-left">
            <div>
              <p className="text-[11px] uppercase tracking-[0.18em] text-[#86868b]">
                Folio de tu cita
              </p>
              <div className="mt-1 flex flex-wrap items-center justify-center sm:justify-start gap-2.5">
                <code className="text-2xl sm:text-3xl font-mono font-semibold tracking-[0.08em] text-[#e6c88a]">
                  {confirmation.folio}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(confirmation.folio);
                    setCopiedFolio(true);
                    setTimeout(() => setCopiedFolio(false), 1800);
                  }}
                  className="btn-ghost px-3 py-1 rounded-full text-xs"
                >
                  {copiedFolio ? "Copiado" : "Copiar folio"}
                </button>
              </div>
            </div>
            <p className="text-xs text-[#86868b] leading-relaxed">
              Muestra este código QR o folio al llegar a la barbería. Al terminar tu corte, usa este
              mismo folio en esta página para calificar a <strong className="text-[#f5f5f7]">{confirmation.barberName}</strong>.
            </p>
          </div>
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-b border-white/[0.1] py-5 text-sm">
          <div>
            <dt className="text-xs text-[#86868b]">Servicio</dt>
            <dd className="font-medium text-[#f5f5f7] mt-0.5">{confirmation.serviceName}</dd>
          </div>
          <div>
            <dt className="text-xs text-[#86868b]">Barbero</dt>
            <dd className="font-medium text-[#f5f5f7] mt-0.5">{confirmation.barberName}</dd>
          </div>
          <div>
            <dt className="text-xs text-[#86868b]">Fecha y hora</dt>
            <dd className="font-medium text-[#f5f5f7] mt-0.5">
              {new Date(confirmation.startsAt).toLocaleString(tenant.locale)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-[#86868b]">Precio</dt>
            <dd className="font-medium text-[#d4b06a] mt-0.5">
              {formatCurrency(confirmation.priceCents, tenant.currency, tenant.locale)}
              {confirmation.depositCents > 0 && (
                <span className="text-xs text-[#86868b] ml-2">
                  (Anticipo: {formatCurrency(confirmation.depositCents, tenant.currency, tenant.locale)})
                </span>
              )}
            </dd>
          </div>
        </dl>

        <div className="mt-6 flex flex-wrap gap-3">
          <Link href={confirmation.manageUrl} className="btn-gold px-5 py-2.5 rounded-full text-sm">
            Ver comprobante / Reprogramar
          </Link>
          <button
            type="button"
            onClick={() => setConfirmation(null)}
            className="btn-ghost px-5 py-2.5 rounded-full text-sm"
          >
            Agendar otra cita
          </button>
        </div>
      </section>
    );
  }

  return (
    <>
      <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-12 gap-8">
      <div className="lg:col-span-7 space-y-8">
        {/* Step 1: Service */}
        <section>
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-serif text-2xl font-semibold">1. Elige tu servicio</h2>
            <span className="text-xs text-[#a19d94]">Duración y tarifa transparente</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {services.map((svc) => {
              const active = svc.id === selectedServiceId;
              return (
                <button
                  key={svc.id}
                  type="button"
                  onClick={() => setSelectedServiceId(svc.id)}
                  className={`text-left rounded-lg p-4 border transition-colors ${
                    active
                      ? "bg-[#c9a45c]/12 border-[#c9a45c]"
                      : "surface-card hover:border-white/20"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-medium text-sm text-[#f4f1ea]">{svc.name}</span>
                    <span className="text-sm font-semibold text-[#c9a45c] shrink-0">
                      {formatCurrency(svc.priceCents, tenant.currency, tenant.locale)}
                    </span>
                  </div>
                  {svc.description && (
                    <p className="text-xs text-[#a19d94] mt-1.5 line-clamp-2">{svc.description}</p>
                  )}
                  <div className="mt-3 flex items-center gap-1.5 text-xs text-[#a19d94]">
                    <Clock className="h-3.5 w-3.5 text-[#c9a45c]" />
                    <span>{svc.durationMinutes} min</span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Step 2: Barber */}
        <section>
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-serif text-2xl font-semibold">2. Selecciona tu barbero</h2>
            {tenant.publicRankingsEnabled && (
              <span className="text-xs text-[#c9a45c]">Calificación verificada por clientes</span>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {barbers.map((barber) => {
              const active = barber.id === selectedBarberId;
              return (
                <button
                  key={barber.id}
                  type="button"
                  onClick={() => setSelectedBarberId(barber.id)}
                  className={`text-left rounded-lg p-4 border transition-colors ${
                    active
                      ? "bg-[#c9a45c]/12 border-[#c9a45c]"
                      : "surface-card hover:border-white/20"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="h-9 w-9 rounded-full overflow-hidden bg-white/[0.06] border border-white/10 flex items-center justify-center text-[#c9a45c] text-xs font-semibold">
                      {barber.avatarUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={barber.avatarUrl}
                          alt={barber.displayName}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        barber.displayName
                          .split(" ")
                          .map((p) => p[0])
                          .join("")
                          .slice(0, 2)
                      )}
                    </span>
                    {tenant.publicRankingsEnabled && barber.reviewsCount > 0 && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-[#dfbe7a]">
                        <Star className="h-3.5 w-3.5 fill-[#c9a45c] text-[#c9a45c]" />
                        {barber.averageRating.toFixed(1)}
                        <span className="text-[#a19d94]">({barber.reviewsCount})</span>
                      </span>
                    )}
                  </div>
                  <p className="mt-3 font-medium text-sm text-[#f4f1ea]">{barber.displayName}</p>
                  <p className="text-xs text-[#a19d94] mt-0.5">{barber.specialty}</p>
                </button>
              );
            })}
          </div>
        </section>

        {/* Step 3: Date & Slots */}
        <section>
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h2 className="font-serif text-2xl font-semibold">3. Fecha y horario en tiempo real</h2>
            <div className="flex items-center gap-2">
              <Calendar className="h-4 w-4 text-[#c9a45c]" />
              <input
                id="booking-date"
                type="date"
                value={selectedDate}
                min={minimumDate ?? new Date().toISOString().slice(0, 10)}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="input-dark rounded-md px-3 py-1.5 text-sm"
              />
            </div>
          </div>

          {loadingSlots ? (
            <p className="text-sm text-[#a19d94] py-4">Consultando disponibilidad en tiempo real...</p>
          ) : slots.length === 0 ? (
            <div className="surface-card rounded-lg p-5 text-sm text-[#a19d94]">
              No hay horarios disponibles para esta fecha (domingo cerrado o agenda completa).
              Prueba otro día.
            </div>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-5 gap-2.5">
              {slots.map((slot) => {
                const active = selectedSlot?.startsAt === slot.startsAt;
                return (
                  <button
                    key={slot.startsAt}
                    type="button"
                    onClick={() => setSelectedSlot(slot)}
                    className={`py-2.5 px-3 rounded-md text-sm font-medium border transition-colors ${
                      active
                        ? "bg-[#c9a45c] text-[#09090b] border-[#c9a45c]"
                        : "bg-[#111115] border-white/10 text-[#f4f1ea] hover:border-[#c9a45c]/60"
                    }`}
                  >
                    {slot.label}
                  </button>
                );
              })}
            </div>
          )}

          {selectedServiceId && (
            <PublicWaitlistCard
              tenantSlug={tenant.slug}
              serviceId={selectedServiceId}
              barberId={selectedBarberId}
              desiredDate={selectedDate}
              defaultOpen={!loadingSlots && slots.length === 0}
            />
          )}
        </section>
      </div>

      {/* Step 4: Client info + Summary */}
      <aside className="lg:col-span-5">
        <div className="surface-card rounded-xl p-6 sticky top-24">
          <div className="flex items-center gap-2 text-[#c9a45c] text-xs uppercase tracking-[0.18em] font-semibold">
            <Scissors className="h-3.5 w-3.5" />
            <span>Reserva sin login</span>
          </div>
          <h3 className="font-serif text-2xl font-semibold mt-1">Tus datos de contacto</h3>
          <p className="text-xs text-[#a19d94] mt-1">
            Si ya nos visitaste, te reconoceremos automáticamente con tu teléfono o correo.
          </p>

          <div className="mt-5 space-y-3.5">
            <div>
              <label htmlFor="client-name" className="block text-xs text-[#a19d94] mb-1">
                Nombre completo *
              </label>
              <input
                id="client-name"
                required
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                placeholder="Ej. Carlos Mendoza"
                className="input-dark w-full rounded-md px-3.5 py-2.5 text-sm"
              />
            </div>

            <div>
              <label htmlFor="client-phone" className="block text-xs text-[#a19d94] mb-1">
                Teléfono / WhatsApp *
              </label>
              <input
                id="client-phone"
                required
                value={clientPhone}
                onChange={(e) => setClientPhone(e.target.value)}
                placeholder="+52 55 1122 3344"
                className="input-dark w-full rounded-md px-3.5 py-2.5 text-sm"
              />
            </div>

            <div>
              <label htmlFor="client-email" className="block text-xs text-[#a19d94] mb-1">
                Correo electrónico (opcional para recordatorio)
              </label>
              <input
                id="client-email"
                type="email"
                value={clientEmail}
                onChange={(e) => setClientEmail(e.target.value)}
                placeholder="tu@correo.com"
                className="input-dark w-full rounded-md px-3.5 py-2.5 text-sm"
              />
            </div>

            <div>
              <label htmlFor="client-notes" className="block text-xs text-[#a19d94] mb-1">
                Notas o preferencia para tu barbero
              </label>
              <textarea
                id="client-notes"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Ej. Fade bajo, acabado mate..."
                className="input-dark w-full rounded-md px-3.5 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="client-voucher" className="block text-xs text-[#a19d94] mb-1">
                Gift Card o Paquete Prepagado (opcional)
              </label>
              <div className="flex gap-2">
                <input
                  id="client-voucher"
                  value={voucherCode}
                  onChange={(e) => {
                    setVoucherCode(e.target.value.toUpperCase());
                    setVoucherPreview(null);
                    setVoucherError(null);
                  }}
                  placeholder="GFT-XXXX-XXXX / PKG-XXXX-XXXX"
                  className="input-dark flex-1 rounded-md px-3 py-2 text-xs font-mono uppercase"
                />
                <button
                  type="button"
                  onClick={handleValidateVoucher}
                  disabled={validatingVoucher || !voucherCode.trim() || !selectedService}
                  className="btn-ghost px-3 py-2 rounded-md text-xs font-medium"
                >
                  {validatingVoucher ? "..." : "Aplicar"}
                </button>
              </div>
              {voucherError && <p className="mt-1 text-[11px] text-red-300">{voucherError}</p>}
              {voucherPreview && (
                <p className="mt-1 text-[11px] text-emerald-300">
                  ✓ {voucherPreview.title} aplicado (-
                  {formatCurrency(voucherPreview.discountCents, tenant.currency, tenant.locale)})
                </p>
              )}
            </div>
          </div>

          {selectedService && (
            <div className="mt-5 pt-4 border-t border-white/[0.08] space-y-1.5 text-sm">
              <div className="flex justify-between">
                <span className="text-[#a19d94]">{selectedService.name}</span>
                <span className="font-semibold text-[#f4f1ea]">
                  {formatCurrency(selectedService.priceCents, tenant.currency, tenant.locale)}
                </span>
              </div>
              {voucherPreview && (
                <>
                  <div className="flex justify-between text-xs text-emerald-300">
                    <span>Código {voucherPreview.code}</span>
                    <span>
                      -{formatCurrency(voucherPreview.discountCents, tenant.currency, tenant.locale)}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm font-semibold text-[#dfbe7a] pt-1 border-t border-white/[0.06]">
                    <span>Total a pagar</span>
                    <span>
                      {formatCurrency(
                        Math.max(0, selectedService.priceCents - voucherPreview.discountCents),
                        tenant.currency,
                        tenant.locale,
                      )}
                    </span>
                  </div>
                </>
              )}
              {tenant.depositRequired &&
                Math.max(0, selectedService.priceCents - (voucherPreview?.discountCents ?? 0)) > 0 && (
                  <div className="flex justify-between text-xs text-[#dfbe7a]">
                    <span>Anticipo requerido ({tenant.depositPercent}%)</span>
                    <span>
                      {formatCurrency(
                        Math.round(
                          (Math.max(
                            0,
                            selectedService.priceCents - (voucherPreview?.discountCents ?? 0),
                          ) *
                            tenant.depositPercent) /
                            100,
                        ),
                        tenant.currency,
                        tenant.locale,
                      )}
                    </span>
                  </div>
                )}
            </div>
          )}

          {error && (
            <div className="mt-4 rounded-md bg-red-500/10 border border-red-500/30 px-3.5 py-2.5 text-xs text-red-300">
              {error}
            </div>
          )}

          <button
            id="confirm-booking-btn"
            type="submit"
            disabled={submitting || !selectedSlot}
            className="btn-gold w-full mt-5 py-3 rounded-md text-sm"
          >
            {submitting
              ? "Confirmando reserva..."
              : selectedSlot
                ? `Confirmar cita a las ${selectedSlot.label}`
                : "Selecciona un horario"}
          </button>
        </div>
      </aside>
      </form>

      {portfolioItems.length > 0 && (
        <PublicPortfolioGallery
          items={portfolioItems}
          onSelectStyle={(barberId, serviceId) => {
            setSelectedBarberId(barberId);
            if (serviceId && services.some((s) => s.id === serviceId)) {
              setSelectedServiceId(serviceId);
            }
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
        />
      )}
    </>
  );
}
