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
  tenantId: string;
  provider: string;
  providerAccountId?: string | null;
  tenantName: string;
  referenceId: string;
  amountCents: number;
  state: string;
};
type AccountAlert = {
  id: string;
  tenantName: string;
  provider: string;
  healthStatus: string;
  refreshState: string;
  expiresAt: string | null;
};
type WebhookAlert = {
  id: string;
  tenantName: string | null;
  provider: string;
  status: string;
  attempts: number;
  lastHttpStatus: number | null;
};
export function StaffFinancialAlertsPanel({ canResolve }: { canResolve: boolean }) {
  const [cases, setCases] = useState<FinancialCase[]>([]),
    [executions, setExecutions] = useState<Execution[]>([]);
  const [accounts, setAccounts] = useState<AccountAlert[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookAlert[]>([]);
  const [selected, setSelected] = useState<FinancialCase | null>(null),
    [loaded, setLoaded] = useState(false);
  const [selectedExecution, setSelectedExecution] = useState<Execution | null>(null);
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
      setAccounts(d.accounts ?? []);
      setWebhooks(d.webhookAlerts ?? []);
      setLoaded(true);
    } catch {
      setMessage("No se pudieron consultar los expedientes.");
    } finally {
      setBusy(false);
    }
  }
  async function resolve() {
    if ((!selected && !selectedExecution) || !canResolve || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const r = await fetch("/api/admin/financial-alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          selectedExecution
            ? {
                action: "recheck_execution",
                executionId: selectedExecution.id,
                tenantId: selectedExecution.tenantId,
                password,
                code,
              }
            : {
                caseId: selected!.id,
                tenantId: selected!.tenantId,
                updatedAt: selected!.updatedAt,
                note,
                password,
                code,
              },
        ),
      });
      const d = await r.json();
      if (!r.ok) {
        setMessage(d.error ?? "No se confirmó");
        return;
      }
      setMessage(
        selectedExecution
          ? "Ejecución confirmada por el proveedor. Revisa separadamente la alerta contable."
          : "Expediente resuelto con evidencia verificada.",
      );
      setSelectedExecution(null);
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
      {loaded && !cases.length && !executions.length && !accounts.length && !webhooks.length && (
        <p className="text-sm">No hay expedientes pendientes.</p>
      )}
      {accounts.map((a) => (
        <div key={a.id} className="border border-amber-500/30 rounded p-3 text-sm">
          <p>
            {a.tenantName} · {a.provider} · Cuenta {a.id.slice(0, 8)}
          </p>
          <p className="text-amber-300">
            {a.healthStatus === "RECONNECT_REQUIRED" || a.refreshState === "RECONNECT"
              ? "Requiere reconexión del dueño"
              : a.healthStatus === "CHECK_FAILED"
                ? "Consulta al proveedor fallida"
                : "Credencial próxima a vencer o en renovación"}
          </p>
          {a.expiresAt && <p>Vence: {new Date(a.expiresAt).toLocaleDateString("es-MX")}</p>}
        </div>
      ))}
      {webhooks.map((w) => (
        <div key={w.id} className="border border-amber-500/30 rounded p-3 text-sm">
          <p>
            {w.tenantName ?? "Plataforma / sin cuenta vinculada"} · {w.provider} · Evento{" "}
            {w.id.slice(0, 8)}
          </p>
          <p className="text-amber-300">
            {w.status === "DEAD"
              ? "Revisión manual requerida"
              : "Reintento de conciliación pendiente"}{" "}
            · Intentos {w.attempts}/6
            {w.lastHttpStatus ? " · HTTP " + w.lastHttpStatus : ""}
          </p>
        </div>
      ))}
      {executions.map((e) => (
        <div key={e.id} className="border border-amber-500/30 rounded p-3 text-sm">
          <p>
            {e.tenantName} · {e.referenceId.slice(0, 8)} · {(e.amountCents / 100).toFixed(2)} MXN
          </p>
          <p className="text-amber-300">
            {e.state} ·{" "}
            {e.providerAccountId
              ? "Cuenta " + e.providerAccountId.slice(0, 8) + " · "
              : "Histórico · "}
            No repetir la devolución; investigación requerida.
          </p>
          {canResolve && (
            <button
              disabled={busy}
              className="underline mt-2"
              onClick={() => {
                setSelectedExecution(e);
                setSelected(null);
                setPassword("");
                setCode("");
              }}
            >
              Reconsultar proveedor
            </button>
          )}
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
                setSelectedExecution(null);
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
      {(selected || selectedExecution) && (
        <div className="border border-white/10 p-3 rounded space-y-2">
          <h3>
            {selectedExecution
              ? "Reconsultar ejecución " + selectedExecution.id.slice(0, 8)
              : "Resolver expediente " + selected!.id.slice(0, 8)}
          </h3>
          <p className="text-xs">
            {selectedExecution
              ? "Consulta de solo lectura al proveedor. Si no se prueba el ID exacto, permanecerá bloqueada."
              : "Solo se cierra si el proveedor, el estado y el diario coinciden. No mueve dinero ni modifica importes."}
          </p>
          {!selectedExecution && (
            <textarea
              aria-label="Resultado de investigación"
              placeholder="Resultado de investigación"
              className="input-dark w-full rounded p-2"
              value={note}
              maxLength={400}
              onChange={(e) => setNote(e.target.value)}
            />
          )}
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
              disabled={
                busy ||
                (!selectedExecution && note.trim().length < 5) ||
                !password ||
                code.length !== 6
              }
              onClick={() => void resolve()}
            >
              {selectedExecution ? "Verificar ejecución" : "Resolver investigación"}
            </button>
            <button
              className="btn-ghost rounded px-3 py-2"
              disabled={busy}
              onClick={() => {
                setSelected(null);
                setSelectedExecution(null);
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
