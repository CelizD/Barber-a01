"use client";
import { useState } from "react";
type Data = {
  referralCode: string;
  referralDiscount: number;
  referrals: { total: number; rewarded: number };
  coupons: { id: string; name: string; discountPercent: number; expiresAt: string }[];
  preferences: {
    emailOptIn: boolean;
    pushOptIn: boolean;
    birthdayOptIn: boolean;
    recoveryOptIn: boolean;
  };
  wallet: { apple: boolean; google: boolean; googleRevocable: boolean };
};
export function LoyaltyGrowthWallet({
  tenantId,
  clientId,
}: {
  tenantId: string;
  clientId: string;
}) {
  const [data, setData] = useState<Data | null>(null),
    [code, setCode] = useState(""),
    [qr, setQr] = useState<{ token: string; expiresAt: string; qrDataUrl: string } | null>(null),
    [feedback, setFeedback] = useState(""),
    [busy, setBusy] = useState(false),
    [confirmRevoke, setConfirmRevoke] = useState(false);
  const scope = { tenantId, clientId };
  async function action(payload: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setFeedback("");
    try {
      const r = await fetch("/api/client/loyalty/growth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...scope, ...payload }),
      });
      const v = await r.json();
      if (!r.ok) throw Error(v.error);
      if (v.qrDataUrl) setQr(v);
      else setData(v);
      if (payload.action !== "view" && payload.action !== "coupon")
        setFeedback("Preferencia u operación guardada.");
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : "Error de conexión");
    } finally {
      setBusy(false);
    }
  }
  async function pass(provider: "apple" | "google") {
    if (busy) return;
    setBusy(true);
    setFeedback("");
    try {
      const r = await fetch("/api/client/loyalty/wallet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...scope, provider }),
        redirect: "error",
        cache: "no-store",
      });
      if (!r.ok) throw Error((await r.json()).error);
      if (provider === "google") {
        const v: unknown = await r.json().catch(() => null);
        const url = v && typeof v === "object" && "url" in v ? v.url : null;
        // Only the exact reference-only handoff produced by the server. No
        // arbitrary paths, credentials, encoded separators, queries or fragments.
        // This is a navigation guard, not signature or provider verification.
        if (
          typeof url !== "string" ||
          url.length > 8192 ||
          url !== url.trim() ||
          !/^https:\/\/pay\.google\.com\/gp\/v\/save\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(
            url,
          )
        )
          throw Error("Enlace inválido");
        window.location.assign(url);
      } else {
        const blob = await r.blob(),
          url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "BARBERTHEUS.pkpass";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : "Wallet no disponible");
    } finally {
      setBusy(false);
    }
  }
  async function revokeGoogle() {
    if (busy) return;
    setBusy(true);
    setFeedback("");
    try {
      const r = await fetch("/api/client/loyalty/wallet", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...scope, provider: "google" }),
      });
      if (!r.ok) throw Error((await r.json()).error);
      setData((current) =>
        current ? { ...current, wallet: { ...current.wallet, googleRevocable: false } } : current,
      );
      setConfirmRevoke(false);
      setFeedback(
        "Solicitud registrada. La tarjeta se desactivará al sincronizar; tus puntos no cambian.",
      );
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : "No se pudo registrar la solicitud");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="border-t border-white/10 pt-3 space-y-3">
      {!data && (
        <button
          type="button"
          className="btn-ghost rounded px-3 py-2 text-sm"
          disabled={busy}
          onClick={() => void action({ action: "view" })}
        >
          Tarjeta digital, referidos y cupones
        </button>
      )}
      {feedback && (
        <p role="status" className="text-sm text-[#dfbe7a]">
          {feedback}
        </p>
      )}
      {data && (
        <>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || !data.wallet.apple}
              className="btn-ghost rounded px-3 py-2"
              onClick={() => void pass("apple")}
            >
              Apple Wallet
            </button>
            <button
              type="button"
              disabled={busy || !data.wallet.google}
              className="btn-ghost rounded px-3 py-2"
              onClick={() => void pass("google")}
            >
              Guardar / actualizar Google Wallet
            </button>
          </div>
          {data.wallet.googleRevocable &&
            (confirmRevoke ? (
              <div className="rounded-lg border border-white/10 p-3 space-y-2">
                <p className="text-sm">
                  La tarjeta anterior quedará invalidada al sincronizar. Tus puntos se conservan y
                  podrás solicitar otra tarjeta.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    className="btn-ghost rounded px-3 py-2"
                    onClick={() => void revokeGoogle()}
                  >
                    Confirmar revocación
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className="btn-ghost rounded px-3 py-2"
                    onClick={() => setConfirmRevoke(false)}
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                disabled={busy}
                className="btn-ghost rounded px-3 py-2 text-sm"
                onClick={() => setConfirmRevoke(true)}
              >
                Revocar Google Wallet
              </button>
            ))}
          {(!data.wallet.apple || !data.wallet.google) && (
            <p className="text-xs text-[#a19d94]">
              Los proveedores no habilitados aparecerán disponibles cuando se configure la emisión
              de tarjetas.
            </p>
          )}
          <p className="text-xs text-[#a19d94]">
            La tarjeta identifica tu membresía. Para saldo actualizado y canjear utiliza este
            monedero.
          </p>
          {data.referralDiscount > 0 && (
            <div className="space-y-2">
              <p className="text-sm font-semibold">
                Invita a un cliente nuevo · cupón de {data.referralDiscount}% tras su primera compra
                elegible.
              </p>
              <p className="text-xs break-all font-mono">{data.referralCode}</p>
              <button
                type="button"
                className="btn-ghost rounded px-2 py-1 text-sm"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(data.referralCode)
                    .then(() => setFeedback("Código copiado."))
                    .catch(() => setFeedback("Selecciona el código para copiarlo."));
                }}
              >
                Copiar código
              </button>
              <p className="text-xs">
                {data.referrals.total} referidos · {data.referrals.rewarded} premiados
              </p>
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void action({ action: "claim", code: code.trim() });
                }}
              >
                <input
                  aria-label="Código de quien te refirió"
                  className="input-dark rounded p-2 min-w-0 flex-1 text-xs"
                  placeholder="Código de quien te refirió"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
                <button disabled={busy} className="btn-ghost rounded px-2 py-1">
                  Registrar
                </button>
              </form>
            </div>
          )}
          {data.coupons.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-sm font-semibold">Mis cupones</h4>
              {data.coupons.map((c) => (
                <div
                  key={c.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-white/10 p-2 text-sm"
                >
                  <span>
                    {c.name} · {c.discountPercent}% · vence{" "}
                    {new Date(c.expiresAt).toLocaleDateString("es-MX")}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void action({ action: "coupon", couponId: c.id })}
                    className="btn-gold rounded px-2 py-1"
                  >
                    QR para caja
                  </button>
                </div>
              ))}
            </div>
          )}
          {qr && (
            <div className="rounded border border-white/10 p-2">
              <p className="text-xs">
                Presenta este QR antes de {new Date(qr.expiresAt).toLocaleTimeString("es-MX")}. Solo
                un canje.
              </p>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={qr.qrDataUrl}
                alt="QR de cupón"
                width={240}
                height={240}
                className="max-w-full"
              />
              <code className="break-all text-xs">{qr.token}</code>
              <button type="button" onClick={() => setQr(null)} className="block text-sm">
                Cerrar
              </button>
            </div>
          )}
          <div className="space-y-2 text-sm">
            <h4 className="font-semibold">Avisos promocionales</h4>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                disabled={busy}
                checked={data.preferences.emailOptIn}
                onChange={(e) =>
                  void action({
                    action: "channels",
                    emailOptIn: e.target.checked,
                    pushOptIn: data.preferences.pushOptIn,
                  })
                }
              />{" "}
              Correo electrónico
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                disabled={busy}
                checked={data.preferences.pushOptIn}
                onChange={(e) =>
                  void action({
                    action: "channels",
                    emailOptIn: data.preferences.emailOptIn,
                    pushOptIn: e.target.checked,
                  })
                }
              />{" "}
              Push (activa también las alertas del dispositivo)
            </label>
            {(
              [
                ["birthdayOptIn", "Ofertas de cumpleaños"],
                ["recoveryOptIn", "Ofertas para volver a visitarnos"],
              ] as const
            ).map(([field, label]) => (
              <label key={field} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={data.preferences[field]}
                  onChange={(e) =>
                    void action({
                      action: "channels",
                      ...data.preferences,
                      [field]: e.target.checked,
                    })
                  }
                />
                {label}
              </label>
            ))}
            <p className="text-xs text-[#a19d94]">
              Las ofertas especiales requieren también activar las promociones del programa y, para
              cumpleaños, registrar el día y mes.
            </p>
          </div>
        </>
      )}
    </div>
  );
}
