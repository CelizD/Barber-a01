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
      <header className="border-b border-white/[0.08] bg-[#09090b]/90 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <Link href="/" className="flex items-center gap-2.5 min-w-0">
            <span className="h-8 w-8 rounded-md bg-[#c9a45c]/15 border border-[#c9a45c]/35 flex items-center justify-center text-[#c9a45c] shrink-0">
              <Scissors className="h-4 w-4" />
            </span>
            <span className="font-serif text-lg font-semibold tracking-wide truncate">
              {tenantName}
            </span>
          </Link>

          {/* Desktop nav */}
          <div className="hidden md:flex items-center gap-2.5 shrink-0">
            <PwaControls tenantSlug={tenantSlug} compact />
            <Link
              href={`/b/${tenantSlug}/walkin`}
              className="btn-ghost px-3 py-1.5 rounded-md text-xs text-[#dfbe7a]"
            >
              Fila Walk-in (sin cita)
            </Link>
            <Link href="/login" className="text-xs text-[#a19d94] hover:text-[#f4f1ea]">
              Acceso equipo
            </Link>
          </div>

          {/* Mobile Hamburger Button */}
          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            aria-label="Abrir menú"
            className="md:hidden h-9 w-9 rounded-md border border-white/15 bg-[#111115] flex items-center justify-center text-[#f4f1ea] hover:border-[#c9a45c]"
          >
            <Menu className="h-5 w-5" />
          </button>
        </div>
      </header>

      {/* Mobile Drawer */}
      {menuOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm md:hidden flex justify-end"
          onClick={() => setMenuOpen(false)}
        >
          <div
            className="w-72 max-w-[85vw] h-full bg-[#0d0d11] border-l border-white/[0.08] p-5 flex flex-col justify-between shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-5">
              <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
                <span className="font-serif text-lg font-semibold truncate">{tenantName}</span>
                <button
                  type="button"
                  onClick={() => setMenuOpen(false)}
                  aria-label="Cerrar menú"
                  className="h-8 w-8 rounded-md border border-white/15 flex items-center justify-center text-[#a19d94] hover:text-[#f4f1ea]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-2.5">
                <p className="text-[10px] uppercase tracking-[0.18em] text-[#a19d94] font-semibold">
                  App Móvil & Notificaciones
                </p>
                <PwaControls tenantSlug={tenantSlug} />
              </div>

              <div className="space-y-2 pt-3 border-t border-white/[0.08]">
                <Link
                  href={`/b/${tenantSlug}/walkin`}
                  onClick={() => setMenuOpen(false)}
                  className="btn-gold w-full px-3 py-2.5 rounded-md text-xs flex items-center justify-center gap-2"
                >
                  <QrCode className="h-4 w-4" />
                  Fila Walk-in (sin cita)
                </Link>
                <Link
                  href="/login"
                  onClick={() => setMenuOpen(false)}
                  className="btn-ghost w-full px-3 py-2.5 rounded-md text-xs flex items-center justify-center gap-2 text-[#f4f1ea]"
                >
                  <LogIn className="h-4 w-4 text-[#c9a45c]" />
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
