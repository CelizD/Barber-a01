"use client";
import { useState } from "react";
import Image from "next/image";

type Mode = "mfa_codes" | "mfa_rotate_start" | "mfa_recover_start" | "mfa_rotate_confirm";
export function FinancialMfaMaintenance() {
  const [mode, setMode] = useState<Mode>("mfa_codes");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [qr, setQr] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const r = await fetch("/api/payments/operations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: mode, password, code }),
      });
      const d = await r.json();
      if (!r.ok) {
        setMessage(d.error ?? "Operación no confirmada");
        return;
      }
      if (d.qrDataUrl) {
        setQr(d.qrDataUrl);
        setCodes([]);
        setMode("mfa_rotate_confirm");
        setMessage(
          "Escanea el nuevo QR y confirma con un código de la siguiente ventana. La renovación vence en 10 minutos.",
        );
      } else {
        setQr("");
        setMode("mfa_codes");
        setCodes(d.recoveryCodes ?? []);
        setMessage(
          "Guarda estos códigos en un lugar seguro. Solo se muestran ahora; los anteriores quedan invalidados.",
        );
      }
    } catch {
      setMessage("No se confirmó la operación; no compartas credenciales con soporte.");
    } finally {
      setPassword("");
      setCode("");
      setBusy(false);
    }
  }
  return (
    <details className="border border-white/10 rounded-lg p-4">
      <summary className="cursor-pointer font-medium">
        Seguridad financiera: autenticador y recuperación
      </summary>
      <form onSubmit={submit} className="space-y-3 mt-3">
        {!qr && (
          <label className="block text-sm">
            Operación
            <select
              className="input-dark w-full rounded p-2 mt-1"
              value={mode}
              disabled={busy}
              onChange={(e) => {
                setMode(e.target.value as Mode);
                setPassword("");
                setCode("");
                setCodes([]);
              }}
            >
              <option value="mfa_codes">Generar nuevos códigos de recuperación</option>
              <option value="mfa_rotate_start">Renovar con el autenticador actual</option>
              <option value="mfa_recover_start">Recuperar con un código de respaldo</option>
            </select>
          </label>
        )}
        {qr && (
          <Image
            src={qr}
            unoptimized
            alt="QR del nuevo autenticador financiero"
            width={220}
            height={220}
          />
        )}
        <p className="text-xs text-[#a19d94]">
          Los códigos de recuperación no autorizan pagos ni reembolsos. La clave anterior solo se
          sustituye tras confirmar la nueva.
        </p>
        <input
          aria-label="Contraseña financiera actual"
          className="input-dark w-full rounded p-2"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Contraseña actual"
        />
        <input
          aria-label={
            mode === "mfa_recover_start" ? "Código de recuperación" : "Código del autenticador"
          }
          className="input-dark w-full rounded p-2"
          type="password"
          autoComplete="one-time-code"
          required
          maxLength={mode === "mfa_recover_start" ? 32 : 6}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder={
            mode === "mfa_recover_start"
              ? "Código de respaldo (32 caracteres)"
              : "Código MFA de 6 dígitos"
          }
        />
        <button
          className="btn-gold rounded px-3 py-2"
          disabled={
            busy ||
            !password ||
            !(mode === "mfa_recover_start" ? /^[a-f\d]{32}$/i : /^\d{6}$/).test(code)
          }
          type="submit"
        >
          {qr ? "Confirmar nuevo autenticador" : "Continuar"}
        </button>
        {message && (
          <p role="status" className="text-sm">
            {message}
          </p>
        )}
        {!!codes.length && (
          <div className="p-3 border border-white/10 rounded space-y-2">
            <ul className="font-mono text-sm break-all">
              {codes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            <button
              type="button"
              className="btn-ghost rounded px-3 py-2"
              onClick={() => setCodes([])}
            >
              Ocultar códigos
            </button>
          </div>
        )}
      </form>
    </details>
  );
}
