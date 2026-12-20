"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink, LogOut, Scissors, ShieldAlert } from "lucide-react";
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

  async function handleLogout() {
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
        <div className="bg-amber-500/15 border-b border-amber-500/35 px-6 py-2">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3 text-xs text-amber-200">
            <span className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-amber-400" />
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
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              href="/"
              className="h-8 w-8 rounded-md bg-[#c9a45c]/15 border border-[#c9a45c]/35 flex items-center justify-center text-[#c9a45c] shrink-0"
            >
              <Scissors className="h-4 w-4" />
            </Link>
            <div className="truncate">
              <p className="font-serif text-lg font-semibold leading-none truncate">{title}</p>
              <p className="text-[11px] text-[#c9a45c] uppercase tracking-[0.14em] mt-1">
                {roleLabel} · {userName}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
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
        </div>
      </header>

      <main className="max-w-7xl mx-auto w-full px-6 py-8 flex-1">{children}</main>
    </div>
  );
}
