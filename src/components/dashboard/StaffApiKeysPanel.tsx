"use client";

import { useEffect, useState } from "react";
import { Copy, KeyRound } from "lucide-react";

interface ApiKeyRow {
  id: string;
  tenantName: string;
  name: string;
  keyPrefix: string;
  rateLimitPerMin: number;
  isActive: boolean;
  createdAt: string;
}

export function StaffApiKeysPanel({
  tenants,
}: {
  tenants: { id: string; name: string }[];
}) {
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [tenantId, setTenantId] = useState(tenants[0]?.id ?? "");
  const [name, setName] = useState("");
  const [rateLimitPerMin, setRateLimitPerMin] = useState(60);
  const [plainKeyOnce, setPlainKeyOnce] = useState<string | null>(null);

  async function load() {
    const res = await fetch("/api/admin/api-keys");
    if (res.ok) {
      const d = await res.json();
      setKeys(d.keys ?? []);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId) return;
    setPlainKeyOnce(null);
    const res = await fetch("/api/admin/api-keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId, name, rateLimitPerMin }),
    });
    const d = await res.json();
    if (res.ok && d.plainKeyOnce) {
      setPlainKeyOnce(d.plainKeyOnce);
      setName("");
      await load();
    }
  }

  async function toggleKey(id: string, isActive: boolean) {
    await fetch("/api/admin/api-keys", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, isActive }),
    });
    await load();
  }

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-white/[0.1]">
        <h2 className="text-xl font-semibold tracking-[-0.025em] flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-[#d4b06a]" />
          API Management y Claves Empresariales
        </h2>
        <p className="text-xs text-[#86868b] mt-1">
          Genera claves <span className="font-mono">vb_live_...</span> con hash SHA-256 y límite de
          peticiones por minuto por barbería.
        </p>
      </div>

      <form onSubmit={handleCreate} className="grid grid-cols-1 sm:grid-cols-4 gap-3 pb-6 border-b border-white/[0.1]">
        <select
          value={tenantId}
          onChange={(e) => setTenantId(e.target.value)}
          className="input-dark rounded-xl px-3 py-2.5 text-xs"
        >
          {tenants.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <input
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Nombre (ej. Integración ERP)"
          className="input-dark rounded-xl px-3.5 py-2.5 text-sm"
        />
        <input
          type="number"
          min={10}
          max={5000}
          value={rateLimitPerMin}
          onChange={(e) => setRateLimitPerMin(Number(e.target.value))}
          title="Peticiones por minuto"
          className="input-dark rounded-xl px-3.5 py-2.5 text-sm"
        />
        <button type="submit" className="btn-apple-white rounded-full text-xs py-2.5">
          Generar API Key
        </button>
      </form>

      {plainKeyOnce && (
        <div className="border-y border-emerald-500/35 bg-emerald-500/[0.06] py-4 px-4 space-y-2 text-xs">
          <p className="font-semibold text-emerald-300">
            Copia tu clave ahora (solo se muestra una única vez; en DB solo se guarda su hash SHA-256):
          </p>
          <div className="flex items-center gap-2">
            <code className="font-mono text-[#f5f5f7] bg-black/60 px-3 py-2 rounded-lg flex-1 truncate select-all">
              {plainKeyOnce}
            </code>
            <button
              type="button"
              onClick={() => navigator.clipboard?.writeText(plainKeyOnce)}
              className="btn-ghost px-3 py-2 rounded-full text-xs flex items-center gap-1"
            >
              <Copy className="h-3.5 w-3.5" />
              Copiar
            </button>
          </div>
        </div>
      )}

      <div className="border-y border-white/[0.1] divide-y divide-white/[0.08] text-xs">
        {keys.length === 0 ? (
          <p className="py-6 text-[#86868b]">Sin API Keys generadas aún.</p>
        ) : (
          keys.map((k) => (
            <div key={k.id} className="py-3.5 flex items-center justify-between gap-3">
              <div>
                <p className="font-semibold text-[#f5f5f7]">
                  {k.name} <span className="text-[#86868b] font-normal">· {k.tenantName}</span>
                </p>
                <p className="text-[11px] text-[#86868b] font-mono mt-0.5">
                  {k.keyPrefix} · {k.rateLimitPerMin} req/min
                </p>
              </div>
              <button
                type="button"
                onClick={() => toggleKey(k.id, !k.isActive)}
                className={`px-3 py-1 rounded-full text-[11px] border ${
                  k.isActive
                    ? "border-emerald-500/30 text-emerald-300"
                    : "border-red-500/30 text-red-300"
                }`}
              >
                {k.isActive ? "Activa" : "Revocada"}
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
