"use client";

import { useEffect, useState } from "react";
import { KeyRound, Lock, LogOut, RefreshCw, ShieldCheck } from "lucide-react";

interface SetupData {
  email: string;
  totpEnabled: boolean;
  locked: boolean;
  secret?: string;
  qrDataUrl?: string;
  recoveryCodes?: string[];
  recoveryCodesRemaining: number;
}

interface SessionItem {
  id: string;
  jti: string;
  ipAddress: string | null;
  userAgent: string | null;
  isTrusted: boolean;
  isCurrent: boolean;
  revokedAt: string | null;
  createdAt: string;
}

export function AdminTwoFactorPanel({ initialView = "2fa" }: { initialView?: "2fa" | "sessions" }) {
  const [data, setData] = useState<SetupData | null>(null);
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [currentPassword, setCurrentPassword] = useState("");
  const [currentTotpCode, setCurrentTotpCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [oneTimeQr, setOneTimeQr] = useState<{ secret: string; qrDataUrl: string } | null>(null);
  const [oneTimeCodes, setOneTimeCodes] = useState<string[] | null>(null);

  async function loadAll() {
    const [r2fa, rSess] = await Promise.all([
      fetch("/api/auth/2fa/setup").then((r) => r.json()).catch(() => null),
      fetch("/api/admin/sessions").then((r) => r.json()).catch(() => null),
    ]);
    if (r2fa && r2fa.email) {
      setData(r2fa);
      if (r2fa.qrDataUrl && r2fa.secret) {
        setOneTimeQr({ secret: r2fa.secret, qrDataUrl: r2fa.qrDataUrl });
      }
      if (Array.isArray(r2fa.recoveryCodes)) {
        setOneTimeCodes(r2fa.recoveryCodes);
      }
    }
    if (rSess && Array.isArray(rSess.sessions)) {
      setSessions(rSess.sessions);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleProtected2faAction(action: "rotate" | "regenerate_recovery_codes") {
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/auth/2fa/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, currentPassword, currentTotpCode }),
      });
      const out = await res.json();
      if (!res.ok) {
        setError(out.error ?? "No se pudo completar la acción.");
        return;
      }
      if (out.qrDataUrl && out.secret) {
        setOneTimeQr({ secret: out.secret, qrDataUrl: out.qrDataUrl });
      }
      if (Array.isArray(out.recoveryCodes)) {
        setOneTimeCodes(out.recoveryCodes);
      }
      setCurrentPassword("");
      setCurrentTotpCode("");
      setMessage(
        action === "rotate"
          ? "Clave 2FA rotada y demás sesiones revocadas. Guarda tu nuevo QR y códigos ahora (solo se muestran una vez)."
          : "8 nuevos códigos de recuperación generados. Guárdalos en un lugar seguro (solo se muestran una vez).",
      );
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword, currentTotpCode }),
      });
      const out = await res.json();
      if (!res.ok) {
        setError(out.error ?? "No se pudo actualizar la contraseña.");
        return;
      }
      setCurrentPassword("");
      setNewPassword("");
      setCurrentTotpCode("");
      setMessage(
        `Contraseña actualizada. Sesiones adicionales cerradas: ${out.revokedOtherSessions ?? 0}.`,
      );
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeAllOthers() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/sessions", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "all_others" }),
      });
      const out = await res.json();
      if (res.ok) {
        setMessage(`Se cerraron ${out.revokedCount ?? 0} sesiones adicionales.`);
        await loadAll();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeSingle(jti: string) {
    setBusy(true);
    try {
      await fetch("/api/admin/sessions", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "single", jti }),
      });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleTrust(id: string, isTrusted: boolean) {
    setBusy(true);
    try {
      await fetch("/api/admin/sessions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, isTrusted }),
      });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-8">
      {message && (
        <div className="border-y border-emerald-500/30 bg-emerald-500/[0.07] px-4 py-3 text-xs text-emerald-300">
          {message}
        </div>
      )}
      {error && (
        <div className="border-y border-red-500/30 bg-red-500/[0.07] px-4 py-3 text-xs text-red-300">
          {error}
        </div>
      )}

      {initialView === "2fa" && (
        <section className="space-y-6">
          <div className="pb-4 border-b border-white/[0.1] flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-semibold tracking-[-0.025em] flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-[#d4b06a]" />
                Seguridad 2FA Bloqueada y Códigos de Recuperación
              </h2>
              <p className="text-xs text-[#86868b] mt-1">
                {data?.email} · Una vez activo, el secreto 2FA no se vuelve a mostrar. Rotar o cambiar
                contraseña exige contraseña actual + código TOTP vigente.
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400">
              <Lock className="h-3.5 w-3.5" />
              2FA Obligatorio · {data?.recoveryCodesRemaining ?? 0} códigos de recuperación activos
            </span>
          </div>

          {oneTimeQr && (
            <div className="border-y border-[#d4b06a]/30 bg-[#d4b06a]/[0.05] py-6 px-4 grid grid-cols-1 sm:grid-cols-12 gap-6 items-center">
              <div className="sm:col-span-4 flex justify-center">
                <div className="rounded-xl p-3 bg-white">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={oneTimeQr.qrDataUrl} alt="QR 2FA Vorantheus" className="h-40 w-40" />
                </div>
              </div>
              <div className="sm:col-span-8 space-y-2">
                <p className="text-xs font-semibold text-[#e6c88a]">
                  Escanea ahora (este QR no se volverá a mostrar al recargar)
                </p>
                <p className="font-mono text-sm text-[#f5f5f7] bg-black/60 border border-white/10 rounded-lg px-3 py-2 select-all">
                  {oneTimeQr.secret}
                </p>
              </div>
            </div>
          )}

          {oneTimeCodes && oneTimeCodes.length > 0 && (
            <div className="border-y border-white/[0.1] py-5 space-y-3">
              <p className="text-xs font-semibold text-[#e6c88a]">
                Códigos de recuperación de un solo uso (guárdalos en lugar seguro, solo se muestran una vez):
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-xs">
                {oneTimeCodes.map((c) => (
                  <div
                    key={c}
                    className="border border-white/[0.1] px-3 py-2 rounded-lg text-center select-all text-[#f5f5f7]"
                  >
                    {c}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Double-verification controls */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 pt-2">
            <div className="space-y-4">
              <h3 className="text-sm font-semibold">Rotar 2FA o regenerar códigos</h3>
              <p className="text-xs text-[#86868b]">
                Requiere confirmar tu contraseña actual y tu código TOTP vigente (o un código de recuperación).
              </p>
              <div className="space-y-3">
                <input
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Contraseña actual"
                  className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
                <div className="relative">
                  <KeyRound className="h-4 w-4 text-[#86868b] absolute left-3.5 top-3" />
                  <input
                    value={currentTotpCode}
                    onChange={(e) => setCurrentTotpCode(e.target.value)}
                    placeholder="Código 2FA vigente (6 dígitos) o XXXX-XXXX"
                    className="input-dark w-full rounded-xl pl-10 pr-3.5 py-2.5 text-sm"
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy || !currentPassword || !currentTotpCode}
                    onClick={() => handleProtected2faAction("rotate")}
                    className="btn-gold px-4 py-2 rounded-full text-xs flex items-center gap-1.5"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Rotar secreto 2FA
                  </button>
                  <button
                    type="button"
                    disabled={busy || !currentPassword || !currentTotpCode}
                    onClick={() => handleProtected2faAction("regenerate_recovery_codes")}
                    className="btn-ghost px-4 py-2 rounded-full text-xs"
                  >
                    Regenerar 8 códigos
                  </button>
                </div>
              </div>
            </div>

            <form onSubmit={handleChangePassword} className="space-y-4 lg:border-l lg:border-white/[0.1] lg:pl-8">
              <h3 className="text-sm font-semibold">Cambiar contraseña de Super Admin</h3>
              <p className="text-xs text-[#86868b]">
                Mínimo 10 caracteres con mayúscula, minúscula, número y símbolo. Cierra todas las demás sesiones.
              </p>
              <input
                type="password"
                required
                minLength={10}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Nueva contraseña fuerte"
                className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
              <button
                type="submit"
                disabled={busy || !currentPassword || !currentTotpCode || newPassword.length < 10}
                className="btn-apple-white px-5 py-2 rounded-full text-xs disabled:opacity-40"
              >
                Actualizar contraseña
              </button>
            </form>
          </div>
        </section>
      )}

      {/* Sessions History & Bulk Revocation */}
      <section className="space-y-4">
        <div className="pb-4 border-b border-white/[0.1] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold tracking-[-0.02em]">
              Historial de sesiones y dispositivos
            </h2>
            <p className="text-xs text-[#86868b] mt-0.5">
              Consulta IP, navegador y revoca accesos sospechosos al instante.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleRevokeAllOthers}
            className="btn-ghost px-4 py-2 rounded-full text-xs text-red-300 border-red-500/30 flex items-center gap-1.5"
          >
            <LogOut className="h-3.5 w-3.5" />
            Cerrar todas las demás sesiones
          </button>
        </div>

        <div className="border-b border-white/[0.1] divide-y divide-white/[0.08]">
          {sessions.length === 0 ? (
            <p className="py-6 text-xs text-[#86868b]">Sin sesiones registradas aún.</p>
          ) : (
            sessions.map((s) => (
              <div
                key={s.id}
                className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[#f5f5f7]">{s.ipAddress ?? "IP local"}</span>
                    {s.isCurrent && (
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300">
                        Sesión actual
                      </span>
                    )}
                    {s.isTrusted && !s.revokedAt && (
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#d4b06a]/15 text-[#e6c88a]">
                        Confiable
                      </span>
                    )}
                    {s.revokedAt && (
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-red-500/15 text-red-300">
                        Revocada
                      </span>
                    )}
                  </div>
                  <p className="text-[#86868b] truncate mt-0.5 max-w-xl">
                    {s.userAgent ?? "Navegador"} · {new Date(s.createdAt).toLocaleString("es-MX")}
                  </p>
                </div>
                {!s.revokedAt && (
                  <div className="flex items-center gap-2 self-start sm:self-center">
                    <button
                      type="button"
                      onClick={() => handleToggleTrust(s.id, !s.isTrusted)}
                      className="btn-ghost px-3 py-1 rounded-full text-[11px]"
                    >
                      {s.isTrusted ? "Quitar confianza" : "Marcar confiable"}
                    </button>
                    {!s.isCurrent && (
                      <button
                        type="button"
                        onClick={() => handleRevokeSingle(s.jti)}
                        className="btn-ghost px-3 py-1 rounded-full text-[11px] text-red-300"
                      >
                        Revocar
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
