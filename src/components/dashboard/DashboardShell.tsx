"use client";

import { createContext, useContext, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink, LogOut, Menu, QrCode, Scissors, ShieldAlert, X } from "lucide-react";
import { PwaControls } from "@/components/pwa/PwaControls";

export interface MobileNavItem {
  id: string;
  label: string;
  icon: React.ReactNode;
}

export interface MobileNavGroup {
  title: string;
  items: MobileNavItem[];
}

export interface RegisteredMobileNav {
  groups: MobileNavGroup[];
  activeId: string;
  onSelect: (id: string) => void;
}

interface MobileNavContextValue {
  setMobileNav: (nav: RegisteredMobileNav | null) => void;
}

const DashboardMobileNavContext = createContext<MobileNavContextValue>({
  setMobileNav: () => undefined,
});

export function useDashboardMobileNav() {
  return useContext(DashboardMobileNavContext);
}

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
  const [mobileNav, setMobileNav] = useState<RegisteredMobileNav | null>(null);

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
    <DashboardMobileNavContext.Provider value={{ setMobileNav }}>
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
            <div className="hidden lg:flex items-center gap-2.5 shrink-0">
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

            {/* Single Unified Mobile PWA Hamburger Button */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Abrir menú"
              className="lg:hidden h-9 w-9 rounded-md border border-[#c9a45c]/40 bg-[#111115] flex items-center justify-center text-[#dfbe7a] hover:border-[#c9a45c]"
            >
              <Menu className="h-5 w-5" />
            </button>
          </div>
        </header>

        {/* Single Unified Mobile Drawer (Modules + PWA + Account) */}
        {mobileMenuOpen && (
          <div
            className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm lg:hidden flex justify-end"
            onClick={() => setMobileMenuOpen(false)}
          >
            <div
              className="w-80 max-w-[85vw] h-full bg-[#0d0d11] border-l border-white/[0.08] flex flex-col shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between shrink-0">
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

              <div className="flex-1 overflow-y-auto p-4 space-y-5">
                {/* Dashboard Module Navigation (when provided by Owner/Admin dashboard) */}
                {mobileNav &&
                  mobileNav.groups.map((group) => (
                    <div key={group.title} className="space-y-1">
                      <p className="px-2 text-[10px] uppercase tracking-[0.18em] text-[#a19d94] font-semibold">
                        {group.title}
                      </p>
                      {group.items.map((item) => {
                        const active = mobileNav.activeId === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              mobileNav.onSelect(item.id);
                              setMobileMenuOpen(false);
                            }}
                            className={`w-full px-3 py-2.5 rounded-lg text-xs font-medium flex items-center gap-2.5 transition-colors text-left ${
                              active
                                ? "bg-[#c9a45c] text-[#09090b] font-semibold"
                                : "text-[#f4f1ea] hover:bg-white/[0.05]"
                            }`}
                          >
                            <span className={active ? "text-[#09090b]" : "text-[#c9a45c]"}>
                              {item.icon}
                            </span>
                            <span className="truncate">{item.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  ))}

                {/* PWA & Public Links */}
                <div className="space-y-2.5 pt-3 border-t border-white/[0.08]">
                  <p className="px-1 text-[10px] uppercase tracking-[0.18em] text-[#a19d94] font-semibold">
                    App Móvil & Alertas
                  </p>
                  <PwaControls tenantSlug={publicSlug} />
                </div>

                {publicSlug && (
                  <div className="space-y-2 pt-3 border-t border-white/[0.08]">
                    <p className="px-1 text-[10px] uppercase tracking-[0.18em] text-[#a19d94] font-semibold">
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

              <div className="p-4 border-t border-white/[0.08] shrink-0">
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
          </div>
        )}

        <main className="max-w-7xl mx-auto w-full px-4 sm:px-6 py-6 sm:py-8 flex-1">{children}</main>
      </div>
    </DashboardMobileNavContext.Provider>
  );
}
