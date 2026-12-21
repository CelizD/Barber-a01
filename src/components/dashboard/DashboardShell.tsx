"use client";

import { createContext, useContext, useState } from "react";
import Link from "next/link";
import { BrandMark } from "@/components/brand/BarbertheusBrand";
import { useRouter } from "next/navigation";
import { ExternalLink, LogOut, Menu, QrCode, ShieldAlert, X } from "lucide-react";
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
  const [supportExitError, setSupportExitError] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileNav, setMobileNav] = useState<RegisteredMobileNav | null>(null);

  async function handleLogout() {
    setMobileMenuOpen(false);
    if (impersonatedByAdminEmail) return handleExitSupport();
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  async function handleExitSupport() {
    setSupportExitError(null);
    try {
      const res = await fetch("/api/auth/support/exit", { method: "POST", referrerPolicy: "strict-origin-when-cross-origin", cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "No se pudo cerrar el acceso asistido");
      const destination = new URL(data.redirectTo);
      if (destination.protocol !== "https:" || destination.pathname !== "/dashboard/admin" || destination.username || destination.password || destination.search || destination.hash) throw new Error("Destino Staff inválido");
      window.location.assign(destination.href);
    } catch (error) {
      setSupportExitError(error instanceof Error ? error.message : "No se pudo cerrar el acceso asistido");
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
                Modo Soporte Asistido — cambios bloqueados — consultando como <strong>{userName}</strong> (Admin:{" "}
                {impersonatedByAdminEmail})
              </span>
              <button
                type="button"
                onClick={handleExitSupport}
                className="px-3 py-1 rounded bg-amber-400 text-[#09090b] font-semibold hover:bg-amber-300"
              >
                Salir de soporte
              </button>
              {supportExitError && <span role="alert">{supportExitError}</span>}
            </div>
          </div>
        )}

        <header className="apple-nav sticky top-0 z-30">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 h-15 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <Link
                href="/"
                className="h-9 w-9 rounded-xl bg-white/[0.08] border border-white/[0.12] flex items-center justify-center text-[#d4b06a] shrink-0 transition-transform duration-200 hover:scale-105"
              >
                <BrandMark staff={roleLabel.startsWith("Staff")} className="h-9 w-9" />
              </Link>
              <div className="truncate">
                <p className="text-[15px] font-semibold tracking-[-0.02em] leading-none text-[#f5f5f7] truncate">
                  {title}
                </p>
                <p className="text-[11px] text-[#86868b] mt-1 truncate">
                  <span className="text-[#d4b06a] font-medium">{roleLabel}</span> · {userName}
                </p>
              </div>
            </div>

            {/* Desktop actions */}
            <div className="hidden lg:flex items-center gap-2 shrink-0">
              <PwaControls tenantSlug={publicSlug} compact />
              {publicSlug && (
                <Link
                  href={`/b/${publicSlug}`}
                  className="btn-ghost px-3.5 py-1.5 rounded-full text-xs flex items-center gap-1.5"
                >
                  Portal público
                  <ExternalLink className="h-3.5 w-3.5" />
                </Link>
              )}
              <button
                type="button"
                onClick={handleLogout}
                className="btn-ghost px-3.5 py-1.5 rounded-full text-xs flex items-center gap-1.5 text-[#86868b] hover:text-[#f5f5f7]"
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
              className="lg:hidden h-9 w-9 rounded-full border border-white/[0.14] bg-white/[0.06] flex items-center justify-center text-[#f5f5f7] hover:bg-white/[0.12] transition-colors"
            >
              <Menu className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Single Unified Mobile Drawer (Modules + PWA + Account) */}
        {mobileMenuOpen && (
          <div
            className="fixed inset-0 z-50 bg-black/70 backdrop-blur-md lg:hidden flex justify-end"
            onClick={() => setMobileMenuOpen(false)}
          >
            <div
              className="w-80 max-w-[85vw] h-full bg-[#111113]/95 backdrop-blur-2xl border-l border-white/[0.1] flex flex-col shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between shrink-0">
                <div className="min-w-0">
                  <p className="text-[15px] font-semibold tracking-[-0.02em] text-[#f5f5f7] truncate">
                    {title}
                  </p>
                  <p className="text-[11px] text-[#86868b] mt-0.5 truncate">
                    <span className="text-[#d4b06a] font-medium">{roleLabel}</span> · {userName}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Cerrar menú"
                  className="h-8 w-8 rounded-full border border-white/[0.14] bg-white/[0.06] flex items-center justify-center text-[#86868b] hover:text-[#f5f5f7]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-5">
                {/* Dashboard Module Navigation (when provided by Owner/Admin dashboard) */}
                {mobileNav &&
                  mobileNav.groups.map((group) => (
                    <div key={group.title} className="space-y-1">
                      <p className="px-3 text-[11px] font-medium text-[#86868b]">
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
                            className={`w-full px-3.5 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2.5 transition-all text-left ${
                              active
                                ? "bg-[#f5f5f7] text-black font-semibold shadow-sm"
                                : "text-[#f5f5f7]/90 hover:bg-white/[0.07]"
                            }`}
                          >
                            <span className={active ? "text-black" : "text-[#d4b06a]"}>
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
                  <p className="px-1 text-[11px] font-medium text-[#86868b]">
                    App Móvil & Alertas
                  </p>
                  <PwaControls tenantSlug={publicSlug} />
                </div>

                {publicSlug && (
                  <div className="space-y-2 pt-3 border-t border-white/[0.08]">
                    <p className="px-1 text-[11px] font-medium text-[#86868b]">
                      Accesos Públicos
                    </p>
                    <Link
                      href={`/b/${publicSlug}`}
                      onClick={() => setMobileMenuOpen(false)}
                      className="btn-ghost w-full px-4 py-2.5 rounded-full text-xs flex items-center justify-between text-[#f5f5f7]"
                    >
                      <span>Portal público de reservas</span>
                      <ExternalLink className="h-3.5 w-3.5 text-[#d4b06a]" />
                    </Link>
                    <Link
                      href={`/b/${publicSlug}/walkin`}
                      onClick={() => setMobileMenuOpen(false)}
                      className="btn-ghost w-full px-4 py-2.5 rounded-full text-xs flex items-center justify-between text-[#f5f5f7]"
                    >
                      <span>Pantalla Fila Walk-in</span>
                      <QrCode className="h-3.5 w-3.5 text-[#d4b06a]" />
                    </Link>
                  </div>
                )}
              </div>

              <div className="p-4 border-t border-white/[0.08] shrink-0">
                <button
                  type="button"
                  onClick={handleLogout}
                  className="w-full py-2.5 px-4 rounded-full border border-red-500/25 bg-red-500/10 text-red-300 text-xs font-medium flex items-center justify-center gap-2 hover:bg-red-500/20 transition-colors"
                >
                  <LogOut className="h-4 w-4" />
                  Cerrar sesión
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="flex-1 flex w-full">
          {/* Desktop Left SaaS Sidebar */}
          {mobileNav && (
            <aside className="hidden lg:flex lg:flex-col w-60 xl:w-64 shrink-0 border-r border-white/[0.08] bg-[#050507] sticky top-15 h-[calc(100vh-3.75rem)]">
              <nav
                aria-label="Módulos del panel"
                className="flex-1 overflow-y-auto px-3 py-4 divide-y divide-white/[0.06]"
              >
                {mobileNav.groups.map((group) => (
                  <div key={group.title} className="py-3 first:pt-0 last:pb-0 space-y-0.5">
                    <p className="px-2.5 pb-1.5 text-[11px] font-medium text-[#86868b]">
                      {group.title}
                    </p>
                    {group.items.map((item) => {
                      const active = mobileNav.activeId === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => mobileNav.onSelect(item.id)}
                          className={`w-full px-2.5 py-2 rounded-lg text-[13px] flex items-center gap-2.5 transition-colors text-left ${
                            active
                              ? "bg-white/[0.09] text-[#f5f5f7] font-medium"
                              : "text-[#86868b] hover:text-[#f5f5f7] hover:bg-white/[0.04]"
                          }`}
                        >
                          <span className={active ? "text-[#d4b06a]" : "text-[#6e6e73]"}>
                            {item.icon}
                          </span>
                          <span className="truncate">{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </nav>

              {publicSlug && (
                <div className="p-3 border-t border-white/[0.08] space-y-1 shrink-0">
                  <Link
                    href={`/b/${publicSlug}`}
                    className="w-full px-2.5 py-2 rounded-lg text-xs text-[#86868b] hover:text-[#f5f5f7] hover:bg-white/[0.04] flex items-center justify-between transition-colors"
                  >
                    <span>Portal público</span>
                    <ExternalLink className="h-3.5 w-3.5 text-[#d4b06a]" />
                  </Link>
                  <Link
                    href={`/b/${publicSlug}/walkin`}
                    className="w-full px-2.5 py-2 rounded-lg text-xs text-[#86868b] hover:text-[#f5f5f7] hover:bg-white/[0.04] flex items-center justify-between transition-colors"
                  >
                    <span>Fila Walk-in</span>
                    <QrCode className="h-3.5 w-3.5 text-[#d4b06a]" />
                  </Link>
                </div>
              )}
            </aside>
          )}

          <main
            className={`flex-1 min-w-0 px-4 sm:px-6 lg:px-8 py-6 sm:py-8 ${
              mobileNav ? "max-w-6xl" : "max-w-7xl mx-auto w-full"
            }`}
          >
            {children}
          </main>
        </div>
      </div>
    </DashboardMobileNavContext.Provider>
  );
}
