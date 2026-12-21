"use client";
import { useState } from "react";
import type { LoyaltyWallet } from "@/modules/loyalty/service";
export function LoyaltyPreferences({
  wallet,
  onSaved,
}: {
  wallet: LoyaltyWallet;
  onSaved: () => Promise<void>;
}) {
  const [opt, setOpt] = useState(wallet.preferences?.campaignOptIn ?? false);
  const [month, setMonth] = useState(wallet.preferences?.birthMonth ?? 0);
  const [day, setDay] = useState(wallet.preferences?.birthDay ?? 0);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const r = await fetch("/api/client/loyalty/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: wallet.tenantId,
          clientId: wallet.clientId,
          campaignOptIn: opt,
          birthMonth: month || null,
          birthDay: day || null,
        }),
      });
      if (!r.ok) throw Error((await r.json()).error);
      await onSaved();
      setFeedback("Preferencias guardadas.");
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : "Error de conexión");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="space-y-2">
      <summary className="cursor-pointer text-sm">Cumpleaños y preferencias de campañas</summary>
      <form onSubmit={save} className="space-y-3 p-2 text-sm">
        <label className="flex gap-2 items-center">
          <input type="checkbox" checked={opt} onChange={(e) => setOpt(e.target.checked)} />
          Acepto recompensas de cumpleaños y avisos de recuperación en mi monedero.
        </label>
        <p className="text-xs text-[#a19d94]">
          Fecha opcional: solo mes y día, sin año de nacimiento. Puedes quitarla y desactivar los
          avisos.
        </p>
        <div className="grid grid-cols-2 gap-2">
          <label>
            Mes
            <select
              className="input-dark w-full rounded p-2"
              value={month}
              onChange={(e) => {
                setMonth(Number(e.target.value));
                setDay(0);
              }}
            >
              <option value={0}>Sin indicar</option>
              {Array.from({ length: 12 }, (_, i) => (
                <option key={i} value={i + 1}>
                  {new Intl.DateTimeFormat("es-MX", { month: "long", timeZone: "UTC" }).format(
                    new Date(Date.UTC(2000, i, 1)),
                  )}
                </option>
              ))}
            </select>
          </label>
          <label>
            Día
            <select
              className="input-dark w-full rounded p-2"
              value={day}
              onChange={(e) => setDay(Number(e.target.value))}
              disabled={!month}
              required={!!month}
            >
              <option value={0}>Sin indicar</option>
              {Array.from(
                { length: month ? new Date(Date.UTC(2000, month, 0)).getUTCDate() : 0 },
                (_, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1}
                  </option>
                ),
              )}
            </select>
          </label>
        </div>
        <button disabled={busy || (!!month && !day)} className="btn-ghost rounded px-3 py-2">
          {busy ? "Guardando…" : "Guardar preferencias"}
        </button>
        {feedback && <p role="status">{feedback}</p>}
      </form>
    </details>
  );
}
