import Link from "next/link";
import {
  ArrowRight,
  CalendarClock,
  ShieldCheck,
  Star,
  Users,
  Scissors,
  Building2,
} from "lucide-react";

export default function HomePage() {
  return (
    <div className="min-h-screen flex flex-col">
      <header className="apple-nav sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-5 sm:px-6 h-14 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5 group">
            <span className="h-8 w-8 rounded-xl bg-white/[0.08] border border-white/[0.12] flex items-center justify-center text-[#d4b06a] transition-transform duration-200 group-hover:scale-105">
              <Scissors className="h-4 w-4" />
            </span>
            <span className="text-[15px] font-semibold tracking-[-0.02em] text-[#f5f5f7]">
              Vorantheus <span className="text-[#86868b] font-normal">Barber</span>
            </span>
          </Link>

          <nav className="flex items-center gap-2.5">
            <Link
              href="/b/vorantheus-club"
              className="btn-ghost px-4 py-1.5 rounded-full text-xs sm:text-sm"
            >
              Demo 24/7
            </Link>
            <Link
              href="/login"
              className="btn-apple-white px-4 py-1.5 rounded-full text-xs sm:text-sm flex items-center gap-1.5"
            >
              Iniciar sesión
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </nav>
        </div>
      </header>

      <main className="flex-1">
        {/* Centered Apple Keynote Hero */}
        <section className="max-w-5xl mx-auto px-6 pt-20 pb-16 sm:pt-28 sm:pb-24 text-center">
          <p className="text-xs font-medium uppercase tracking-[0.2em] text-[#d4b06a] mb-5">
            Vorantheus Barber OS
          </p>
          <h1 className="text-4xl sm:text-6xl md:text-[68px] font-semibold tracking-[-0.04em] leading-[1.04] text-[#f5f5f7] max-w-4xl mx-auto">
            Precisión absoluta en cada silla.
          </h1>
          <p className="mt-6 text-base sm:text-xl text-[#86868b] leading-relaxed max-w-2xl mx-auto font-normal">
            Agenda pública 24/7 sin login, caja POS, nómina automática, CRM inteligente y consola
            multi-sucursal. Diseñado con obsesión por la velocidad y la claridad.
          </p>

          <div className="mt-10 flex flex-wrap items-center justify-center gap-3.5">
            <Link
              href="/b/vorantheus-club"
              className="btn-apple-white px-7 py-3.5 rounded-full text-sm sm:text-[15px] flex items-center gap-2"
            >
              Probar reserva 24/7
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href="/login"
              className="btn-ghost px-7 py-3.5 rounded-full text-sm sm:text-[15px]"
            >
              Entrar a paneles
            </Link>
          </div>

          {/* Crisp Apple Spec Strip */}
          <div className="mt-16 grid grid-cols-2 sm:grid-cols-4 gap-3 max-w-4xl mx-auto">
            <div className="surface-card rounded-2xl px-5 py-5 text-left">
              <p className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em] text-[#f5f5f7] tabular-nums">
                24/7
              </p>
              <p className="text-xs text-[#86868b] mt-1">Reservas online sin fricción</p>
            </div>
            <div className="surface-card rounded-2xl px-5 py-5 text-left">
              <p className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em] text-[#d4b06a] tabular-nums">
                0
              </p>
              <p className="text-xs text-[#86868b] mt-1">Dobles reservas en PostgreSQL</p>
            </div>
            <div className="surface-card rounded-2xl px-5 py-5 text-left">
              <p className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em] text-[#f5f5f7] tabular-nums">
                14+
              </p>
              <p className="text-xs text-[#86868b] mt-1">Módulos operativos nativos</p>
            </div>
            <div className="surface-card rounded-2xl px-5 py-5 text-left">
              <p className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em] text-[#f5f5f7] tabular-nums">
                2FA
              </p>
              <p className="text-xs text-[#86868b] mt-1">Seguridad TOTP y aislamiento</p>
            </div>
          </div>
        </section>

        {/* Feature Bento Grid */}
        <section className="border-t border-white/[0.08] py-20 sm:py-28">
          <div className="max-w-6xl mx-auto px-6">
            <div className="max-w-2xl mb-14">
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

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              <article className="surface-card surface-card-hover rounded-3xl p-7">
                <span className="h-10 w-10 rounded-2xl bg-white/[0.06] border border-white/[0.1] flex items-center justify-center text-[#d4b06a] mb-5">
                  <CalendarClock className="h-5 w-5" />
                </span>
                <h3 className="text-lg font-semibold tracking-[-0.02em] text-[#f5f5f7]">
                  Agenda 24/7 sin doble reserva
                </h3>
                <p className="mt-2.5 text-sm text-[#86868b] leading-relaxed">
                  Disponibilidad en tiempo real por barbero y servicio, bloqueos de horario,
                  reprogramación autoservicio y protección transaccional.
                </p>
              </article>

              <article className="surface-card surface-card-hover rounded-3xl p-7">
                <span className="h-10 w-10 rounded-2xl bg-white/[0.06] border border-white/[0.1] flex items-center justify-center text-[#d4b06a] mb-5">
                  <Users className="h-5 w-5" />
                </span>
                <h3 className="text-lg font-semibold tracking-[-0.02em] text-[#f5f5f7]">
                  CRM, Puntos y Reactivación
                </h3>
                <p className="mt-2.5 text-sm text-[#86868b] leading-relaxed">
                  Reconocimiento automático de clientes recurrentes, programa de puntos, promociones
                  de horas valle y campañas directas.
                </p>
              </article>

              <article className="surface-card surface-card-hover rounded-3xl p-7">
                <span className="h-10 w-10 rounded-2xl bg-white/[0.06] border border-white/[0.1] flex items-center justify-center text-[#d4b06a] mb-5">
                  <Star className="h-5 w-5" />
                </span>
                <h3 className="text-lg font-semibold tracking-[-0.02em] text-[#f5f5f7]">
                  Calificaciones y Reportes
                </h3>
                <p className="mt-2.5 text-sm text-[#86868b] leading-relaxed">
                  Reseñas verificadas con moderación, ranking por periodo, ventas día/semana/mes,
                  tasa de no-shows y servicios estrella.
                </p>
              </article>

              <article className="surface-card surface-card-hover rounded-3xl p-7">
                <span className="h-10 w-10 rounded-2xl bg-white/[0.06] border border-white/[0.1] flex items-center justify-center text-[#d4b06a] mb-5">
                  <Scissors className="h-5 w-5" />
                </span>
                <h3 className="text-lg font-semibold tracking-[-0.02em] text-[#f5f5f7]">
                  Caja POS, Nómina e Inventario
                </h3>
                <p className="mt-2.5 text-sm text-[#86868b] leading-relaxed">
                  Cobro desde cita con efectivo, tarjeta o enlace, propinas digitales, cierre de
                  caja, comisiones y alertas de stock.
                </p>
              </article>

              <article className="surface-card surface-card-hover rounded-3xl p-7">
                <span className="h-10 w-10 rounded-2xl bg-white/[0.06] border border-white/[0.1] flex items-center justify-center text-[#d4b06a] mb-5">
                  <Building2 className="h-5 w-5" />
                </span>
                <h3 className="text-lg font-semibold tracking-[-0.02em] text-[#f5f5f7]">
                  Multi-Tenant y Multi-Sucursal
                </h3>
                <p className="mt-2.5 text-sm text-[#86868b] leading-relaxed">
                  Aislamiento por barbería con URL pública propia, planes y facturación SaaS,
                  métricas MRR/GMV y límites por plan.
                </p>
              </article>

              <article className="surface-card surface-card-hover rounded-3xl p-7">
                <span className="h-10 w-10 rounded-2xl bg-white/[0.06] border border-white/[0.1] flex items-center justify-center text-[#d4b06a] mb-5">
                  <ShieldCheck className="h-5 w-5" />
                </span>
                <h3 className="text-lg font-semibold tracking-[-0.02em] text-[#f5f5f7]">
                  Seguridad JWT y 2FA TOTP
                </h3>
                <p className="mt-2.5 text-sm text-[#86868b] leading-relaxed">
                  Sesiones HttpOnly revocables, RBAC estricto, 2FA para Super Admin, portal Staff
                  aislado y cifrado AES-256-GCM.
                </p>
              </article>
            </div>
          </div>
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
