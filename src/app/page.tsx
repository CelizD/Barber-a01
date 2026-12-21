import { PlanFeatureList } from "@/components/brand/PlanComparison";
import { catalogEntitlements } from "@/modules/billing/commercial-catalog";
import { calculateCycleQuote, DEFAULT_TRIAL_DAYS } from "@/modules/billing/pricing";
import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { globalSettings, saasPlans } from "@/db/schema";
import { formatCurrency } from "@/lib/format";
export const dynamic = "force-dynamic";
import { BrandLogo, BrandMark } from "@/components/brand/BarbertheusBrand";
import {
  ArrowRight,
  CalendarClock,
  ShieldCheck,
  Star,
  Users,
  Scissors,
  Building2,
} from "lucide-react";

export default async function HomePage() {
  const [plans, [settings]] = await Promise.all([
    db.select().from(saasPlans).where(eq(saasPlans.signupAvailable, true)).orderBy(asc(saasPlans.priceCents)),
    db.select({ defaultTrialDays: globalSettings.defaultTrialDays }).from(globalSettings).where(eq(globalSettings.id, "default")).limit(1),
  ]);
  const trialDays = settings?.defaultTrialDays ?? DEFAULT_TRIAL_DAYS;
  return (
    <div className="min-h-screen flex flex-col">
      <header className="apple-nav sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-5 sm:px-6 h-14 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5 group">
            <BrandMark />
            <span className="text-[15px] font-semibold tracking-[-0.02em] text-[#f5f5f7]">
              BARBERTHEUS
            </span>
          </Link>

          <nav className="flex items-center gap-2.5">
            <Link
              href="/marketplace"
              className="text-xs sm:text-sm text-[#86868b] hover:text-[#f5f5f7] transition-colors px-2 hidden sm:inline"
            >
              Marketplace
            </Link>
            <Link
              href="/clientes"
              className="btn-ghost px-4 py-1.5 rounded-full text-xs sm:text-sm text-[#e6c88a] border-[#d4b06a]/30"
            >
              Sesión de clientes
            </Link>
            <Link
              href="/login"
              className="btn-apple-white px-4 py-1.5 rounded-full text-xs sm:text-sm flex items-center gap-1.5"
            >
              Barberías
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </nav>
        </div>
      </header>

      <main className="flex-1">
        {/* Centered Apple Keynote Hero */}
        <section className="max-w-5xl mx-auto px-6 pt-20 pb-16 sm:pt-28 sm:pb-24 text-center">
          <BrandLogo className="mx-auto w-56 sm:w-72 h-auto mb-6" priority />
          <h1 className="text-4xl sm:text-6xl md:text-[68px] font-semibold tracking-[-0.04em] leading-[1.04] text-[#f5f5f7] max-w-4xl mx-auto">
            Precisión absoluta en cada silla.
          </h1>
          <p className="mt-6 text-base sm:text-xl text-[#86868b] leading-relaxed max-w-2xl mx-auto font-normal">
            Reservas online 24/7, caja POS, inventario, fidelización y gestión de tu equipo. Todo desde una sola cuenta, con funciones avanzadas según el plan.
          </p>

          <div className="mt-10 flex flex-wrap items-center justify-center gap-3.5">
            <Link
              href="/registro"
              className="btn-apple-white px-7 py-3.5 rounded-full text-sm sm:text-[15px] flex items-center gap-2"
            >
              Empieza {trialDays} días gratis
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href="/clientes"
              className="btn-ghost px-7 py-3.5 rounded-full text-sm sm:text-[15px] border-[#d4b06a]/35 text-[#e6c88a]"
            >
              Soy cliente · Crear cuenta
            </Link>
            <Link
              href="/marketplace"
              className="text-sm text-[#86868b] hover:text-[#f5f5f7] px-3 py-2 transition-colors"
            >
              Buscar barberías cerca →
            </Link>
          </div>

          {/* Hairline-separated Spec Strip (no cards) */}
          <div className="mt-16 border-y border-white/[0.1] grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-white/[0.1] max-w-4xl mx-auto">
            <div className="px-6 py-6 text-left">
              <p className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em] text-[#f5f5f7] tabular-nums">
                24/7
              </p>
              <p className="text-xs text-[#86868b] mt-1">Reservas online sin login</p>
            </div>
            <div className="px-6 py-6 text-left">
              <p className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em] text-[#d4b06a] tabular-nums">
                POS
              </p>
              <p className="text-xs text-[#86868b] mt-1">Cobros e inventario</p>
            </div>
            <div className="px-6 py-6 text-left">
              <p className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em] text-[#f5f5f7] tabular-nums">
                Wallet
              </p>
              <p className="text-xs text-[#86868b] mt-1">Fidelización digital</p>
            </div>
            <div className="px-6 py-6 text-left">
              <p className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em] text-[#f5f5f7] tabular-nums">
                2FA
              </p>
              <p className="text-xs text-[#86868b] mt-1">Seguridad TOTP para Staff</p>
            </div>
          </div>
        </section>

        {/* Editorial Hairline Feature List (no cards) */}
        <section className="py-16 sm:py-24">
          <div className="max-w-5xl mx-auto px-6">
            <div className="max-w-2xl mb-12">
              <p className="text-xs font-medium uppercase tracking-[0.2em] text-[#d4b06a] mb-3">
                Arquitectura integral
              </p>
              <h2 className="text-3xl sm:text-5xl font-semibold tracking-[-0.035em] leading-[1.08] text-[#f5f5f7]">
                Todo tu negocio en un solo sistema.
              </h2>
              <p className="text-sm sm:text-base text-[#86868b] mt-3 leading-relaxed">
                Cuatro roles aislados por barbería con agenda, caja POS, nómina, inventario,
                fidelización, recibos CFDI y control multi-sucursal.
              </p>
            </div>

            <div className="border-y border-white/[0.1] divide-y divide-white/[0.1]">
              <article className="py-7 grid grid-cols-1 md:grid-cols-12 gap-4 md:gap-8 items-start">
                <div className="md:col-span-5 flex items-center gap-3">
                  <CalendarClock className="h-4 w-4 text-[#d4b06a] shrink-0" />
                  <h3 className="text-base sm:text-lg font-semibold tracking-[-0.02em] text-[#f5f5f7]">
                    Agenda 24/7 sin doble reserva
                  </h3>
                </div>
                <p className="md:col-span-7 text-sm text-[#86868b] leading-relaxed">
                  Disponibilidad en tiempo real por barbero y servicio, bloqueos de horario,
                  reprogramación autoservicio y protección transaccional en PostgreSQL.
                </p>
              </article>

              <article className="py-7 grid grid-cols-1 md:grid-cols-12 gap-4 md:gap-8 items-start">
                <div className="md:col-span-5 flex items-center gap-3">
                  <Users className="h-4 w-4 text-[#d4b06a] shrink-0" />
                  <h3 className="text-base sm:text-lg font-semibold tracking-[-0.02em] text-[#f5f5f7]">
                    CRM, Puntos y Reactivación
                  </h3>
                </div>
                <p className="md:col-span-7 text-sm text-[#86868b] leading-relaxed">
                  Reconocimiento automático de clientes recurrentes, programa de puntos, promociones
                  de horas valle y campañas directas por Email y WhatsApp.
                </p>
              </article>

              <article className="py-7 grid grid-cols-1 md:grid-cols-12 gap-4 md:gap-8 items-start">
                <div className="md:col-span-5 flex items-center gap-3">
                  <Star className="h-4 w-4 text-[#d4b06a] shrink-0" />
                  <h3 className="text-base sm:text-lg font-semibold tracking-[-0.02em] text-[#f5f5f7]">
                    Calificaciones, Ranking y Reportes
                  </h3>
                </div>
                <p className="md:col-span-7 text-sm text-[#86868b] leading-relaxed">
                  Reseñas verificadas con moderación, ranking por periodo, ventas día/semana/mes,
                  tasa de no-shows y servicios más vendidos.
                </p>
              </article>

              <article className="py-7 grid grid-cols-1 md:grid-cols-12 gap-4 md:gap-8 items-start">
                <div className="md:col-span-5 flex items-center gap-3">
                  <Scissors className="h-4 w-4 text-[#d4b06a] shrink-0" />
                  <h3 className="text-base sm:text-lg font-semibold tracking-[-0.02em] text-[#f5f5f7]">
                    Caja POS, Nómina e Inventario
                  </h3>
                </div>
                <p className="md:col-span-7 text-sm text-[#86868b] leading-relaxed">
                  Cobro desde cita con efectivo, tarjeta o enlace, propinas digitales, cierre de
                  caja, comisiones automáticas y descuento de stock con alertas.
                </p>
              </article>

              <article className="py-7 grid grid-cols-1 md:grid-cols-12 gap-4 md:gap-8 items-start">
                <div className="md:col-span-5 flex items-center gap-3">
                  <Building2 className="h-4 w-4 text-[#d4b06a] shrink-0" />
                  <h3 className="text-base sm:text-lg font-semibold tracking-[-0.02em] text-[#f5f5f7]">
                    Multi-Tenant y Multi-Sucursal
                  </h3>
                </div>
                <p className="md:col-span-7 text-sm text-[#86868b] leading-relaxed">
                  Aislamiento por barbería con URL pública propia, planes y facturación SaaS,
                  métricas globales MRR/GMV y límites de sucursales por plan.
                </p>
              </article>

              <article className="py-7 grid grid-cols-1 md:grid-cols-12 gap-4 md:gap-8 items-start">
                <div className="md:col-span-5 flex items-center gap-3">
                  <ShieldCheck className="h-4 w-4 text-[#d4b06a] shrink-0" />
                  <h3 className="text-base sm:text-lg font-semibold tracking-[-0.02em] text-[#f5f5f7]">
                    Seguridad JWT, 2FA y Portal Staff
                  </h3>
                </div>
                <p className="md:col-span-7 text-sm text-[#86868b] leading-relaxed">
                  Sesiones HttpOnly revocables, RBAC estricto, 2FA TOTP para Super Admin, subdominio
                  Staff aislado y cifrado AES-256-GCM.
                </p>
              </article>
            </div>
          </div>
        </section>
        <section id="planes" className="max-w-6xl mx-auto px-6 py-16">
          <h2 className="text-3xl sm:text-5xl font-semibold tracking-tight">Planes para tu barbería</h2>
          <p className="mt-3 text-[#a19d94]">Precios en pesos mexicanos. Compara las funciones y límites de cada plan, con opciones de pago mensual, semestral y anual.</p>
          <div className="mt-8 grid gap-4 md:grid-cols-3">
            {plans.map(plan => (
              <article key={plan.id} className="surface-card rounded-xl p-6 flex flex-col">
                <h3 className="text-xl font-semibold">{plan.name}</h3>
                <p className="my-4 text-3xl font-semibold text-[#d4b06a]">{formatCurrency(plan.priceCents, plan.currency)} <span className="text-sm text-[#a19d94]">{plan.currency} / mes</span></p>
                <p className="text-sm">Hasta {plan.maxBarbers} barberos · {plan.maxBranches} {plan.maxBranches === 1 ? "sucursal" : "sucursales"}</p>
                {plan.maxReceptionists !== null && <p className="text-sm">Hasta {plan.maxReceptionists} cuentas de recepción</p>}
                {plan.photoStorageGb !== null && <p className="mt-1 text-xs text-[#a19d94]">{plan.photoStorageGb} GB de almacenamiento de fotos</p>}
                <div className="my-4 rounded-lg border border-white/10 p-3 text-xs text-[#a19d94] space-y-1">
                  <p>Semestral: {formatCurrency(calculateCycleQuote(plan.priceCents, "SEMIANNUAL").billedTotalCents, plan.currency)} total</p>
                  <p>Anual: {formatCurrency(calculateCycleQuote(plan.priceCents, "ANNUAL").billedTotalCents, plan.currency)} total</p>
                </div>
                <div className="mb-5"><PlanFeatureList entitlements={catalogEntitlements(plan)} /></div>
                <Link href={`/registro?plan=${encodeURIComponent(plan.code)}`} className="mt-auto btn-apple-white text-center rounded-full px-4 py-3 text-sm">Elegir {plan.name}</Link>
              </article>
            ))}
          </div>
          <p className="text-xs text-[#a19d94] mt-5">La cuota incluye fotos subidas a perfiles de barberos y portafolio; las imágenes externas no cuentan. Pro y Enterprise ofrecen los mismos módulos avanzados, con mayor capacidad de equipo, sucursales y fotos en Enterprise. Los pagos en línea requieren configurar una cuenta de cobro habilitada.</p>
        </section>
      </main>

      <footer className="border-t border-white/[0.08] py-10">
        <div className="max-w-6xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#86868b]">
          <span>© {new Date().getFullYear()} Vorantheus Barber SaaS.</span>
          <div className="flex items-center gap-6">
            <Link href="/b/vorantheus-club" className="hover:text-[#f5f5f7] transition-colors">
              Vorantheus Grooming Club
            </Link>
            <Link href="/b/obsidian-cuts" className="hover:text-[#f5f5f7] transition-colors">
              Obsidian Cuts Studio
            </Link>
            <Link href="/login" className="hover:text-[#f5f5f7] transition-colors">
              Acceso SaaS
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
