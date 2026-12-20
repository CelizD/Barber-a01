"use client";

import { useEffect, useState } from "react";
import { Database, GitBranch } from "lucide-react";

interface BackupRow {
  id: string;
  label: string;
  type: string;
  status: string;
  sizeKb: number;
  tablesCount: number;
  checksumSha256: string;
  createdAt: string;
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

  async function load() {
    const res = await fetch("/api/admin/backups");
    if (res.ok) {
      const d = await res.json();
      setBackups(d.backups ?? []);
      setReleases(d.releases ?? []);
    }
  }

  useEffect(() => {
    void load();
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
      if (res.ok) await load();
    } finally {
      setBusy(false);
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
            Backups Verificados (SHA-256)
          </h2>
          <p className="text-xs text-[#86868b] mt-1">
            Ejecuta un punto de control verificado con tamaño real de PostgreSQL, conteo de tablas y
            checksum SHA-256.
          </p>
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
            disabled={busy}
            className="btn-apple-white px-5 py-2 rounded-full text-xs"
          >
            {busy ? "Verificando DB..." : "Ejecutar snapshot ahora"}
          </button>
        </form>

        <div className="border-y border-white/[0.1] divide-y divide-white/[0.08] text-xs">
          {backups.length === 0 ? (
            <p className="py-5 text-[#86868b]">Sin snapshots registrados aún.</p>
          ) : (
            backups.map((b) => (
              <div key={b.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-[#f5f5f7]">{b.label}</p>
                  <p className="text-[11px] text-[#86868b] font-mono">
                    {b.tablesCount} tablas · {b.sizeKb} KB · SHA-256: {b.checksumSha256.slice(0, 16)}…
                  </p>
                </div>
                <span className="text-[11px] text-emerald-400">
                  {b.status} · {new Date(b.createdAt).toLocaleString("es-MX")}
                </span>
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
