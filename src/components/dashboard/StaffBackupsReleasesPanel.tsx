"use client";

import { useEffect, useState } from "react";
import { Database, Download, GitBranch } from "lucide-react";

interface BackupRow {
  id: string;
  label: string;
  type: string;
  status: string;
  sizeKb: number;
  tablesCount: number;
  checksumSha256: string;
  createdAt: string;
  archiveBytes: number | null;
  archiveFormat: string | null;
  restoreVerifiedAt: string | null;
  failureCode: string | null;
}

interface ReleaseRow {
  id: string;
  version: string;
  environment: string;
  summary: string;
  deployedBy: string;
  createdAt: string;
}

export function StaffBackupsReleasesPanel() {
  const [backups, setBackups] = useState<BackupRow[]>([]);
  const [releases, setReleases] = useState<ReleaseRow[]>([]);
  const [backupLabel, setBackupLabel] = useState("Snapshot Manual Producción");
  const [version, setVersion] = useState("");
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [downloadsEnabled, setDownloadsEnabled] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  async function load() {
    const res = await fetch("/api/admin/backups");
    if (res.ok) {
      const d = await res.json();
      setBackups(d.backups ?? []);
      setEnabled(d.backupRequestsEnabled === true);
      setDownloadsEnabled(d.backupDownloadsEnabled === true);
      setReleases(d.releases ?? []);
    }
  }

  useEffect(() => {
    void load().catch(() => setFeedback("No se pudo consultar el estado de los respaldos."));
    const timer = setInterval(() => { void load().catch(() => {}); }, 15000);
    return () => clearInterval(timer);
  }, []);

  async function handleRunBackup(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/admin/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "backup", label: backupLabel }),
      });
      if (res.ok) { setFeedback("Solicitud en cola. Espera la ejecución y verificación del worker."); await load(); }
      else { const data = await res.json().catch(() => ({})); setFeedback(data.error ?? "No se pudo solicitar el respaldo."); }
    } catch {
      setFeedback("No se pudo solicitar el respaldo.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDownloadBackup(id: string) {
    if (downloadingId) return;
    setDownloadingId(id);
    setFeedback("");
    try {
      const res = await fetch(`/api/admin/backups/${encodeURIComponent(id)}/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || typeof data.url !== "string") {
        setFeedback(typeof data.error === "string" ? data.error : "No se pudo emitir la descarga temporal.");
        return;
      }
      const link = document.createElement("a");
      link.href = data.url;
      link.download = typeof data.filename === "string" ? data.filename : `backup-${id}.pgdump.enc`;
      link.rel = "noopener noreferrer";
      link.referrerPolicy = "no-referrer";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setFeedback("Enlace de descarga temporal emitido y auditado. Expira en cinco minutos.");
    } catch {
      setFeedback("No se pudo iniciar la descarga temporal.");
    } finally {
      setDownloadingId(null);
    }
  }

  async function handleLogRelease(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/admin/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "release", version, environment: "PRODUCTION", summary }),
      });
      if (res.ok) {
        setVersion("");
        setSummary("");
        await load();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-10">
      <section className="space-y-4">
        <div className="pb-4 border-b border-white/[0.1]">
          <h2 className="text-xl font-semibold tracking-[-0.025em] flex items-center gap-2">
            <Database className="h-5 w-5 text-[#d4b06a]" />
            Respaldos y recuperación
          </h2>
          <p className="text-xs text-[#86868b] mt-1">
            Solicita un respaldo cifrado de PostgreSQL. El estado se actualiza cuando el worker verifica el archivo. La verificación del archivo no equivale a una restauración probada.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-3 text-xs">
          <div className="rounded-xl border border-white/[0.08] p-3">
            <p className="text-[#86868b]">Almacenamiento objetivo</p>
            <p className="mt-1 font-semibold text-[#f5f5f7]">Cloudflare R2 privado</p>
          </div>
          <div className="rounded-xl border border-white/[0.08] p-3">
            <p className="text-[#86868b]">Frecuencia objetivo</p>
            <p className="mt-1 font-semibold text-[#f5f5f7]">Cada 6 horas</p>
          </div>
          <div className="rounded-xl border border-white/[0.08] p-3">
            <p className="text-[#86868b]">Retención objetivo</p>
            <p className="mt-1 font-semibold text-[#f5f5f7]">30 días · mínimo 2 copias</p>
          </div>
        </div>
        <div className="rounded-xl border border-amber-400/20 bg-amber-400/[0.05] p-3 text-xs leading-5 text-amber-100/80">
          Las descargas emiten enlaces R2 de solo lectura que expiran en cinco minutos y registran cada emisión en auditoría. Se descarga únicamente el archivo cifrado; la restauración desde esta interfaz permanece deshabilitada y los ensayos se ejecutan en un destino aislado.
        </div>

        <form onSubmit={handleRunBackup} className="flex flex-wrap gap-3">
          <input
            required
            value={backupLabel}
            onChange={(e) => setBackupLabel(e.target.value)}
            className="input-dark flex-1 min-w-[220px] rounded-xl px-3.5 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={busy || !enabled || backups.some(b => ["QUEUED", "RUNNING"].includes(b.status))}
            className="btn-apple-white px-5 py-2 rounded-full text-xs"
          >
            {busy ? "Solicitando..." : "Solicitar respaldo"}
          </button>
        </form>

        {!enabled && <p className="text-xs text-amber-300">Solicitudes desactivadas hasta configurar el worker externo.</p>}
        {feedback && <p role="status" className="text-xs text-[#a19d94]">{feedback}</p>}
        <div className="border-y border-white/[0.1] divide-y divide-white/[0.08] text-xs">
          {backups.length === 0 ? (
            <p className="py-5 text-[#86868b]">Sin snapshots registrados aún.</p>
          ) : (
            backups.map((b) => (
              <div key={b.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-[#f5f5f7]">{b.label}</p>
                  <p className="text-[11px] text-[#86868b] font-mono">
                    {b.status === "COMPLETED" && b.archiveBytes !== null ? `${(b.archiveBytes / 1024 / 1024).toFixed(2)} MB · SHA-256: ${b.checksumSha256.slice(0, 16)}…` : b.status === "LEGACY_UNVERIFIED" ? "Registro histórico sin archivo restaurable" : b.failureCode ?? "Sin archivo verificado"}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <span className={`text-[11px] ${b.status === "COMPLETED" ? "text-emerald-400" : b.status === "FAILED" ? "text-red-400" : "text-amber-300"}`}>
                    {({ COMPLETED: "Archivo verificado", QUEUED: "En cola", RUNNING: "En ejecución", FAILED: "Fallido", LEGACY_UNVERIFIED: "Histórico no verificado", RETENTION_PENDING: "Retención pendiente de reconciliar", EXPIRED: "Vencido y eliminado" } as Record<string, string>)[b.status] ?? b.status} · {new Date(b.createdAt).toLocaleString("es-MX")}
                    {b.restoreVerifiedAt && <span className="block">Ensayo restaurado: {new Date(b.restoreVerifiedAt).toLocaleString("es-MX")}</span>}
                  </span>
                  {downloadsEnabled && b.status === "COMPLETED" && b.archiveFormat === "PG_CUSTOM_AES256GCM_V1" && (
                    <button type="button" onClick={() => void handleDownloadBackup(b.id)} disabled={downloadingId !== null} className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-3 py-1.5 text-[11px] text-[#dfbe7a] disabled:opacity-50">
                      <Download className="h-3.5 w-3.5" /> {downloadingId === b.id ? "Preparando…" : "Descargar cifrado"}
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      <section className="space-y-4">
        <div className="pb-3 border-b border-white/[0.1]">
          <h3 className="text-lg font-semibold flex items-center gap-2">
            <GitBranch className="h-4 w-4 text-[#d4b06a]" />
            Historial de Versiones y Despliegues
          </h3>
        </div>

        <form onSubmit={handleLogRelease} className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <input
            required
            value={version}
            onChange={(e) => setVersion(e.target.value)}
            placeholder="v2.0.1"
            className="input-dark rounded-xl px-3.5 py-2 text-sm font-mono"
          />
          <input
            required
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Resumen de cambios desplegados"
            className="input-dark sm:col-span-2 rounded-xl px-3.5 py-2 text-sm"
          />
          <button type="submit" disabled={busy} className="btn-gold rounded-full text-xs py-2">
            Registrar versión
          </button>
        </form>

        <div className="border-y border-white/[0.1] divide-y divide-white/[0.08] text-xs">
          {releases.map((r) => (
            <div key={r.id} className="py-3.5 space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-mono font-semibold text-[#d4b06a]">
                  {r.version} · {r.environment}
                </span>
                <span className="text-[11px] text-[#86868b]">
                  {r.deployedBy} · {new Date(r.createdAt).toLocaleDateString("es-MX")}
                </span>
              </div>
              <p className="text-[#f5f5f7]/90">{r.summary}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
