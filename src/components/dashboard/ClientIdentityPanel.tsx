"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

export function ClientIdentityPanel({ email, initialVerified }: { email: string; initialVerified: boolean }) {
  const router = useRouter();
  const [verified, setVerified] = useState(initialVerified);
  const [code, setCode] = useState("");
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function submit(body: Record<string, string>) {
    setBusy(true); setMessage("");
    try {
      const res = await fetch("/api/client/identity", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "No se pudo completar la solicitud");
      if (data.verified) { setVerified(true); setCode(""); router.refresh(); }
      setMessage(body.action === "claim" ? "Si los datos coinciden, el dueño de la barbería revisará tu solicitud." :
        data.verified ? "Correo verificado." : "Revisa tu bandeja de entrada. El código caduca en 10 minutos.");
      if (body.action === "claim") setLink("");
    } catch (err) { setMessage(err instanceof Error ? err.message : "Intenta de nuevo"); }
    finally { setBusy(false); }
  }
  function claim() {
    try {
      const path = new URL(link).pathname.match(/^\/b\/([^/]+)\/booking\/([^/]+)\/?$/);
      if (!path) throw new Error();
      void submit({ action: "claim", slug: decodeURIComponent(path[1]), token: decodeURIComponent(path[2]) });
    } catch { setMessage("Pega el enlace completo de gestión de tu cita, no el folio corto."); }
  }
  return <section className="mb-4 space-y-3 rounded-xl border border-[#424242] p-4">
    <h2 className="font-semibold">{verified ? "Correo verificado" : "Verifica tu correo"}</h2>
    <p className="text-sm text-[#a19d94]">{email}</p>
    {!verified ? <>
      <p className="text-sm">Confirma tu correo para solicitar acceso seguro a tus citas anteriores.</p>
      <button type="button" className="rounded-md border px-3 py-2 text-sm" disabled={busy} onClick={() => void submit({ action: "send" })}>Enviar código</button>
      <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void submit({ action: "verify", code }); }}>
        <input aria-label="Código de verificación" className="input-dark rounded-md px-3 py-2" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, "").slice(0, 8))} inputMode="numeric" autoComplete="one-time-code" placeholder="Código de 8 dígitos" required />
        <button className="rounded-md border px-3 py-2 text-sm" disabled={busy || code.length !== 8}>Verificar</button>
      </form>
    </> : <form className="space-y-2" onSubmit={e => { e.preventDefault(); claim(); }}>
      <p className="text-sm">Recupera tu historial de una barbería: usa el enlace de gestión de una cita anterior registrada con este correo. El dueño deberá confirmar tu identidad. Si tu cita no tenía correo, contacta a la barbería.</p>
      <input aria-label="Enlace de gestión de cita" type="url" className="input-dark w-full rounded-md px-3 py-2" value={link} onChange={e => setLink(e.target.value)} placeholder="Enlace de tu cita" required />
      <button className="rounded-md border px-3 py-2 text-sm" disabled={busy}>Solicitar historial</button>
    </form>}
    {message && <p role="status" className="text-sm">{message}</p>}
  </section>;
}
