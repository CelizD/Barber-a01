"use client";
import { useEffect, useState } from "react";

type Claim = { id: string; email: string; clientName: string; requestedAt: string };
export function ClientHistoryReviewPanel() {
  const [claims, setClaims] = useState<Claim[]>([]);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  async function load() {
    try {
      const res = await fetch("/api/tenant/client-history-claims", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "No disponible");
      setClaims(data.claims);
    } catch (err) { setMessage(err instanceof Error ? err.message : "No disponible"); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  async function review(id: string, decision: "APPROVE" | "REJECT") {
    setBusy(true); setMessage("");
    try {
      const res = await fetch("/api/tenant/client-history-claims", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ claimId: id, decision, identityChecked: !!checked[id] }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "No se pudo revisar");
      setClaims(previous => previous.filter(row => row.id !== id));
      setMessage(decision === "APPROVE" ? "Historial vinculado." : "Solicitud rechazada.");
    } catch (err) { setMessage(err instanceof Error ? err.message : "Intenta de nuevo"); }
    finally { setBusy(false); }
  }
  return <section className="space-y-3 rounded-xl border border-[#424242] p-4">
    <h2 className="font-semibold">Solicitudes de recuperación de historial</h2>
    {loading ? <p className="text-sm">Cargando…</p> : claims.length === 0 && <p className="text-sm">No hay solicitudes pendientes.</p>}
    {claims.map(row => <div key={row.id} className="space-y-2 rounded-md border p-3">
      <p className="font-medium">{row.clientName}</p><p className="text-sm">{row.email}</p>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!checked[row.id]} onChange={e => setChecked(prev => ({ ...prev, [row.id]: e.target.checked }))} /> Confirmé la identidad por un canal independiente.</label>
      <div className="flex gap-2"><button disabled={busy || !checked[row.id]} className="rounded-md border px-3 py-2 text-sm" onClick={() => void review(row.id, "APPROVE")}>Aprobar</button>
      <button disabled={busy} className="rounded-md border px-3 py-2 text-sm" onClick={() => void review(row.id, "REJECT")}>Rechazar</button></div>
    </div>)}
    {message && <p role="status" className="text-sm">{message}</p>}
  </section>;
}
