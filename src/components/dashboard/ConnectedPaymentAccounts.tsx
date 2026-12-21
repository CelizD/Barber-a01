"use client";
import { useCallback, useEffect, useState } from "react";
type Provider = "stripe" | "mercadopago";
type Account = {
  id: string;
  provider: Provider;
  remoteAccountId: string;
  selected: boolean;
  ready: boolean;
  liveMode: boolean;
  expired: boolean;
  expiresAt: string | null;
  verifiedAt: string;
  healthStatus: string;
  healthCheckedAt: string | null;
  refreshState: string;
};
const names = { stripe: "Stripe Connect", mercadopago: "Mercado Pago" };
export function ConnectedPaymentAccounts() {
  const [data, setData] = useState<{ enabled: boolean; accounts: Account[] } | null>(null);
  const [password, setPassword] = useState(""),
    [code, setCode] = useState(""),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/payments/accounts", { cache: "no-store" });
      if (!r.ok) throw Error();
      setData(await r.json());
    } catch {
      setMessage("No se pudo consultar las conexiones.");
    }
  }, []);
  useEffect(() => {
    void load();
    const u = new URL(window.location.href);
    const status = u.searchParams.get("paymentConnection");
    if (status) {
      setMessage(
        status === "verified"
          ? "Cuenta verificada. Selecciónala para nuevos cobros."
          : status === "cancelled"
            ? "Autorización cancelada."
            : "No se confirmó la vinculación; inicia nuevamente.",
      );
      u.searchParams.delete("paymentConnection");
      window.history.replaceState(null, "", u.toString());
    }
  }, [load]);
  async function act(
    action: "connect" | "select" | "pause" | "verify",
    target: Provider | Account,
  ) {
    if (busy || !password || !/^\d{6}$/.test(code)) return;
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/payments/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(typeof target === "string" ? { provider: target } : { accountId: target.id }),
          password,
          code,
        }),
      });
      const r = await res.json();
      if (!res.ok) {
        setMessage(r.error ?? "Operación no confirmada");
        return;
      }
      if (action === "connect") {
        const u = new URL(r.url);
        if (
          u.protocol !== "https:" ||
          u.username ||
          u.password ||
          !["connect.stripe.com", "auth.mercadopago.com"].includes(u.hostname)
        )
          throw Error();
        window.location.assign(u.toString());
        return;
      }
      setMessage(
        action === "select"
          ? "Cuenta seleccionada para nuevos cobros."
          : action === "pause"
            ? "Nuevos cobros con esta cuenta pausados."
            : "Estado actualizado.",
      );
      await load();
    } catch {
      setMessage("No se confirmó la operación.");
    } finally {
      setBusy(false);
      setPassword("");
      setCode("");
    }
  }
  const disabled = busy || !password || !/^[0-9]{6}$/.test(code) || !data?.enabled;
  return (
    <section className="border border-white/10 rounded-lg p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Cuentas de cobro de tu barbería</h3>
        {data && (
          <span className="text-xs text-[#a19d94]">
            {data.enabled ? "Conexiones habilitadas" : "Conexiones deshabilitadas"}
          </span>
        )}
      </div>
      <p className="text-xs text-[#a19d94]">
        Elige la cuenta que recibirá los nuevos cobros. Los anteriores conservan su cuenta original.
      </p>
      {data?.enabled && (
        <div className="grid sm:grid-cols-2 gap-2">
          <input
            className="input-dark rounded p-2 w-full"
            type="password"
            autoComplete="current-password"
            aria-label="Contraseña de seguridad financiera"
            placeholder="Contraseña actual"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <input
            className="input-dark rounded p-2 w-full"
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-label="Código MFA financiero"
            maxLength={6}
            placeholder="Código MFA nuevo"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          />
        </div>
      )}
      {(["stripe", "mercadopago"] as const).map((provider) => {
        const a = data?.accounts.find((x) => x.provider === provider);
        return (
          <div key={provider} className="rounded border border-white/10 p-3 space-y-2">
            <div className="flex justify-between items-center gap-3">
              <strong>{names[provider]}</strong>
              <span
                className={
                  a?.selected && a.ready && !a.expired && a.refreshState === "IDLE"
                    ? "text-emerald-300 text-xs"
                    : "text-amber-300 text-xs"
                }
              >
                {!data
                  ? "Consultando"
                  : !a
                    ? "Sin conectar"
                    : a.refreshState === "IN_FLIGHT"
                      ? "Renovación en curso"
                      : a.refreshState === "RECONNECT"
                        ? "Reconexión necesaria"
                        : a.expired
                          ? "Autorización vencida"
                          : !a.ready
                            ? "Revisión pendiente"
                            : a.selected
                              ? "Seleccionada"
                              : "Conectada"}
              </span>
            </div>
            {a && (
              <p className="text-xs break-all">
                {a.remoteAccountId} · {a.liveMode ? "Producción" : "Pruebas"}
                {a.expiresAt ? " · Vence " + new Date(a.expiresAt).toLocaleDateString("es-MX") : ""}
              </p>
            )}
            {a && a.healthStatus !== "HEALTHY" && a.healthStatus !== "UNKNOWN" && (
              <p className="text-amber-300 text-xs" role="status">
                {a.healthStatus === "RECONNECT_REQUIRED"
                  ? "Reconecta la misma cuenta para renovar credenciales."
                  : a.healthStatus === "EXPIRING"
                    ? "Renovación de credenciales pendiente."
                    : "La última consulta al proveedor falló; revisa la conexión."}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={disabled}
                className="btn-ghost rounded px-3 py-2"
                onClick={() => void act("connect", provider)}
              >
                {a ? "Reconectar misma cuenta" : "Conectar"}
              </button>
              {a && (
                <>
                  <button
                    type="button"
                    disabled={disabled || a.expired || a.refreshState !== "IDLE"}
                    className="btn-ghost rounded px-3 py-2"
                    onClick={() => void act("verify", a)}
                  >
                    Verificar
                  </button>
                  <button
                    type="button"
                    disabled={
                      disabled ||
                      (!a.selected && (!a.ready || a.expired || a.refreshState !== "IDLE"))
                    }
                    className="btn-gold rounded px-3 py-2"
                    onClick={() => void act(a.selected ? "pause" : "select", a)}
                  >
                    {a.selected ? "Pausar nuevos cobros" : "Seleccionar para cobrar"}
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })}
      {message && (
        <p role="status" className="text-sm text-amber-300">
          {message}
        </p>
      )}
    </section>
  );
}
