"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { KeyRound, Scissors, ShieldCheck } from "lucide-react";

const DEMO_ACCOUNTS = [
  { label: "Dueño", email: "owner@vorantheus.com", password: "Owner123!" },
  { label: "Barbero", email: "mateo@vorantheus.com", password: "Barber123!" },
  { label: "Cliente", email: "cliente@vorantheus.com", password: "Client123!" },
  { label: "Super Admin (2FA)", email: "admin@vorantheus.com", password: "Admin123!" },
];

export function LoginClient({ isStaffHost = false }: { isStaffHost?: boolean }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [step, setStep] = useState<"credentials" | "2fa">("credentials");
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

      if (data.status === "REQUIRES_2FA") {
        setStep("2fa");
        return;
      }

      router.push(isStaffHost ? "/dashboard/admin" : "/dashboard");
      router.refresh();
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
      router.push("/dashboard/admin");
      router.refresh();
    } catch {
      setError("Error de conexión al verificar el código 2FA.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col items-center justify-center px-6 py-12">
      <Link href={isStaffHost ? "/login" : "/"} className="flex items-center gap-2.5 mb-8">
        <span className="h-9 w-9 rounded-md bg-[#c9a45c]/15 border border-[#c9a45c]/35 flex items-center justify-center text-[#c9a45c]">
          {isStaffHost ? <ShieldCheck className="h-4 w-4" /> : <Scissors className="h-4 w-4" />}
        </span>
        <span className="font-serif text-2xl font-semibold tracking-wide">
          {isStaffHost ? (
            <>
              STAFF <span className="text-[#c9a45c]">BARBER</span>
            </>
          ) : (
            <>
              VORANTHEUS <span className="text-[#c9a45c]">BARBER</span>
            </>
          )}
        </span>
      </Link>

      <div className="surface-card rounded-xl p-8 w-full max-w-md">
        {step === "credentials" ? (
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              {isStaffHost && (
                <div className="inline-flex items-center gap-1.5 rounded-full border border-[#c9a45c]/40 bg-[#c9a45c]/10 px-2.5 py-0.5 text-[10px] uppercase tracking-[0.18em] text-[#dfbe7a] font-semibold mb-2">
                  <ShieldCheck className="h-3 w-3" />
                  Portal Privado Staff · 2FA Obligatorio
                </div>
              )}
              <h1 className="font-serif text-3xl font-semibold">
                {isStaffHost ? "Administración Staff" : "Acceso SaaS"}
              </h1>
              <p className="text-xs text-[#a19d94] mt-1">
                {isStaffHost
                  ? "Acceso exclusivo para administradores de plataforma Vorantheus Barber."
                  : "Ingresa con tu cuenta de Dueño, Barbero o Cliente."}
              </p>
            </div>

            <div>
              <label htmlFor="login-email" className="block text-xs text-[#a19d94] mb-1">
                Correo electrónico
              </label>
              <input
                id="login-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={isStaffHost ? "admin@vorantheus.com" : "owner@vorantheus.com"}
                className="input-dark w-full rounded-md px-3.5 py-2.5 text-sm"
              />
            </div>

            <div>
              <label htmlFor="login-password" className="block text-xs text-[#a19d94] mb-1">
                Contraseña
              </label>
              <input
                id="login-password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="input-dark w-full rounded-md px-3.5 py-2.5 text-sm"
              />
            </div>

            {error && (
              <div className="rounded-md bg-red-500/10 border border-red-500/30 px-3.5 py-2 text-xs text-red-300">
                {error}
              </div>
            )}

            <button
              id="login-submit-btn"
              type="submit"
              disabled={busy}
              className="btn-gold w-full py-2.5 rounded-md text-sm"
            >
              {busy ? "Verificando..." : isStaffHost ? "Continuar a 2FA" : "Entrar al panel"}
            </button>

            {!isStaffHost && (
              <div className="pt-4 border-t border-white/[0.08]">
                <p className="text-[11px] uppercase tracking-[0.16em] text-[#a19d94] mb-2.5">
                  Accesos demo (entorno local)
                </p>
                <div className="flex flex-wrap gap-2">
                  {DEMO_ACCOUNTS.map((acc) => (
                    <button
                      key={acc.email}
                      type="button"
                      onClick={() => {
                        setEmail(acc.email);
                        setPassword(acc.password);
                      }}
                      className="btn-ghost px-2.5 py-1.5 rounded text-xs"
                    >
                      {acc.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </form>
        ) : (
          <form onSubmit={handleVerify2FA} className="space-y-4">
            <div className="flex items-center gap-2 text-[#c9a45c]">
              <ShieldCheck className="h-5 w-5" />
              <span className="text-xs uppercase tracking-[0.18em] font-semibold">
                Autenticación 2FA Admin
              </span>
            </div>
            <h1 className="font-serif text-3xl font-semibold">Código TOTP requerido</h1>
            <p className="text-xs text-[#a19d94]">
              Ingresa el código de 6 dígitos de tu app autenticadora para completar el acceso como
              Super Administrador.
            </p>

            <div>
              <label htmlFor="totp-code" className="block text-xs text-[#a19d94] mb-1">
                Código de 6 dígitos
              </label>
              <div className="relative">
                <KeyRound className="h-4 w-4 text-[#a19d94] absolute left-3 top-3" />
                <input
                  id="totp-code"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="123456"
                  className="input-dark w-full rounded-md pl-9 pr-3.5 py-2.5 text-sm tracking-[0.25em]"
                />
              </div>
            </div>

            {error && (
              <div className="rounded-md bg-red-500/10 border border-red-500/30 px-3.5 py-2 text-xs text-red-300">
                {error}
              </div>
            )}

            <button
              id="verify-2fa-btn"
              type="submit"
              disabled={busy}
              className="btn-gold w-full py-2.5 rounded-md text-sm"
            >
              {busy ? "Validando..." : "Verificar y acceder"}
            </button>

            <button
              type="button"
              onClick={() => setStep("credentials")}
              className="btn-ghost w-full py-2 rounded-md text-xs"
            >
              Volver
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
