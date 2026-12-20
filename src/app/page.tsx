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
      <header className="border-b border-white/[0.08] bg-[#09090b]/90 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-3">
            <span className="h-8 w-8 rounded-md bg-[#c9a45c]/15 border border-[#c9a45c]/35 flex items-center justify-center text-[#c9a45c]">
              <Scissors className="h-4 w-4" />
            </span>
            <span className="font-serif text-xl tracking-wide font-semibold text-[#f4f1ea]">
              VORANTHEUS <span className="text-[#c9a45c]">BARBER</span>
            </span>
          </Link>

          <nav className="flex items-center gap-3">
            <Link
              href="/b/vorantheus-club"
              className="btn-ghost px-4 py-2 rounded-md text-sm font-medium"
            >
              Demo Reserva 24/7
            </Link>
            <Link
              href="/login"
              className="btn-gold px-4 py-2 rounded-md text-sm flex items-center gap-1.5"
            >
              Iniciar sesión
              <ArrowRight className="h-4 w-4" />
            </Link>
          </nav>
        </div>
      </header>

      <main className="flex-1">
        <section className="max-w-6xl mx-auto px-6 pt-20 pb-16 md:pt-28 md:pb-24">
          <div className="max-w-3xl">
            <p className="text-xs uppercase tracking-[0.22em] text-[#c9a45c] font-semibold mb-4">
              Infraestructura SaaS Multi-Tenant para Barberías
            </p>
            <h1 className="font-serif text-4xl sm:text-5xl md:text-6xl font-semibold tracking-tight leading-[1.08] text-[#f4f1ea]">
              Control operativo, agenda 24/7 y prestigio medible en cada silla.
            </h1>
            <p className="mt-6 text-base sm:text-lg text-[#a19d94] leading-relaxed max-w-2xl">
              Diseñado para barberías que exigen precisión. Reservas online sin fricción ni login,
              prevención estricta de dobles reservas, CRM con reconocimiento automático de clientes
              frecuentes, ranking de barberos con moderación y consola multi-tenant con 2FA.
            </p>

            <div className="mt-9 flex flex-wrap items-center gap-4">
              <Link
                href="/b/vorantheus-club"
                className="btn-gold px-6 py-3 rounded-md text-sm flex items-center gap-2"
              >
                Probar reserva pública 24/7
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                href="/login"
                className="btn-ghost px-6 py-3 rounded-md text-sm font-medium"
              >
                Entrar a paneles (Dueño / Barbero / Admin)
              </Link>
            </div>
          </div>
        </section>

        <section className="border-t border-white/[0.08] bg-[#0d0d11]">
          <div className="max-w-6xl mx-auto px-6 py-16">
            <div className="mb-10">
              <h2 className="font-serif text-3xl font-semibold tracking-tight">
                Plataforma completa — 12 módulos integrados
              </h2>
              <p className="text-sm text-[#a19d94] mt-2">
                Cuatro roles aislados por barbería con agenda 24/7, caja POS, nómina, inventario,
                fidelización, reportes ejecutivos, facturación SaaS y soporte multi-sucursal.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              <article className="surface-card rounded-lg p-6">
                <CalendarClock className="h-5 w-5 text-[#c9a45c] mb-4" />
                <h3 className="text-base font-semibold text-[#f4f1ea]">
                  Agenda 24/7 sin doble reserva
                </h3>
                <p className="mt-2 text-sm text-[#a19d94] leading-relaxed">
                  Disponibilidad en tiempo real por barbero y servicio, bloqueos de horario,
                  reprogramación autoservicio y restricción transaccional en PostgreSQL.
                </p>
              </article>

              <article className="surface-card rounded-lg p-6">
                <Users className="h-5 w-5 text-[#c9a45c] mb-4" />
                <h3 className="text-base font-semibold text-[#f4f1ea]">
                  CRM, Puntos y Reactivación
                </h3>
                <p className="mt-2 text-sm text-[#a19d94] leading-relaxed">
                  Reconocimiento automático de clientes recurrentes, programa de puntos y canje,
                  promociones de horas valle y campañas por Email y WhatsApp.
                </p>
              </article>

              <article className="surface-card rounded-lg p-6">
                <Star className="h-5 w-5 text-[#c9a45c] mb-4" />
                <h3 className="text-base font-semibold text-[#f4f1ea]">
                  Calificaciones, Ranking y Reportes
                </h3>
                <p className="mt-2 text-sm text-[#a19d94] leading-relaxed">
                  Reseñas 1–5 estrellas con moderación, ranking por periodo, ventas día/semana/mes,
                  tasa de no-shows y servicios más vendidos.
                </p>
              </article>

              <article className="surface-card rounded-lg p-6">
                <Scissors className="h-5 w-5 text-[#c9a45c] mb-4" />
                <h3 className="text-base font-semibold text-[#f4f1ea]">
                  Caja POS, Nómina e Inventario
                </h3>
                <p className="mt-2 text-sm text-[#a19d94] leading-relaxed">
                  Cobro desde cita con efectivo, tarjeta o enlace, propinas digitales, cierre de
                  caja, comisiones automáticas y descuento de stock con alertas.
                </p>
              </article>

              <article className="surface-card rounded-lg p-6">
                <Building2 className="h-5 w-5 text-[#c9a45c] mb-4" />
                <h3 className="text-base font-semibold text-[#f4f1ea]">
                  Multi-Tenant y Multi-Sucursal
                </h3>
                <p className="mt-2 text-sm text-[#a19d94] leading-relaxed">
                  Aislamiento por barbería con URL pública propia, planes y facturación SaaS,
                  métricas globales (MRR/GMV) y límites de sucursales por plan.
                </p>
              </article>

              <article className="surface-card rounded-lg p-6">
                <ShieldCheck className="h-5 w-5 text-[#c9a45c] mb-4" />
                <h3 className="text-base font-semibold text-[#f4f1ea]">
                  Seguridad JWT, 2FA y Soporte Asistido
                </h3>
                <p className="mt-2 text-sm text-[#a19d94] leading-relaxed">
                  Sesiones HttpOnly, RBAC estricto, 2FA TOTP para Super Admin, acceso asistido
                  auditado, cifrado AES-256-GCM y backups cifrados.
                </p>
              </article>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-white/[0.08] py-8">
        <div className="max-w-6xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#a19d94]">
          <span>© {new Date().getFullYear()} Vorantheus Barber SaaS.</span>
          <div className="flex items-center gap-5">
            <Link href="/b/vorantheus-club" className="hover:text-[#f4f1ea]">
              Vorantheus Grooming Club
            </Link>
            <Link href="/b/obsidian-cuts" className="hover:text-[#f4f1ea]">
              Obsidian Cuts Studio
            </Link>
            <Link href="/login" className="hover:text-[#f4f1ea]">
              Acceso SaaS
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
