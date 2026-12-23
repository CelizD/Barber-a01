"use client";

import { useState } from "react";
import { Database, Download, LockKeyhole, ShieldCheck } from "lucide-react";

/** Tenant-only operational export. Never exposes platform backup archives. */
export function OwnerBackupsPanel({ tenantName }: { tenantName: string }) {
  const [downloading, setDownloading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function downloadTenantExport() {
    if (downloading) return;
    setDownloading(true);
    setMessage(null);
    try {
      const response = await fetch("/api/owner/backups/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        cache: "no-store",
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(typeof body.error === "string" ? body.error : "No fue posible generar la exportación.");
      }
      const blob = await response.blob();
      const expectedChecksum = response.headers.get("x-export-sha256");
      if (!expectedChecksum || !globalThis.crypto?.subtle) {
        throw new Error("No fue posible verificar la integridad de la exportación en este navegador.");
      }
      const bytes = await blob.arrayBuffer();
      const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
      const actualChecksum = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
      if (actualChecksum !== expectedChecksum) {
        throw new Error("La exportación no superó la verificación SHA-256. No se descargó el archivo.");
      }
      const verifiedBlob = new Blob([bytes], { type: "application/json" });
      const disposition = response.headers.get("content-disposition") ?? "";
      const filename = disposition.match(/filename="([^"]+)"/)?.[1] ?? "barbertheus-export.json";
      const url = URL.createObjectURL(verifiedBlob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.rel = "noopener";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      const acknowledgement = await fetch("/api/owner/backups/export/ack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ checksumSha256: actualChecksum, schema: response.headers.get("x-export-schema") }),
        cache: "no-store",
      });
      if (!acknowledgement.ok) {
        setMessage("El archivo se verificó y se descargó, pero no se pudo confirmar el evento de descarga en la auditoría. Puedes conservar el archivo; el recordatorio seguirá activo.");
        return;
      }
      setMessage(`Exportación verificada (SHA-256 ${actualChecksum.slice(0, 16)}…). Descarga confirmada en la auditoría de tu barbería.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Error al generar la exportación.");
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="space-y-5">
      <section className="surface-card rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-[#d4b06a]/10 p-3"><ShieldCheck className="h-6 w-6 text-[#d4b06a]" /></div>
          <div className="min-w-0">
            <h2 className="text-xl font-semibold">Respaldos y protección de datos</h2>
            <p className="mt-1 text-sm text-[#a19d94]">Exportación operativa aislada de {tenantName}. Nunca incluye datos de otras barberías ni credenciales de acceso.</p>
          </div>
        </div>
        <div className="rounded-xl border border-emerald-400/20 bg-emerald-400/[0.05] p-4 flex gap-3">
          <LockKeyhole className="h-5 w-5 shrink-0 text-emerald-300" />
          <div>
            <p className="text-sm font-medium text-emerald-200">Exportación de mi barbería</p>
            <p className="mt-1 text-xs leading-5 text-[#c4bba9]">Incluye catálogo, sucursales, personal de barbería, clientes, citas, ventas, artículos de venta, inventario y cierres de caja. No incluye contraseñas, tokens de gestión, enlaces privados de pago ni respaldos completos de plataforma.</p>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-white/[0.08] p-4">
            <div className="flex items-center gap-2 text-sm font-medium"><Database className="h-4 w-4 text-[#d4b06a]" /> Respaldo de plataforma</div>
            <p className="mt-2 text-xs leading-5 text-[#86868b]">Cifrado y administrado por el worker de infraestructura desde Staff.</p>
            <span className="mt-3 inline-flex rounded-full border border-amber-400/20 px-2.5 py-1 text-[11px] text-amber-200">Acceso restringido a Staff</span>
          </div>
          <div className="rounded-xl border border-white/[0.08] p-4">
            <div className="flex items-center gap-2 text-sm font-medium"><LockKeyhole className="h-4 w-4 text-[#d4b06a]" /> Exportación individual</div>
            <p className="mt-2 text-xs leading-5 text-[#86868b]">Se genera bajo demanda con una transacción de solo lectura y un registro de auditoría.</p>
            <span className="mt-3 inline-flex rounded-full border border-emerald-400/20 px-2.5 py-1 text-[11px] text-emerald-200">Disponible</span>
          </div>
        </div>
        <button type="button" onClick={downloadTenantExport} disabled={downloading} className="btn-apple-white inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-xs disabled:opacity-50">
          <Download className="h-4 w-4" /> {downloading ? "Preparando exportación…" : "Descargar datos de mi barbería"}
        </button>
        {message && <p role="status" className="text-xs text-[#a19d94]">{message}</p>}
        <p className="text-[11px] text-[#86868b]">El archivo contiene información operativa y datos personales de tus clientes. Guárdalo en un lugar seguro y compártelo únicamente con personal autorizado.</p>
      </section>
      <section className="surface-card rounded-2xl p-5 space-y-2">
        <h3 className="font-semibold">Recordatorio después del cierre</h3>
        <p className="text-sm text-[#a19d94]">Después de cada cierre de caja y turno, el sistema comprueba cuándo descargaste por última vez la exportación de tu propia barbería y registra un recordatorio persistente. Si han pasado 24 horas o nunca has exportado, te invita a generar una nueva desde este módulo. El aviso nunca bloquea ni revierte el cierre.</p>
      </section>
    </div>
  );
}
