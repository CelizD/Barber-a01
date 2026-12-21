"use client";
import { useEffect, useState } from "react";
type Item = {
  id: string;
  saleId: string;
  kind: string;
  benefitName: string;
  pointsSpent: number;
  discountCents: number;
  createdAt: string;
  imported: boolean;
  clientName: string | null;
  cashierName: string | null;
  paymentStatus: string;
  refundedCents: number;
};
export function LoyaltyRedemptionHistory({
  refreshKey,
  money,
  locale,
}: {
  refreshKey: string;
  money: (n: number) => string;
  locale: string;
}) {
  const [page, setPage] = useState(0),
    [items, setItems] = useState<Item[]>([]),
    [more, setMore] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError("");
      setItems([]);
      setMore(false);
      try {
        const r = await fetch("/api/pos/loyalty/history?page=" + page, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!r.ok) throw Error();
        const data = await r.json();
        if (!controller.signal.aborted) {
          setItems(data.items);
          setMore(data.hasMore);
        }
      } catch {
        if (!controller.signal.aborted) setError("No se pudo cargar el historial de canjes.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [page, refreshKey, reload]);
  return (
    <section className="surface-card rounded-xl overflow-hidden">
      <div className="px-6 py-4 flex items-center justify-between border-b border-white/10">
        <h3 className="font-serif text-xl font-semibold">Historial de canjes</h3>
        <button
          type="button"
          onClick={() => setReload((n) => n + 1)}
          disabled={loading}
          className="btn-ghost rounded px-3 py-2 text-xs"
        >
          Actualizar
        </button>
      </div>
      {loading ? (
        <p className="p-4 text-xs text-[#a19d94]">Cargando…</p>
      ) : error ? (
        <p role="alert" className="p-4 text-sm text-amber-300">
          {error}
        </p>
      ) : !items.length ? (
        <p className="p-4 text-sm text-[#a19d94]">No hay canjes registrados en esta página.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="text-left w-full text-xs">
            <thead className="text-[#a19d94]">
              <tr>
                {["Fecha / folio", "Cliente", "Beneficio", "Cajero", "Descuento", "Estado"].map(
                  (h) => (
                    <th className="px-4 py-3" key={h}>
                      {h}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/10">
              {items.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-3">
                    {new Date(r.createdAt).toLocaleString(locale)}
                    <div className="text-[#a19d94]">Venta {r.saleId.slice(0, 8)}</div>
                  </td>
                  <td className="px-4 py-3">{r.clientName ?? "Perfil no disponible"}</td>
                  <td className="px-4 py-3">
                    {r.benefitName}
                    <div className="text-[#a19d94]">
                      {r.kind === "COUPON" ? "Cupón" : r.pointsSpent + " puntos"}
                      {r.imported ? " · Histórico" : ""}
                    </div>
                  </td>
                  <td className="px-4 py-3">{r.cashierName ?? "No disponible"}</td>
                  <td className="px-4 py-3 text-emerald-300">{money(r.discountCents)}</td>
                  <td className="px-4 py-3">
                    {r.paymentStatus === "REFUNDED"
                      ? "Reembolsada"
                      : r.paymentStatus === "PAID"
                        ? "Canje aplicado"
                        : r.paymentStatus}
                    {r.refundedCents > 0 && (
                      <div className="text-amber-300">Reembolso: {money(r.refundedCents)}</div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex items-center justify-between px-4 py-3 text-xs">
        <button
          type="button"
          disabled={!page || loading}
          onClick={() => setPage((p) => p - 1)}
          className="btn-ghost rounded px-3 py-2"
        >
          Anterior
        </button>
        <span>Página {page + 1}</span>
        <button
          type="button"
          disabled={!more || loading}
          onClick={() => setPage((p) => p + 1)}
          className="btn-ghost rounded px-3 py-2"
        >
          Siguiente
        </button>
      </div>
    </section>
  );
}
