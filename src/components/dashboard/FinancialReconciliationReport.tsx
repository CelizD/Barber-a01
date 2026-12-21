"use client";

import { useState } from "react";
type Account = { id: string; provider: string; remoteAccountId: string };
type Summary = {
  currency: string;
  method: string;
  providerAccountId: string | null;
  captures: string;
  refunds: string;
  adjustments: string;
  net: string;
  entries: string;
};
type Issue = {
  referenceType: string;
  referenceId: string;
  state: string | null;
  provider: string | null;
  providerAccountId: string | null;
  currency: string | null;
  expectedCents: number | null;
  capturedCents: string;
  refundedCents: string;
  flags: string[];
};
type Report = {
  tenant: { id: string; name: string; timezone: string };
  period: { from: string; to: string; account: string };
  accounts: Account[];
  summary: Summary[];
  issues: Issue[];
  issueTotal: string;
  outstanding: { kind: string; state: string; count: string }[];
  audit: { action: string; count: string }[];
};
const flagNames: Record<string, string> = {
  MISSING_SUBJECT: "Referencia no encontrada",
  WRONG_SUBJECT_METHOD: "Medio de cobro incorrecto",
  MISSING_BINDING: "Sin vínculo verificable",
  BINDING_AMOUNT_MISMATCH: "Importe del enlace no coincide",
  LEDGER_SCOPE_MISMATCH: "Cuenta, proveedor o moneda no coinciden",
  CAPTURE_MISMATCH: "Cobro registrado no coincide",
  MISSING_CAPTURE: "Sin cobro en diario",
  OVER_REFUND: "Devoluciones mayores al cobro",
  REFUND_STATE_MISMATCH: "Estado de reembolso no coincide",
  CAPTURE_AFTER_OR_BEFORE_STATE: "Cobro con estado pendiente o cancelado",
};
const dateInput = (d: Date) =>
  d.getFullYear() +
  "-" +
  String(d.getMonth() + 1).padStart(2, "0") +
  "-" +
  String(d.getDate()).padStart(2, "0");
// Exact integer arithmetic even if totals exceed JavaScript's safe number range.
function money(cents: string | number, currency: string) {
  const n = BigInt(cents),
    abs = n < 0n ? -n : n;
  return (
    (n < 0n ? "−" : "") +
    new Intl.NumberFormat("es-MX").format(abs / 100n) +
    "." +
    String(abs % 100n).padStart(2, "0") +
    " " +
    currency
  );
}
export function FinancialReconciliationReport({ staff = false }: { staff?: boolean }) {
  const [open, setOpen] = useState(false),
    [data, setData] = useState<Report | null>(null);
  const [search, setSearch] = useState(""),
    [tenants, setTenants] = useState<{ id: string; name: string }[]>([]);
  const [tenantId, setTenantId] = useState(""),
    [account, setAccount] = useState("all");
  const [from, setFrom] = useState(() => dateInput(new Date(Date.now() - 6 * 86400000))),
    [to, setTo] = useState(() => dateInput(new Date()));
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const endpoint = staff
    ? "/api/admin/reconciliation-report"
    : "/api/payments/reconciliation-report";
  async function lookup() {
    setBusy(true);
    setMessage("");
    try {
      const r = await fetch(endpoint + "?" + new URLSearchParams({ lookup: "true", search }), {
        cache: "no-store",
      });
      if (!r.ok) throw Error();
      setTenants((await r.json()).tenants);
    } catch {
      setMessage("No se pudo consultar barberías.");
    } finally {
      setBusy(false);
    }
  }
  async function run(format: "json" | "journal_csv" | "issues_csv" | "audit_csv") {
    if (busy || !from || !to || (staff && !tenantId)) return;
    setBusy(true);
    setMessage("");
    try {
      const params = new URLSearchParams({
        from,
        to,
        account,
        format,
        ...(staff ? { tenantId } : {}),
      });
      const r = await fetch(endpoint + "?" + params, { cache: "no-store" });
      if (!r.ok) {
        setMessage((await r.json().catch(() => null))?.error ?? "No se confirmó la consulta.");
        return;
      }
      if (format === "json") setData(await r.json());
      else {
        const url = URL.createObjectURL(await r.blob());
        const a = document.createElement("a");
        a.href = url;
        a.download = "barbertheus-" + format.replace("_csv", "") + "-" + from + "-" + to + ".csv";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      setMessage("No se confirmó la consulta.");
    } finally {
      setBusy(false);
    }
  }
  const accountName = (id: string | null) =>
    id
      ? (data?.accounts.find((a) => a.id === id)?.remoteAccountId ?? id.slice(0, 8))
      : "Sin cuenta vinculada";
  return (
    <section className="surface-card border border-white/10 rounded-lg p-4 space-y-3">
      <div className="flex justify-between gap-2 items-center">
        <h3 className="font-semibold">Reporte de conciliación</h3>
        <button
          type="button"
          className="btn-ghost rounded px-3 py-2 text-sm"
          onClick={() => setOpen(!open)}
        >
          {open ? "Cerrar" : "Abrir reporte"}
        </button>
      </div>
      {open && (
        <>
          {staff && (
            <div className="grid sm:grid-cols-2 gap-2">
              <label className="text-xs">
                Buscar barbería
                <div className="flex gap-2">
                  <input
                    className="input-dark rounded p-2 w-full"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    maxLength={80}
                  />
                  <button
                    type="button"
                    disabled={busy}
                    className="btn-ghost rounded px-2"
                    onClick={() => void lookup()}
                  >
                    Buscar
                  </button>
                </div>
              </label>
              <label className="text-xs">
                Barbería
                <select
                  className="input-dark rounded p-2 w-full"
                  value={tenantId}
                  onChange={(e) => {
                    setTenantId(e.target.value);
                    setAccount("all");
                    setData(null);
                  }}
                >
                  <option value="">Seleccionar</option>
                  {tenants.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <div className="grid sm:grid-cols-3 gap-2">
            <label className="text-xs">
              Desde
              <input
                className="input-dark rounded p-2 w-full"
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </label>
            <label className="text-xs">
              Hasta
              <input
                className="input-dark rounded p-2 w-full"
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </label>
            <label className="text-xs">
              Cuenta
              <select
                className="input-dark rounded p-2 w-full"
                value={account}
                onChange={(e) => setAccount(e.target.value)}
              >
                <option value="all">Todas</option>
                <option value="legacy">Sin cuenta vinculada</option>
                {data?.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.provider} · {a.remoteAccountId}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-gold rounded px-3 py-2"
              disabled={busy || (staff && !tenantId)}
              onClick={() => void run("json")}
            >
              Consultar
            </button>
            <button
              type="button"
              className="btn-ghost rounded px-3 py-2"
              disabled={busy || (staff && !tenantId)}
              onClick={() => void run("journal_csv")}
            >
              CSV diario
            </button>
            <button
              type="button"
              className="btn-ghost rounded px-3 py-2"
              disabled={busy || (staff && !tenantId)}
              onClick={() => void run("issues_csv")}
            >
              CSV incidencias
            </button>
            <button
              type="button"
              className="btn-ghost rounded px-3 py-2"
              disabled={busy || (staff && !tenantId)}
              onClick={() => void run("audit_csv")}
            >
              CSV auditoría
            </button>
          </div>
          <p className="text-xs text-[#a19d94]">
            Periodo de hasta 90 días. Los CSV incluyen hasta 5,000 registros completos; auditoría
            sin filtro de cuenta. No compara directamente con saldos bancarios ni mueve dinero.
          </p>
          {message && (
            <p className="text-amber-300 text-sm" role="status">
              {message}
            </p>
          )}
          {data && (
            <>
              <p className="text-sm">
                {data.tenant.name} · {data.period.from} a {data.period.to} · {data.tenant.timezone}{" "}
                ·{" "}
                {data.period.account === "all"
                  ? "Todas las cuentas"
                  : accountName(data.period.account === "legacy" ? null : data.period.account)}
              </p>
              <div className="overflow-x-auto">
                <table className="text-sm w-full whitespace-nowrap">
                  <thead>
                    <tr className="text-left text-xs text-[#a19d94]">
                      <th className="p-2">Método / cuenta</th>
                      <th className="p-2">Cobros</th>
                      <th className="p-2">Devoluciones</th>
                      <th className="p-2">Ajustes</th>
                      <th className="p-2">Neto local</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.summary.map((s) => (
                      <tr
                        key={s.currency + s.method + (s.providerAccountId ?? "")}
                        className="border-t border-white/10"
                      >
                        <td className="p-2">
                          {s.method} · {accountName(s.providerAccountId)}
                        </td>
                        <td className="p-2">{money(s.captures, s.currency)}</td>
                        <td className="p-2">{money(s.refunds, s.currency)}</td>
                        <td className="p-2">{money(s.adjustments, s.currency)}</td>
                        <td className="p-2">{money(s.net, s.currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!data.summary.length && (
                  <p className="text-sm py-2">Sin movimientos registrados.</p>
                )}
              </div>
              <div>
                <h4 className="font-medium">Incidencias locales ({data.issueTotal})</h4>
                <p className="text-xs text-[#a19d94]">
                  Incluye vínculos antiguos sin evidencia. Se muestran hasta 200; exporta para
                  revisar más. No confirma el estado del proveedor.
                </p>
                <div className="max-h-72 overflow-y-auto divide-y divide-white/10">
                  {data.issues.map((i) => (
                    <div key={i.referenceType + i.referenceId} className="py-2 text-sm">
                      <p>
                        {i.referenceType} · {i.referenceId.slice(0, 8)} ·{" "}
                        {i.state ?? "Sin referencia"}
                      </p>
                      <p className="text-amber-300">
                        {i.flags.map((f) => flagNames[f] ?? f).join(" · ")}
                      </p>
                      {i.currency && (
                        <p className="text-xs">
                          {money(i.capturedCents, i.currency)} cobrado ·{" "}
                          {money(i.refundedCents, i.currency)} devuelto
                        </p>
                      )}
                    </div>
                  ))}
                  {!data.issues.length && (
                    <p className="text-sm py-2">
                      Sin incidencias detectadas en el alcance seleccionado.
                    </p>
                  )}
                </div>
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <h4 className="font-medium">Trabajo pendiente actual (todas las cuentas)</h4>
                  {data.outstanding.map((o) => (
                    <p key={o.kind + o.state} className="text-xs py-1">
                      {o.kind} · {o.state}: {o.count}
                    </p>
                  ))}
                  {!data.outstanding.length && <p className="text-xs">Sin trabajos pendientes.</p>}
                </div>
                <div>
                  <h4 className="font-medium">Auditoría del periodo (todas las cuentas)</h4>
                  <div className="max-h-48 overflow-auto">
                    {data.audit.map((a) => (
                      <p key={a.action} className="text-xs py-1 break-all">
                        {a.action}: {a.count}
                      </p>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
