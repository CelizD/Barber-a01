"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink, LogOut, Menu, QrCode, Scissors, ShieldAlert, X } from "lucide-react";
import { PwaControls } from "@/components/pwa/PwaControls";

interface Props {
  title: string;
  roleLabel: string;
  userName: string;
  publicSlug?: string | null;
  impersonatedByAdminEmail?: string | null;
  children: React.ReactNode;
}

export function DashboardShell({
  title,
  roleLabel,
  userName,
  publicSlug,
  impersonatedByAdminEmail,
  children,
}: Props) {
  const router = useRouter();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  async function handleLogout() {
    setMobileMenuOpen(false);
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  async function handleExitSupport() {
    const res = await fetch("/api/admin/impersonate", { method: "DELETE" });
    if (res.ok) {
      router.push("/dashboard/admin");
      router.refresh();
    }
  }

  return (
    <div className="min-h-screen flex flex-col">
      {impersonatedByAdminEmail && (
        <div className="bg-amber-500/15 border-b border-amber-500/35 px-4 sm:px-6 py-2">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3 text-xs text-amber-200">
            <span className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-amber-400 shrink-0" />
              Modo Soporte Asistido activo — operando como <strong>{userName}</strong> (Admin:{" "}
              {impersonatedByAdminEmail})
            </span>
            <button
              type="button"
              onClick={handleExitSupport}
              className="px-3 py-1 rounded bg-amber-400 text-[#09090b] font-semibold hover:bg-amber-300"
            >
              Salir de soporte
            </button>
          </div>
        </div>
      )}

      <header className="border-b border-white/[0.08] bg-[#09090b]/95 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              href="/"
              className="h-8 w-8 rounded-md bg-[#c9a45c]/15 border border-[#c9a45c]/35 flex items-center justify-center text-[#c9a45c] shrink-0"
            >
              <Scissors className="h-4 w-4" />
            </Link>
            <div className="truncate">
              <p className="font-serif text-lg font-semibold leading-none truncate">{title}</p>
              <p className="text-[11px] text-[#c9a45c] uppercase tracking-[0.14em] mt-1 truncate">
                {roleLabel} · {userName}
              </p>
            </div>
          </div>

          {/* Desktop actions */}
          <div className="hidden md:flex items-center gap-2.5 shrink-0">
            <PwaControls tenantSlug={publicSlug} compact />
            {publicSlug && (
              <Link
                href={`/b/${publicSlug}`}
                className="btn-ghost px-3 py-1.5 rounded-md text-xs flex items-center gap-1.5"
              >
                Portal público
                <ExternalLink className="h-3.5 w-3.5" />
              </Link>
            )}
            <button
              type="button"
              onClick={handleLogout}
              className="btn-ghost px-3 py-1.5 rounded-md text-xs flex items-center gap-1.5 text-[#a19d94] hover:text-[#f4f1ea]"
            >
              <LogOut className="h-3.5 w-3.5" />
              Salir
            </button>
          </div>

          {/* Mobile PWA Hamburger Button */}
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Abrir menú de cuenta"
            className="md:hidden h-9 w-9 rounded-md border border-white/15 bg-[#111115] flex items-center justify-center text-[#f4f1ea] hover:border-[#c9a45c]"
          >
            <Menu className="h-5 w-5" />
          </button>
        </div>
      </header>

      {/* Mobile Account / PWA Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm md:hidden flex justify-end"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            className="w-72 max-w-[85vw] h-full bg-[#0d0d11] border-l border-white/[0.08] p-5 flex flex-col justify-between shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-5">
              <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
                <div className="min-w-0">
                  <p className="font-serif text-lg font-semibold truncate">{title}</p>
                  <p className="text-[11px] text-[#c9a45c] uppercase tracking-[0.14em] mt-0.5 truncate">
                    {roleLabel} · {userName}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Cerrar menú"
                  className="h-8 w-8 rounded-md border border-white/15 flex items-center justify-center text-[#a19d94] hover:text-[#f4f1ea]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-2.5">
                <p className="text-[10px] uppercase tracking-[0.18em] text-[#a19d94] font-semibold">
                  App Móvil & Alertas
                </p>
                <div className="pt-1">
                  <PwaControls tenantSlug={publicSlug} />
                </div>
              </div>

              {publicSlug && (
                <div className="space-y-2 pt-2 border-t border-white/[0.08]">
                  <p className="text-[10px] uppercase tracking-[0.18em] text-[#a19d94] font-semibold">
                    Accesos Públicos
                  </p>
                  <Link
                    href={`/b/${publicSlug}`}
                    onClick={() => setMobileMenuOpen(false)}
                    className="btn-ghost w-full px-3 py-2.5 rounded-md text-xs flex items-center justify-between text-[#f4f1ea]"
                  >
                    <span>Portal público de reservas</span>
                    <ExternalLink className="h-3.5 w-3.5 text-[#c9a45c]" />
                  </Link>
                  <Link
                    href={`/b/${publicSlug}/walkin`}
                    onClick={() => setMobileMenuOpen(false)}
                    className="btn-ghost w-full px-3 py-2.5 rounded-md text-xs flex items-center justify-between text-[#f4f1ea]"
                  >
                    <span>Pantalla Fila Walk-in</span>
                    <QrCode className="h-3.5 w-3.5 text-[#c9a45c]" />
                  </Link>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleLogout}
              className="w-full py-2.5 px-3 rounded-md border border-red-500/30 bg-red-500/10 text-red-300 text-xs font-medium flex items-center justify-center gap-2 hover:bg-red-500/20"
            >
              <LogOut className="h-4 w-4" />
              Cerrar sesión
            </button>
          </div>
        </div>
      )}

      <main className="max-w-7xl mx-auto w-full px-4 sm:px-6 py-6 sm:py-8 flex-1">{children}</main>
    </div>
  );
}
