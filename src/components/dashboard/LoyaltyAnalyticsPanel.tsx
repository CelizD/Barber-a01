"use client";
import { useEffect, useState } from "react";
import type { Report } from "@/modules/loyalty/analytics";
const ratio = (n: number, d: number) => (d ? ((100 * n) / d).toFixed(1) + "%" : "—");
const money = (n: number | string, currency: string) => {
  // The journal uses centavos independently of the currency's default display precision.
  const value = BigInt(n),
    abs = value < BigInt(0) ? -value : value;
  const formatted = new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
    .formatToParts(abs / BigInt(100))
    .map((part) =>
      part.type === "fraction" ? String(abs % BigInt(100)).padStart(2, "0") : part.value,
    )
    .join("");
  return value < BigInt(0) ? "-" + formatted : formatted;
};
function Metrics({ report: r }: { report: Report }) {
  const items = [
    ["Inscritos", r.enrolled],
    ["Verificados actualmente", r.verified],
    ["Clientes activos", r.activeClients],
    ["Retención vs. periodo anterior", ratio(r.retainedClients, r.previousClients)],
    ["Clientes con 2+ compras", ratio(r.repeatClients, r.activeClients)],
    ["Compras por cliente", r.activeClients ? (r.purchases / r.activeClients).toFixed(1) : "—"],
    ["Capturado POS", money(r.grossCents, r.currency)],
    ["Reembolsos POS", money(r.refundCents, r.currency)],
    ["Ingreso neto POS", money(r.netCents, r.currency)],
    ["Ingreso neto de canjes", money(r.redemptionNetCents, r.currency)],
    ["Descuento nominal", money(r.nominalDiscountCents, r.currency)],
    ["Canjes", r.redemptionCount],
    ["Puntos ganados / canjeados", r.pointsEarned + " / " + r.pointsSpent],
    ["Puntos revertidos", r.pointsReversed],
    ["Puntos caducados", r.pointsExpired],
    ["Referidos premiados", r.qualifiedReferrals],
    ["Envíos aceptados", r.campaignAccepted],
    ["Simulados / fallidos o inciertos", r.campaignSandbox + " / " + r.campaignFailed],
  ];
  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {items.map(([label, v]) => (
          <div key={label} className="rounded-lg border border-white/10 px-3 py-4">
            <p className="text-xs text-[#a19d94]">{label}</p>
            <p className="text-lg font-semibold mt-1 break-words">{v}</p>
          </div>
        ))}
      </div>
      {(r.currencyMismatch > 0 || r.refundMismatch > 0) && (
        <p role="alert" className="text-sm text-amber-300">
          {r.currencyMismatch} compras excluidas por discrepancia de moneda; {r.refundMismatch} por
          reembolso inconsistente.
        </p>
      )}
    </>
  );
}
type OwnerData = { from: string; to: string; report: Report };
type Shop = {
  id: string;
  name: string;
  status: string;
  analytics: boolean;
  campaigns: boolean;
  wallet: boolean;
  report: Report;
};
type Global = { currency: string; shops: number } & Record<
  Exclude<keyof Report, "currency">,
  string
>;
type StaffData = {
  from: string;
  to: string;
  global: Global[];
  shops: Shop[];
  hasMore: boolean;
  audit: { action: string; shop: string | null; createdAt: string }[];
};
export function LoyaltyAnalyticsPanel({ staff = false }: { staff?: boolean }) {
  const [days, setDays] = useState("30"),
    [page, setPage] = useState(0),
    [tenant, setTenant] = useState(""),
    [data, setData] = useState<OwnerData | StaffData | null>(null),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0);
  const url =
    (staff ? "/api/admin/loyalty" : "/api/marketing/loyalty/analytics") +
    "?days=" +
    days +
    (staff ? "&page=" + page + (tenant ? "&tenantId=" + tenant : "") : "");
  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { signal: controller.signal, cache: "no-store" })
      .then(async (r) => {
        const v = await r.json();
        if (!r.ok) throw Error(v.error);
        if (!controller.signal.aborted) {
          setData(v);
          setError("");
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setError(e.message);
          setData(null);
        }
      });
    return () => controller.abort();
  }, [url, revision]);
  function reload() {
    setData(null);
    setError("");
    setRevision((v) => v + 1);
  }
  return (
    <section className="surface-card rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-serif text-xl font-semibold">
          {staff ? "Fidelización global" : "Analítica de fidelización"}
        </h2>
        <div className="flex items-center gap-2">
          <label className="text-xs">
            Periodo{" "}
            <select
              className="input-dark rounded p-2"
              value={days}
              onChange={(e) => {
                setData(null);
                setDays(e.target.value);
                setPage(0);
              }}
            >
              <option value="30">30 días</option>
              <option value="90">90 días</option>
            </select>
          </label>
          <button type="button" className="btn-ghost rounded px-3 py-2 text-xs" onClick={reload}>
            Actualizar
          </button>
          {data && (
            <a className="btn-gold rounded px-3 py-2 text-xs" href={url + "&format=csv"}>
              {staff ? "CSV de esta página" : "Exportar CSV"}
            </a>
          )}
        </div>
      </div>
      {error && (
        <p role="alert" className="text-sm text-amber-300">
          {error}
        </p>
      )}
      {!data && !error && (
        <p role="status" className="text-sm text-[#a19d94]">
          Cargando indicadores…
        </p>
      )}
      {data && (
        <p className="text-xs text-[#a19d94]">
          {new Date(data.from).toLocaleDateString("es-MX")} –{" "}
          {new Date(data.to).toLocaleDateString("es-MX")} · Compras POS con captura confirmada;
          descuentos nominales, sin estimación de utilidad ni atribución a una campaña.
        </p>
      )}
      {data && "report" in data && <Metrics report={data.report} />}
      {data && "shops" in data && (
        <>
          {tenant && (
            <button
              type="button"
              className="btn-ghost rounded px-3 py-2 text-sm"
              onClick={() => {
                setData(null);
                setTenant("");
                setPage(0);
              }}
            >
              Ver todas las barberías
            </button>
          )}
          <div className="grid gap-3 md:grid-cols-2">
            {data.global.map((g) => (
              <div key={g.currency} className="border border-white/10 rounded-lg p-3 space-y-1">
                <p className="text-sm font-semibold">
                  {g.currency} · {g.shops} barberías
                </p>
                <p className="text-2xl">{money(g.netCents, g.currency)}</p>
                <p className="text-xs text-[#a19d94]">
                  {g.enrolled} inscritos · {g.activeClients} activos · retención{" "}
                  {ratio(Number(g.retainedClients), Number(g.previousClients))} ·{" "}
                  {g.redemptionCount} canjes · {g.campaignAccepted} aceptados
                </p>
                <p className="text-xs text-[#a19d94]">
                  {g.purchases} compras · {g.pointsEarned} puntos ganados · {g.pointsSpent}{" "}
                  canjeados · {g.pointsReversed} revertidos · {g.pointsExpired} caducados
                </p>
                <p className="text-xs text-[#a19d94]">
                  {money(g.grossCents, g.currency)} capturado · {money(g.refundCents, g.currency)}{" "}
                  reembolsado · {money(g.nominalDiscountCents, g.currency)} descuento nominal
                </p>
                {(Number(g.currencyMismatch) > 0 || Number(g.refundMismatch) > 0) && (
                  <p role="alert" className="text-xs text-amber-300">
                    {g.currencyMismatch} discrepancias de moneda · {g.refundMismatch} reembolsos
                    inconsistentes
                  </p>
                )}
              </div>
            ))}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead>
                <tr className="text-[#a19d94] border-b border-white/10">
                  <th className="py-2">Barbería</th>
                  <th>Estado</th>
                  <th>Inscritos</th>
                  <th>Retención</th>
                  <th>Neto POS</th>
                  <th>Plan (A/C/W)</th>
                </tr>
              </thead>
              <tbody>
                {data.shops.map((s) => (
                  <tr key={s.id} className="border-b border-white/10">
                    <td className="py-2">
                      <button
                        type="button"
                        className="text-[#dfbe7a] text-left"
                        onClick={() => {
                          setData(null);
                          setTenant(s.id);
                          setPage(0);
                        }}
                      >
                        {s.name}
                      </button>
                    </td>
                    <td>{s.status}</td>
                    <td>{s.report.enrolled}</td>
                    <td>{ratio(s.report.retainedClients, s.report.previousClients)}</td>
                    <td>{money(s.report.netCents, s.report.currency)}</td>
                    <td>
                      {[s.analytics, s.campaigns, s.wallet].map((v) => (v ? "✓" : "—")).join(" / ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {tenant && data.shops[0] && <Metrics report={data.shops[0].report} />}
          {data.shops.length === 0 && <p role="status">No hay barberías en esta página.</p>}
          <p className="text-xs text-[#a19d94]">A: analítica · C: campañas · W: emisión Wallet</p>
          {!tenant && (
            <div className="flex gap-2">
              <button
                className="btn-ghost px-3 py-2"
                disabled={page === 0}
                onClick={() => {
                  setData(null);
                  setPage((p) => p - 1);
                }}
              >
                Anterior
              </button>
              <button
                className="btn-ghost px-3 py-2"
                disabled={!data.hasMore}
                onClick={() => {
                  setData(null);
                  setPage((p) => p + 1);
                }}
              >
                Siguiente
              </button>
            </div>
          )}
          {data.audit.length > 0 && (
            <div className="space-y-2">
              <h3 className="font-semibold">Auditoría de fidelización</h3>
              {data.audit.map((a, i) => (
                <div className="text-xs border-b border-white/10 py-2 break-words" key={i}>
                  {new Date(a.createdAt).toLocaleString("es-MX")} · {a.shop ?? "Global"} ·{" "}
                  {a.action}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
