"use client";

import { useState } from "react";
import Link from "next/link";
import { BrandLogo, BrandMark } from "@/components/brand/BarbertheusBrand";
import { Check, Copy, KeyRound, ShieldCheck } from "lucide-react";

export function LoginClient({ isStaffHost = false, sessionEnded = false }: { isStaffHost?: boolean; sessionEnded?: boolean }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [step, setStep] = useState<"credentials" | "2fa">("credentials");
  const [setup2fa, setSetup2fa] = useState<{ qrDataUrl: string; secret: string } | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function parseJsonSafe(res: Response): Promise<Record<string, unknown>> {
    try {
      return (await res.json()) as Record<string, unknown>;
    } catch {
      return {};
    }
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await parseJsonSafe(res);
      if (!res.ok) {
        setError(
          typeof data.error === "string"
            ? data.error
            : `No fue posible iniciar sesión (HTTP ${res.status})`,
        );
        return;
      }

      if (
        data.status === "SETUP_2FA" &&
        typeof data.qrDataUrl === "string" &&
        typeof data.secret === "string"
      ) {
        setSetup2fa({ qrDataUrl: data.qrDataUrl, secret: data.secret });
        setStep("2fa");
        return;
      }

      if (data.status === "REQUIRES_2FA") {
        setSetup2fa(null);
        setStep("2fa");
        return;
      }

      window.location.replace(isStaffHost ? "/dashboard/admin" : "/dashboard");
    } catch {
      setError("Error de conexión con el servidor de autenticación.");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerify2FA(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/2fa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: totpCode }),
      });
      const data = await parseJsonSafe(res);
      if (!res.ok) {
        setError(
          typeof data.error === "string"
            ? data.error
            : `Código 2FA incorrecto (HTTP ${res.status})`,
        );
        return;
      }
      window.location.replace("/dashboard/admin");
    } catch {
      setError("Error de conexión al verificar el código 2FA.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col items-center justify-center px-5 py-12">
      <Link href={isStaffHost ? "/login" : "/"} className="flex flex-col items-center gap-3 mb-8 group">
        {isStaffHost ? <><BrandMark staff className="h-20 w-20" /><span className="text-sm font-medium text-[#dfbe7a]">BARBERTHEUS Staff · Vorantheus</span></> : <BrandLogo priority className="w-64 sm:w-72 h-auto" />}
      </Link>

      <div className="surface-card rounded-3xl p-8 sm:p-9 w-full max-w-[420px]">
        {sessionEnded && <p role="status" className="mb-4 text-sm text-amber-200">Tu sesión terminó o fue reemplazada. Inicia sesión nuevamente.</p>}
        {step === "credentials" ? (
          <form onSubmit={handleLogin} className="space-y-5">
            <div className="text-center">
              {isStaffHost && (
                <div className="inline-flex items-center gap-1.5 rounded-full border border-[#d4b06a]/35 bg-[#d4b06a]/10 px-3 py-1 text-[11px] font-medium text-[#e6c88a] mb-3">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Portal Privado Staff · 2FA
                </div>
              )}
              <h1 className="text-2xl sm:text-[28px] font-semibold tracking-[-0.03em] text-[#f5f5f7]">
                {isStaffHost ? "Administración Staff" : "Inicia sesión"}
              </h1>
              <p className="text-xs sm:text-sm text-[#86868b] mt-1.5">
                {isStaffHost
                  ? "Acceso exclusivo para administradores de Vorantheus."
                  : "Accede a tu panel de Dueño, Barbero o Cliente."}
              </p>
            </div>

            <div className="space-y-3.5">
              <div>
                <label htmlFor="login-email" className="block text-xs font-medium text-[#86868b] mb-1.5">
                  Correo electrónico
                </label>
                <input
                  id="login-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={isStaffHost ? "contactos@vorantheus.com" : "owner@vorantheus.com"}
                  className="input-dark w-full rounded-xl px-4 py-3 text-sm"
                />
              </div>

              <div>
                <label htmlFor="login-password" className="block text-xs font-medium text-[#86868b] mb-1.5">
                  Contraseña
                </label>
                <input
                  id="login-password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="input-dark w-full rounded-xl px-4 py-3 text-sm"
                />
              </div>
            </div>

            {error && (
              <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-4 py-2.5 text-xs text-red-300">
                {error}
              </div>
            )}

            <button
              id="login-submit-btn"
              type="submit"
              disabled={busy}
              className="btn-gold w-full py-3 rounded-full text-sm"
            >
              {busy ? "Verificando..." : isStaffHost ? "Continuar a 2FA" : "Continuar"}
            </button>

            {!isStaffHost && (
              <p className="text-center text-xs">
                <Link href="/login/recuperar" className="text-[#d4b06a] hover:underline">¿Olvidaste tu contraseña?</Link>
              </p>
            )}
          </form>
        ) : (
          <form onSubmit={handleVerify2FA} className="space-y-5">
            <div className="text-center">
              <div className="inline-flex items-center gap-1.5 text-[#d4b06a] mb-2">
                <ShieldCheck className="h-4 w-4" />
                <span className="text-xs font-medium tracking-wide">
                  {setup2fa ? "Configuración inicial 2FA" : "Autenticación 2FA"}
                </span>
              </div>
              <h1 className="text-2xl font-semibold tracking-[-0.03em] text-[#f5f5f7]">
                {setup2fa ? "Vincula tu autenticador" : "Código de verificación"}
              </h1>
              <p className="text-xs sm:text-sm text-[#86868b] mt-1.5">
                {setup2fa
                  ? "Escanea este QR con Google Authenticator o Authy. Al confirmar el primer código, tu 2FA quedará bloqueado."
                  : "Ingresa tu código TOTP de 6 dígitos o un código de recuperación de un solo uso."}
              </p>
            </div>

            {setup2fa && (
              <div className="flex flex-col items-center gap-3 py-4 border-y border-white/[0.1]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={setup2fa.qrDataUrl}
                  alt="QR de configuración 2FA"
                  className="h-44 w-44 rounded-2xl bg-white p-2"
                />
                <div className="w-full flex items-center justify-between gap-2 rounded-xl bg-white/[0.04] border border-white/[0.1] px-3 py-2">
                  <code className="text-[11px] font-mono text-[#e6c88a] truncate">
                    {setup2fa.secret}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(setup2fa.secret);
                      setCopiedSecret(true);
                      setTimeout(() => setCopiedSecret(false), 1800);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-[#f5f5f7] hover:text-[#d4b06a] shrink-0"
                  >
                    {copiedSecret ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedSecret ? "Copiada" : "Copiar clave"}
                  </button>
                </div>
              </div>
            )}

            <div>
              <label htmlFor="totp-code" className="block text-xs font-medium text-[#86868b] mb-1.5">
                {setup2fa ? "Código TOTP de 6 dígitos" : "Código TOTP o de recuperación"}
              </label>
              <div className="relative">
                <KeyRound className="h-4 w-4 text-[#86868b] absolute left-3.5 top-3.5" />
                <input
                  id="totp-code"
                  maxLength={16}
                  required
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder={setup2fa ? "123456" : "123456 o XXXX-XXXX"}
                  className="input-dark w-full rounded-xl pl-10 pr-4 py-3 text-base text-center font-semibold tracking-[0.22em] tabular-nums"
                />
              </div>
            </div>

            {error && (
              <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-4 py-2.5 text-xs text-red-300">
                {error}
              </div>
            )}

            <button
              id="verify-2fa-btn"
              type="submit"
              disabled={busy}
              className="btn-gold w-full py-3 rounded-full text-sm"
            >
              {busy
                ? "Validando..."
                : setup2fa
                  ? "Activar 2FA y acceder"
                  : "Verificar y acceder"}
            </button>

            <button
              type="button"
              onClick={() => {
                setStep("credentials");
                setSetup2fa(null);
              }}
              className="btn-ghost w-full py-2.5 rounded-full text-xs"
            >
              Volver
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
