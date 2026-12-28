"use client";

import { useState } from "react";
import { BellPlus, CheckCircle2 } from "lucide-react";

interface Props {
  tenantSlug: string;
  serviceId: string;
  barberId: string;
  desiredDate: string;
  defaultOpen?: boolean;
}

export function PublicWaitlistCard({
  tenantSlug,
  serviceId,
  barberId,
  desiredDate,
  defaultOpen = false,
}: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const [windowPref, setWindowPref] = useState<"ANY" | "MORNING" | "AFTERNOON" | "EVENING">("ANY");
  const [clientName, setClientName] = useState("");
  const [clientPhone, setClientPhone] = useState("");
  const [clientEmail, setClientEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleJoin() {
    if (!clientName.trim() || !clientPhone.trim()) {
      setError("Ingresa tu nombre y teléfono para avisarte.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/public/${tenantSlug}/waitlist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceId,
          barberId: barberId || null,
          desiredDate,
          preferredTimeWindow: windowPref,
          clientName,
          clientPhone,
          clientEmail,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "No se pudo registrar en la lista de espera");
        return;
      }
      setDone(true);
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="mt-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-4 flex items-center gap-2.5 text-xs text-emerald-200">
        <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
        <span>
          ¡Listo! Te anotamos en la lista de espera inteligente para el <strong>{desiredDate}</strong>.
          {clientEmail.trim()
            ? " Si alguien cancela, te avisaremos por correo."
            : " Si alguien cancela, la barbería podrá contactarte por teléfono."}
        </span>
      </div>
    );
  }

  return (
    <div className="mt-4 rounded-lg border border-white/[0.08] bg-[#0d0d11] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-[#dfbe7a]">
          <BellPlus className="h-4 w-4 text-[#c9a45c]" />
          <span>¿Tu horario ideal está lleno para el {desiredDate}?</span>
        </div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="text-xs text-[#c9a45c] hover:underline font-medium"
        >
          {open ? "Ocultar" : "Anotarme en lista de espera"}
        </button>
      </div>

      {open && (
        <div className="mt-4 pt-4 border-t border-white/[0.08] space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              value={clientName}
              onChange={(e) => setClientName(e.target.value)}
              placeholder="Tu nombre *"
              className="input-dark rounded-md px-3 py-2 text-xs"
            />
            <input
              value={clientPhone}
              onChange={(e) => setClientPhone(e.target.value)}
              placeholder="WhatsApp / Teléfono *"
              className="input-dark rounded-md px-3 py-2 text-xs"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="email"
              value={clientEmail}
              onChange={(e) => setClientEmail(e.target.value)}
              placeholder="Correo (para recibir el aviso)"
              className="input-dark rounded-md px-3 py-2 text-xs"
            />
            <select
              aria-label="Horario preferido"
              value={windowPref}
              onChange={(e) =>
                setWindowPref(e.target.value as "ANY" | "MORNING" | "AFTERNOON" | "EVENING")
              }
              className="input-dark rounded-md px-3 py-2 text-xs"
            >
              <option value="ANY">Cualquier horario</option>
              <option value="MORNING">Mañana (09:00–12:00)</option>
              <option value="AFTERNOON">Tarde (12:00–17:00)</option>
              <option value="EVENING">Noche (17:00–20:00)</option>
            </select>
          </div>
          {error && <p className="text-xs text-red-300">{error}</p>}
          <button
            type="button"
            disabled={busy}
            onClick={handleJoin}
            className="btn-gold px-4 py-2 rounded-md text-xs"
          >
            {busy ? "Registrando..." : "Avisarme si alguien cancela"}
          </button>
        </div>
      )}
    </div>
  );
}
