"use client";

import { useEffect, useState } from "react";
import { KeyRound, RefreshCw, ShieldCheck } from "lucide-react";

interface SetupData {
  email: string;
  totpEnabled: boolean;
  secret: string;
  otpauthUri: string;
  qrDataUrl: string;
}

export function AdminTwoFactorPanel() {
  const [data, setData] = useState<SetupData | null>(null);
  const [testCode, setTestCode] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/auth/2fa/setup")
      .then((r) => r.json())
      .then((d) => {
        if (d.qrDataUrl) setData(d);
      })
      .catch(() => {});
  }, []);

  async function handleVerifyTest(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/auth/2fa/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "verify_test", code: testCode }),
      });
      const out = await res.json();
      setMessage(
        out.valid
          ? "Código TOTP válido — tu app autenticadora está sincronizada correctamente."
          : "Código incorrecto. Verifica la hora de tu dispositivo o escanea el QR de nuevo.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRotate() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/auth/2fa/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rotate" }),
      });
      const out = await res.json();
      if (res.ok && out.qrDataUrl) {
        setData(out);
        setTestCode("");
        setMessage("Secreto 2FA rotado. Escanea el nuevo código QR en tu app autenticadora.");
      }
    } finally {
      setBusy(false);
    }
  }

  if (!data) {
    return (
      <div className="surface-card rounded-xl p-6 text-xs text-[#a19d94]">
        Cargando configuración 2FA TOTP...
      </div>
    );
  }

  return (
    <section className="surface-card rounded-xl p-6 max-w-2xl space-y-5">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="font-serif text-2xl font-semibold flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-[#c9a45c]" />
            Seguridad 2FA (Google Authenticator / Authy)
          </h2>
          <p className="text-xs text-[#a19d94] mt-1">
            Escanea el código QR para vincular tu cuenta de Super Administrador ({data.email}).
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={handleRotate}
          className="btn-ghost px-3 py-1.5 rounded-md text-xs flex items-center gap-1.5"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Rotar clave
        </button>
      </div>

      {message && (
        <div className="rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2 text-xs text-[#dfbe7a]">
          {message}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-12 gap-6 items-center">
        <div className="sm:col-span-5 flex justify-center">
          <div className="rounded-xl p-3 bg-[#f4f1ea] border border-[#c9a45c]/40">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={data.qrDataUrl} alt="Código QR 2FA Vorantheus" className="h-44 w-44" />
          </div>
        </div>

        <div className="sm:col-span-7 space-y-4">
          <div>
            <p className="text-[11px] uppercase tracking-[0.16em] text-[#a19d94]">
              Clave manual (Base32)
            </p>
            <p className="mt-1 font-mono text-sm text-[#dfbe7a] bg-[#0d0d11] border border-white/10 rounded px-3 py-2 select-all">
              {data.secret}
            </p>
          </div>

          <form onSubmit={handleVerifyTest} className="space-y-2.5">
            <label className="block text-xs text-[#a19d94]">
              Probar código de 6 dígitos de tu app
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <KeyRound className="h-4 w-4 text-[#a19d94] absolute left-3 top-2.5" />
                <input
                  required
                  maxLength={6}
                  inputMode="numeric"
                  value={testCode}
                  onChange={(e) => setTestCode(e.target.value)}
                  placeholder="123456"
                  className="input-dark w-full rounded-md pl-9 pr-3 py-2 text-sm tracking-[0.2em]"
                />
              </div>
              <button type="submit" disabled={busy} className="btn-gold px-4 py-2 rounded-md text-xs">
                Probar
              </button>
            </div>
          </form>
        </div>
      </div>
    </section>
  );
}
