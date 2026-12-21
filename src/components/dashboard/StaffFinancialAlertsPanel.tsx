"use client";
import { useState } from "react";
type FinancialCase = {
  id: string;
  tenantId: string;
  tenantName: string;
  referenceType: string;
  referenceId: string;
  kind: string;
  status: string;
  reason: string;
  evidence: { detail?: string };
  updatedAt: string;
};
type Execution = {
  id: string;
  tenantName: string;
  referenceId: string;
  amountCents: number;
  state: string;
};
export function StaffFinancialAlertsPanel({ canResolve }: { canResolve: boolean }) {
  const [cases, setCases] = useState<FinancialCase[]>([]),
    [executions, setExecutions] = useState<Execution[]>([]);
  const [selected, setSelected] = useState<FinancialCase | null>(null),
    [loaded, setLoaded] = useState(false);
  const [note, setNote] = useState(""),
    [password, setPassword] = useState(""),
    [code, setCode] = useState(""),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  async function load() {
    setBusy(true);
    try {
      const r = await fetch("/api/admin/financial-alerts", { cache: "no-store" });
      if (!r.ok) throw Error();
      const d = await r.json();
      setCases(d.cases);
      setExecutions(d.executions);
      setLoaded(true);
    } catch {
      setMessage("No se pudieron consultar los expedientes.");
    } finally {
      setBusy(false);
    }
  }
  async function resolve() {
    if (!selected || !canResolve || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const r = await fetch("/api/admin/financial-alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          caseId: selected.id,
          tenantId: selected.tenantId,
          updatedAt: selected.updatedAt,
          note,
          password,
          code,
        }),
      });
      const d = await r.json();
      if (!r.ok) {
        setMessage(d.error ?? "No se confirmó");
        return;
      }
      setMessage("Expediente resuelto con evidencia verificada.");
      setSelected(null);
      setNote("");
      await load();
    } catch {
      setMessage("No se confirmó la resolución; actualiza.");
    } finally {
      setPassword("");
      setCode("");
      setBusy(false);
    }
  }
  return (
    <section className="surface-card rounded-xl p-4 mb-4 space-y-3">
      <div className="flex justify-between items-center">
        <h2 className="font-semibold">Investigación financiera</h2>
        <button className="btn-ghost rounded px-3 py-2" disabled={busy} onClick={() => void load()}>
          {loaded ? "Actualizar" : "Consultar expedientes"}
        </button>
      </div>
      {message && (
        <p role="status" className="text-sm text-amber-300">
          {message}
        </p>
      )}
      {loaded && !cases.length && !executions.length && (
        <p className="text-sm">No hay expedientes pendientes.</p>
      )}
      {executions.map((e) => (
        <div key={e.id} className="border border-amber-500/30 rounded p-3 text-sm">
          <p>
            {e.tenantName} · {e.referenceId.slice(0, 8)} · {(e.amountCents / 100).toFixed(2)} MXN
          </p>
          <p className="text-amber-300">
            {e.state} · No repetir la devolución; investigación requerida.
          </p>
        </div>
      ))}
      {cases.map((c) => (
        <div
          key={c.id}
          className="flex justify-between gap-3 border-b border-white/10 py-2 text-sm"
        >
          <div>
            <p>
              {c.tenantName} · {c.kind} · {c.referenceId.slice(0, 8)}
            </p>
            <p>{c.evidence.detail ?? c.reason}</p>
          </div>
          {canResolve && c.kind === "DISCREPANCY" && (
            <button
              disabled={busy}
              className="underline"
              onClick={() => {
                setSelected(c);
                setNote("");
                setPassword("");
                setCode("");
              }}
            >
              Investigar
            </button>
          )}
        </div>
      ))}
      {selected && (
        <div className="border border-white/10 p-3 rounded space-y-2">
          <h3>Resolver expediente {selected.id.slice(0, 8)}</h3>
          <p className="text-xs">
            Solo se cierra si el proveedor, el estado y el diario coinciden. No mueve dinero ni
            modifica importes.
          </p>
          <textarea
            aria-label="Resultado de investigación"
            placeholder="Resultado de investigación"
            className="input-dark w-full rounded p-2"
            value={note}
            maxLength={400}
            onChange={(e) => setNote(e.target.value)}
          />
          <input
            aria-label="Contraseña actual"
            type="password"
            autoComplete="current-password"
            placeholder="Contraseña actual"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="input-dark w-full rounded p-2"
          />
          <input
            aria-label="Código MFA"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="Código MFA"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, ""))}
            className="input-dark w-full rounded p-2"
          />
          <div className="flex gap-2">
            <button
              className="btn-gold rounded px-3 py-2"
              disabled={busy || note.trim().length < 5 || !password || code.length !== 6}
              onClick={() => void resolve()}
            >
              Resolver investigación
            </button>
            <button
              className="btn-ghost rounded px-3 py-2"
              disabled={busy}
              onClick={() => {
                setSelected(null);
                setPassword("");
                setCode("");
              }}
            >
              Cancelar
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
