"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BrandLogo } from "@/components/brand/BarbertheusBrand";

async function post(url: string, body: object): Promise<string | null> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as { error?: unknown };
    return typeof data.error === "string" ? data.error : `No fue posible completar la solicitud (HTTP ${res.status})`;
  } catch {
    return "Error de conexión. Intenta de nuevo.";
  }
}

export function PasswordResetClient({ step }: { step: "request" | "confirm" }) {
  const token = useRef("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (step !== "confirm") return;
    const value = new URLSearchParams(window.location.hash.slice(1)).get("token");
    if (value) {
      token.current = value;
      // Keep the secret out of the address bar and browser history.
      window.history.replaceState(null, "", window.location.pathname);
    } else if (!token.current) {
      setError("Abre el enlace completo que recibiste por correo.");
    }
  }, [step]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (step === "confirm" && password !== repeat) return setError("Las contraseñas no coinciden.");
    setBusy(true);
    setError(null);
    const failure = step === "request"
      ? await post("/api/auth/password/reset/request", { email })
      : await post("/api/auth/password/reset/confirm", { token: token.current, newPassword: password });
    setBusy(false);
    if (failure) setError(failure);
    else setDone(true);
  }

  const input = "input-dark w-full rounded-xl px-4 py-3 text-sm";
  const label = "block text-xs font-medium text-[#86868b] mb-1.5";
  return (
    <div className="min-h-screen flex flex-col items-center justify-center px-5 py-12">
      <Link href="/login" className="mb-8"><BrandLogo priority className="w-64 sm:w-72 h-auto" /></Link>
      <div className="surface-card rounded-3xl p-8 sm:p-9 w-full max-w-[420px]">
        <h1 className="text-2xl font-semibold tracking-[-0.03em] text-[#f5f5f7] text-center">
          {step === "request" ? "Recupera tu contraseña" : "Elige una contraseña nueva"}
        </h1>
        {done ? (
          <p role="status" className="mt-5 text-sm text-center text-[#f5f5f7]">
            {step === "request"
              ? "Si hay una cuenta con ese correo, te enviamos un enlace. Caduca en 30 minutos; revisa también la carpeta de spam."
              : "Tu contraseña cambió y se cerraron las sesiones abiertas."}
          </p>
        ) : (
          <form onSubmit={submit} className="space-y-4 mt-5">
            {step === "request" ? (
              <div>
                <label htmlFor="reset-email" className={label}>Correo electrónico</label>
                <input id="reset-email" type="email" autoComplete="email" required value={email}
                  onChange={(e) => setEmail(e.target.value)} className={input} />
              </div>
            ) : (
              <>
                <div>
                  <label htmlFor="reset-password" className={label}>Contraseña nueva</label>
                  <input id="reset-password" type="password" autoComplete="new-password" required minLength={10} maxLength={128}
                    value={password} onChange={(e) => setPassword(e.target.value)} className={input} />
                  <p className="mt-1.5 text-xs text-[#86868b]">Mínimo 10 caracteres, con mayúscula, minúscula, número y símbolo.</p>
                </div>
                <div>
                  <label htmlFor="reset-repeat" className={label}>Repite la contraseña</label>
                  <input id="reset-repeat" type="password" autoComplete="new-password" required maxLength={128}
                    value={repeat} onChange={(e) => setRepeat(e.target.value)} className={input} />
                </div>
              </>
            )}
            {error && (
              <div role="alert" className="rounded-xl bg-red-500/10 border border-red-500/25 px-4 py-2.5 text-xs text-red-300">{error}</div>
            )}
            <button type="submit" disabled={busy} className="btn-gold w-full py-3 rounded-full text-sm">
              {busy ? "Procesando..." : step === "request" ? "Enviar enlace" : "Guardar contraseña"}
            </button>
          </form>
        )}
        <p className="mt-5 text-center text-xs space-x-4">
          <Link href="/login" className="text-[#d4b06a] hover:underline">Iniciar sesión</Link>
          {step === "confirm" && !done && (
            <Link href="/login/recuperar" className="text-[#d4b06a] hover:underline">Solicitar otro enlace</Link>
          )}
        </p>
      </div>
    </div>
  );
}
