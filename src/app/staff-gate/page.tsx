"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, Lock } from "lucide-react";

export default function StaffGatePage() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/staff/gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Credenciales incorrectas.");
        return;
      }
      router.replace("/login");
      router.refresh();
    } catch {
      setError("Error de conexión con el servidor.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-black text-[#f5f5f7] flex flex-col items-center justify-center px-6 py-12">
      <div className="w-full max-w-[380px]">
        <div className="flex flex-col items-center text-center pb-8 border-b border-white/[0.1]">
          <span className="h-11 w-11 rounded-2xl bg-white/[0.06] border border-white/[0.12] flex items-center justify-center text-[#d4b06a] mb-4">
            <Lock className="h-5 w-5" />
          </span>
          <p className="text-[11px] font-medium uppercase tracking-[0.2em] text-[#d4b06a]">
            Vorantheus Staff
          </p>
          <h1 className="text-2xl sm:text-[28px] font-semibold tracking-[-0.03em] mt-2">
            Verificación de acceso
          </h1>
          <p className="text-xs sm:text-sm text-[#86868b] mt-1.5">
            Ingresa tus credenciales privadas de Vercel para desbloquear el portal Staff.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="pt-8 space-y-5">
          <div>
            <label
              htmlFor="staff-gate-user"
              className="block text-xs font-medium text-[#86868b] mb-1.5"
            >
              Usuario Staff
            </label>
            <input
              id="staff-gate-user"
              type="text"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Tu usuario"
              className="input-dark w-full rounded-xl px-4 py-3 text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="staff-gate-pass"
              className="block text-xs font-medium text-[#86868b] mb-1.5"
            >
              Contraseña de acceso
            </label>
            <div className="relative">
              <input
                id="staff-gate-pass"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••••••"
                className="input-dark w-full rounded-xl pl-4 pr-11 py-3 text-sm"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? "Ocultar contraseña" : "Ver contraseña"}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#86868b] hover:text-[#f5f5f7] transition-colors"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div className="border-y border-red-500/30 bg-red-500/[0.08] px-3.5 py-2.5 text-xs text-red-300">
              {error}
            </div>
          )}

          <button
            id="staff-gate-submit"
            type="submit"
            disabled={busy}
            className="btn-apple-white w-full py-3 rounded-full text-sm disabled:opacity-45"
          >
            {busy ? "Verificando..." : "Desbloquear portal"}
          </button>
        </form>
      </div>
    </div>
  );
}
