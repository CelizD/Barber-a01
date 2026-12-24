"use client";
import Link from "next/link";

import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { BrandMark } from "@/components/brand/BarbertheusBrand";
import { ExternalLink, LogOut, Menu, QrCode, ShieldAlert, X, ChevronRight, Monitor } from "lucide-react";
import { PwaControls } from "@/components/pwa/PwaControls";
import { DashboardNavigation } from "./DashboardNavigation";
import { LiveNotificationsBell } from "./LiveNotificationsBell";
import { SessionDevicesPanel } from "./SessionDevicesPanel";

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
  sessionScope?: string;
}
const DashboardMobileNavContext = createContext<MobileNavContextValue>({ setMobileNav: () => undefined });
export function useDashboardMobileNav() {
  return useContext(DashboardMobileNavContext);
}

interface Props {
  title: string;
  roleLabel: string;
  userName: string;
  publicSlug?: string | null;
  expectedSessionScope?: string;
  impersonatedByAdminEmail?: string | null;
  children: React.ReactNode;
}
export function DashboardShell({ title, roleLabel, userName, publicSlug, expectedSessionScope, impersonatedByAdminEmail, children }: Props) {
  const [supportExitError, setSupportExitError] = useState<string | null>(null);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [sessionEnded, setSessionEnded] = useState(false);
  const devicesDialog = useRef<HTMLDialogElement>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileNav, setMobileNav] = useState<RegisteredMobileNav | null>(null);
  const context = useMemo(() => ({ setMobileNav, sessionScope: expectedSessionScope }), [expectedSessionScope]);
  const dialog = useRef<HTMLDialogElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLElement>(null);
  const activeGroup = mobileNav?.groups.find(group => group.items.some(item => item.id === mobileNav.activeId));
  const activeItem = activeGroup?.items.find(item => item.id === mobileNav?.activeId);

  useEffect(() => {
    const element = dialog.current;
    if (!element || !mobileMenuOpen) return;
    if (!element.open) element.showModal();
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const desktop = window.matchMedia("(min-width: 1024px)");
    const closeOnDesktop = () => { if (desktop.matches) setMobileMenuOpen(false); };
    desktop.addEventListener("change", closeOnDesktop);
    closeOnDesktop();
    return () => {
      desktop.removeEventListener("change", closeOnDesktop);
      document.body.style.overflow = previous;
      if (element.open) element.close();
    };
  }, [mobileMenuOpen]);

  useEffect(() => {
    if (!expectedSessionScope) return;
    let stopped = false;
    let active: AbortController | undefined;
    async function check() {
      if (stopped || active || document.visibilityState === "hidden") return;
      const controller = new AbortController(); active = controller;
      const timeout = window.setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch("/api/auth/me", { cache: "no-store", signal: controller.signal });
        // A temporary outage or offline connection is not revocation.
        if (!response.ok) return;
        const data = await response.json();
        if (!stopped && (data.authenticated === false || (data.authenticated === true && data.sessionScope !== expectedSessionScope))) {
          stopped = true;
          if (impersonatedByAdminEmail && data.authenticated === false) setSessionEnded(true);
          else window.location.replace("/login?reason=session-ended");
        }
      } catch { /* retry on visibility, reconnect or next interval */ }
      finally { window.clearTimeout(timeout); active = undefined; }
    }
    const timer = window.setInterval(check, 30000);
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", check);
    void check();
    return () => { stopped = true; active?.abort(); window.clearInterval(timer); window.removeEventListener("focus", check); window.removeEventListener("online", check); document.removeEventListener("visibilitychange", check); };
  }, [expectedSessionScope, impersonatedByAdminEmail]);

  useEffect(() => {
    const element = devicesDialog.current;
    if (!devicesOpen || !element) return;
    if (!element.open) element.showModal();
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { if (element.open) element.close(); document.body.style.overflow = previous; };
  }, [devicesOpen]);

  function closeMenu(restoreFocus = true) {
    setMobileMenuOpen(false);
    if (dialog.current?.open) dialog.current.close();
    if (restoreFocus) menuButton.current?.focus();
  }

  function navigate(id: string, fromDrawer = false) {
    if (!mobileNav?.groups.some(group => group.items.some(item => item.id === id))) return;
    mobileNav.onSelect(id);
    if (fromDrawer) closeMenu(false);
    requestAnimationFrame(() => {
      main.current?.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: "instant" });
    });
  }

  async function handleLogout() {
    closeMenu();
    if (impersonatedByAdminEmail) return handleExitSupport();
    setLogoutError(null);
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error("No se pudo cerrar la sesión. Intenta nuevamente.");
      window.location.replace("/login");
    } catch {
      setLogoutError("No se pudo cerrar la sesión. Intenta nuevamente.");
    }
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

  if (sessionEnded) return <main className="mx-auto max-w-lg p-8 space-y-4">
    <h1 className="text-xl font-semibold">El acceso asistido ha terminado</h1>
    <p role="alert">La sesión Staff ya no está activa. No se muestran datos de la barbería.</p>
    <button type="button" onClick={handleExitSupport} className="btn-gold rounded-lg px-4 py-2">Salir de soporte</button>
    {supportExitError && <p role="alert">{supportExitError}</p>}
    <a href="/login" className="block text-sm underline">Volver al inicio de sesión</a>
  </main>;

  return (
    <DashboardMobileNavContext.Provider value={context}>
      <div className="dashboard-shell min-h-screen bg-[#08090c] text-[#f5f5f7]">
        <a href="#dashboard-main" className="sr-only focus:not-sr-only focus:fixed focus:z-[70] focus:top-2 focus:left-2 focus:rounded-lg focus:bg-[#e9c782] focus:p-3 focus:text-black">Saltar al contenido</a>
        {impersonatedByAdminEmail && <div className="border-b border-amber-500/35 bg-amber-500/15 px-4 py-2 text-amber-200">
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <span className="flex min-w-0 items-center gap-2 break-words"><ShieldAlert aria-hidden="true" className="size-4 shrink-0" /> Modo Soporte Asistido — cambios bloqueados — consultando como <strong>{userName}</strong> (Admin: {impersonatedByAdminEmail})</span>
            <button type="button" onClick={handleExitSupport} className="rounded bg-amber-400 px-3 py-2 font-semibold text-black">Salir de soporte</button>
            {supportExitError && <span role="alert">{supportExitError}</span>}
          </div>
        </div>}
        <header className="sticky top-0 z-30 border-b border-white/10 bg-[#101116]">
          <div className="flex h-16 items-center justify-between gap-3 px-4 sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a document navigation resets the owner camera policy */}
              <a href="/" aria-label="Inicio Barbertheus" className="grid size-10 shrink-0 place-items-center rounded-xl border border-white/10 bg-[#18191f]">
                <BrandMark staff={roleLabel.startsWith("Staff")} className="size-10" />
              </a>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold sm:text-base">{title}</p>
                <p className="truncate text-xs text-[#b1b1bd]"><span className="font-medium text-[#e9c782]">{roleLabel}</span> · {userName}</p>
              </div>
            </div>
            {expectedSessionScope && !impersonatedByAdminEmail && <LiveNotificationsBell scope={expectedSessionScope} staff={roleLabel.startsWith("Staff")} />}
            <div className="hidden shrink-0 items-center gap-3 lg:flex">
              <PwaControls tenantSlug={publicSlug} compact />
              {expectedSessionScope && !impersonatedByAdminEmail && <button type="button" onClick={() => setDevicesOpen(true)} className="btn-ghost flex items-center gap-2 rounded-lg px-3 py-2 text-xs"><Monitor aria-hidden="true" className="size-4" /> Dispositivos</button>}
              {publicSlug && <a href={`/b/${publicSlug}`} className="btn-ghost flex items-center gap-2 rounded-lg px-3 py-2 text-xs">Portal público <ExternalLink aria-hidden="true" className="size-4" /></a>}
              <button type="button" onClick={handleLogout} className="btn-ghost flex items-center gap-2 rounded-lg px-3 py-2 text-xs"><LogOut aria-hidden="true" className="size-4" /> Salir</button>
            </div>
            <button ref={menuButton} type="button" onClick={() => setMobileMenuOpen(true)} aria-label="Abrir menú" aria-expanded={mobileMenuOpen} aria-controls="dashboard-mobile-menu"
              className="grid size-11 shrink-0 place-items-center rounded-xl border border-white/15 bg-white/5 text-white lg:hidden">
              <Menu aria-hidden="true" className="size-5" />
            </button>
          </div>
        </header>

        <dialog ref={dialog} id="dashboard-mobile-menu" aria-labelledby="dashboard-menu-title" onCancel={event => { event.preventDefault(); closeMenu(); }}
          onClose={() => setMobileMenuOpen(false)}
          onClick={event => { if (event.target === event.currentTarget) closeMenu(); }}
          className="dashboard-mobile-dialog fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-[min(360px,94vw)] max-w-none overflow-hidden border-l border-white/10 bg-[#111217] text-[#f5f5f7] backdrop:bg-black/70">
          <div className="flex h-full flex-col">
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 p-4">
              <div className="min-w-0">
                <h2 id="dashboard-menu-title" className="truncate text-base font-semibold">{title}</h2>
                <p className="truncate text-xs text-[#b1b1bd]">{roleLabel} · {userName}</p>
              </div>
              <button type="button" onClick={() => closeMenu()} aria-label="Cerrar menú" className="grid size-11 shrink-0 place-items-center rounded-lg border border-white/10 bg-white/5"><X aria-hidden="true" className="size-5" /></button>
            </div>
            {mobileNav && <DashboardNavigation nav={mobileNav} mobile onNavigate={id => navigate(id, true)} />}
            <div className="shrink-0 space-y-2 overflow-y-auto border-t border-white/10 p-4 max-h-[35dvh]">
              <PwaControls tenantSlug={publicSlug} />
              {expectedSessionScope && !impersonatedByAdminEmail && <button type="button" onClick={() => { closeMenu(); setDevicesOpen(true); }} className="btn-ghost flex min-h-11 w-full items-center justify-between rounded-lg px-3 text-sm">Dispositivos <Monitor aria-hidden="true" className="size-4" /></button>}
              {publicSlug && <>
                <a href={`/b/${publicSlug}`} onClick={() => closeMenu()} className="btn-ghost flex min-h-11 items-center justify-between rounded-lg px-3 py-2 text-sm">Portal público <ExternalLink aria-hidden="true" className="size-4" /></a>
                <a href={`/b/${publicSlug}/walkin`} onClick={() => closeMenu()} className="btn-ghost flex min-h-11 items-center justify-between rounded-lg px-3 py-2 text-sm">Fila Walk-in <QrCode aria-hidden="true" className="size-4" /></a>
              </>}
              <button type="button" onClick={handleLogout} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-red-400/25 bg-red-500/10 text-sm font-medium text-red-200"><LogOut aria-hidden="true" className="size-4" /> Cerrar sesión</button>
            </div>
          </div>
        </dialog>

        <dialog ref={devicesDialog} aria-labelledby="devices-title" onCancel={event => { event.preventDefault(); setDevicesOpen(false); }} onClose={() => setDevicesOpen(false)}
          className="fixed inset-0 m-auto max-h-[85dvh] w-[min(94vw,680px)] max-w-none overflow-y-auto rounded-2xl border border-white/15 bg-[#111217] p-4 text-[#f5f5f7] backdrop:bg-black/70 sm:p-6">
          {devicesOpen && <><div className="mb-5 flex items-center justify-between gap-3"><h2 id="devices-title" className="text-xl font-semibold">Sesiones y dispositivos</h2><button type="button" aria-label="Cerrar dispositivos" onClick={() => setDevicesOpen(false)} className="grid size-11 place-items-center rounded-lg border border-white/15"><X aria-hidden="true" className="size-5" /></button></div><SessionDevicesPanel /></>}
        </dialog>

        <div className="mx-auto flex w-full max-w-[1800px]">
          {mobileNav && <aside className="sticky top-16 hidden h-[calc(100dvh-4rem)] w-[250px] shrink-0 flex-col border-r border-white/10 bg-[#0e0f13] lg:flex xl:w-[272px]">
            <DashboardNavigation nav={mobileNav} onNavigate={navigate} />
            {publicSlug && <div className="space-y-1 border-t border-white/10 p-3 text-sm">
              <a href={`/b/${publicSlug}`} className="flex items-center justify-between rounded-lg px-3 py-2 text-[#b9b9c2] hover:bg-white/5 hover:text-white">Portal público <ExternalLink aria-hidden="true" className="size-4 text-[#e9c782]" /></a>
              <a href={`/b/${publicSlug}/walkin`} className="flex items-center justify-between rounded-lg px-3 py-2 text-[#b9b9c2] hover:bg-white/5 hover:text-white">Fila Walk-in <QrCode aria-hidden="true" className="size-4 text-[#e9c782]" /></a>
            </div>}
          </aside>}
          <main id="dashboard-main" ref={main} tabIndex={-1} className={`min-w-0 flex-1 px-4 pb-10 pt-6 sm:px-6 xl:px-9 ${mobileNav ? "" : "mx-auto max-w-7xl"}`}>
            {activeItem && <div className="mb-6 min-w-0 border-b border-white/10 pb-4">
              <p className="flex items-center gap-1.5 text-xs text-[#a5a5af]"><span>{activeGroup?.title}</span><ChevronRight aria-hidden="true" className="size-3.5" /></p>
              <h1 className="mt-1 break-words text-2xl font-semibold tracking-tight sm:text-[28px]">{activeItem.label}</h1>
            </div>}
            {!activeItem && <h1 className="mb-4 break-words text-2xl font-semibold">{title}</h1>}
            {logoutError && <p role="alert" className="mb-4 text-sm text-red-200">{logoutError}</p>}
            {children}
            <footer className="mt-8 text-xs text-[#86868b]"><Link href={roleLabel.toLowerCase().includes("staff")?"/dashboard/admin/legal":"/legal/account"} className="underline">Documentos legales y consentimiento</Link></footer>
          </main>
        </div>
      </div>
    </DashboardMobileNavContext.Provider>
  );
}
