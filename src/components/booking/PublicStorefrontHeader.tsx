"use client";

import { useState } from "react";
import Link from "next/link";
import { LogIn, Menu, QrCode, Scissors, X } from "lucide-react";
import { PwaControls } from "@/components/pwa/PwaControls";

interface Props {
  tenantName: string;
  tenantSlug: string;
}

export function PublicStorefrontHeader({ tenantName, tenantSlug }: Props) {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <>
      <header className="apple-nav sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <Link href="/" className="flex items-center gap-2.5 min-w-0 group">
            <span className="h-8 w-8 rounded-xl bg-white/[0.08] border border-white/[0.12] flex items-center justify-center text-[#d4b06a] shrink-0 transition-transform duration-200 group-hover:scale-105">
              <Scissors className="h-4 w-4" />
            </span>
            <span className="text-[15px] font-semibold tracking-[-0.02em] text-[#f5f5f7] truncate">
              {tenantName}
            </span>
          </Link>

          {/* Desktop nav */}
          <div className="hidden md:flex items-center gap-2.5 shrink-0">
            <PwaControls tenantSlug={tenantSlug} compact />
            <Link
              href={`/b/${tenantSlug}/walkin`}
              className="btn-ghost px-3.5 py-1.5 rounded-full text-xs text-[#e6c88a]"
            >
              Fila Walk-in
            </Link>
            <Link
              href="/login"
              className="text-xs text-[#86868b] hover:text-[#f5f5f7] transition-colors px-2"
            >
              Acceso equipo
            </Link>
          </div>

          {/* Mobile Hamburger Button */}
          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            aria-label="Abrir menú"
            className="md:hidden h-9 w-9 rounded-full border border-white/[0.14] bg-white/[0.06] flex items-center justify-center text-[#f5f5f7] hover:bg-white/[0.12] transition-colors"
          >
            <Menu className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Mobile Drawer */}
      {menuOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-md md:hidden flex justify-end"
          onClick={() => setMenuOpen(false)}
        >
          <div
            className="w-76 max-w-[85vw] h-full bg-[#111113]/95 backdrop-blur-2xl border-l border-white/[0.1] p-5 flex flex-col justify-between shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-5">
              <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
                <span className="text-base font-semibold tracking-[-0.02em] truncate">
                  {tenantName}
                </span>
                <button
                  type="button"
                  onClick={() => setMenuOpen(false)}
                  aria-label="Cerrar menú"
                  className="h-8 w-8 rounded-full border border-white/[0.14] bg-white/[0.06] flex items-center justify-center text-[#86868b] hover:text-[#f5f5f7]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-2.5">
                <p className="text-[11px] font-medium text-[#86868b]">App Móvil & Alertas</p>
                <PwaControls tenantSlug={tenantSlug} />
              </div>

              <div className="space-y-2.5 pt-4 border-t border-white/[0.08]">
                <Link
                  href={`/b/${tenantSlug}/walkin`}
                  onClick={() => setMenuOpen(false)}
                  className="btn-gold w-full px-4 py-2.5 rounded-full text-xs flex items-center justify-center gap-2"
                >
                  <QrCode className="h-4 w-4" />
                  Fila Walk-in (sin cita)
                </Link>
                <Link
                  href="/login"
                  onClick={() => setMenuOpen(false)}
                  className="btn-ghost w-full px-4 py-2.5 rounded-full text-xs flex items-center justify-center gap-2 text-[#f5f5f7]"
                >
                  <LogIn className="h-4 w-4 text-[#d4b06a]" />
                  Acceso equipo / clientes
                </Link>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
