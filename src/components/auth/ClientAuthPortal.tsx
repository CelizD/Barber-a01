"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { BrandMark } from "@/components/brand/BarbertheusBrand";
import { ArrowRight, BellRing, QrCode, Star } from "lucide-react";

export function ClientAuthPortal() {
  const router = useRouter();
  const [mode, setMode] = useState<"login" | "register">("register");
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const endpoint = mode === "register" ? "/api/public/client-signup" : "/api/auth/login";
      const payload =
        mode === "register"
          ? { fullName, email, phone, password }
          : { email, password };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "No fue posible iniciar sesión.");
        return;
      }
      router.push("/dashboard/client");
      router.refresh();
    } catch {
      setError("Error de conexión con el servidor.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-black text-[#f5f5f7] flex flex-col">
      <header className="apple-nav sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-5 sm:px-6 h-14 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5">
            <BrandMark />
            <span className="text-[15px] font-semibold tracking-[-0.02em]">
              BARBERTHEUS <span className="text-[#86868b] font-normal">Clientes</span>
            </span>
          </Link>
          <div className="flex items-center gap-3 text-xs">
            <Link href="/marketplace" className="text-[#86868b] hover:text-[#f5f5f7]">
              Explorar barberías
            </Link>
            <Link href="/login" className="btn-ghost px-3.5 py-1.5 rounded-full">
              Soy dueño / barbero
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-5xl mx-auto w-full px-6 py-14 sm:py-20 grid grid-cols-1 lg:grid-cols-12 gap-12 items-start">
        {/* Left: Client benefits */}
        <div className="lg:col-span-6 space-y-6">
          <p className="text-xs uppercase tracking-[0.2em] text-[#d4b06a] font-medium">
            Sesión de Clientes · Gratis
          </p>
          <h1 className="text-3xl sm:text-5xl font-semibold tracking-[-0.035em] leading-[1.06]">
            Tus citas, QR, barberías y ofertas en un solo lugar.
          </h1>
          <p className="text-sm sm:text-base text-[#86868b] leading-relaxed">
            Crea tu cuenta gratuita de cliente en segundos para llevar el control de tus cortes en cualquier barbería de la red Vorantheus.
          </p>

          <div className="border-y border-white/[0.1] divide-y divide-white/[0.1]">
            <div className="py-4 flex items-start gap-3">
              <QrCode className="h-4 w-4 text-[#d4b06a] mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-medium text-[#f5f5f7]">Folios y Códigos QR siempre a la mano</p>
                <p className="text-xs text-[#86868b] mt-0.5">
                  Presenta tu QR al llegar y gestiona o reprograma tus citas sin complicaciones.
                </p>
              </div>
            </div>
            <div className="py-4 flex items-start gap-3">
              <BellRing className="h-4 w-4 text-[#d4b06a] mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-medium text-[#f5f5f7]">Sigue barberías y recibe promociones</p>
                <p className="text-xs text-[#86868b] mt-0.5">
                  Entérate antes que nadie de ofertas especiales, horas felices y campañas exclusivas.
                </p>
              </div>
            </div>
            <div className="py-4 flex items-start gap-3">
              <Star className="h-4 w-4 text-[#d4b06a] mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-medium text-[#f5f5f7]">Califica a tus barberos y acumula puntos</p>
                <p className="text-xs text-[#86868b] mt-0.5">
                  Tus reseñas verificadas impulsan el ranking de los mejores barberos de tu zona.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Right: Auth form */}
        <div className="lg:col-span-6 lg:border-l lg:border-white/[0.1] lg:pl-10">
          <div className="inline-flex border border-white/[0.12] rounded-full p-0.5 bg-white/[0.02] mb-6">
            <button
              type="button"
              onClick={() => {
                setMode("register");
                setError(null);
              }}
              className={`px-4 py-1.5 rounded-full text-xs font-medium transition-colors ${
                mode === "register"
                  ? "bg-[#f5f5f7] text-black"
                  : "text-[#86868b] hover:text-[#f5f5f7]"
              }`}
            >
              Crear cuenta
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setError(null);
              }}
              className={`px-4 py-1.5 rounded-full text-xs font-medium transition-colors ${
                mode === "login"
                  ? "bg-[#f5f5f7] text-black"
                  : "text-[#86868b] hover:text-[#f5f5f7]"
              }`}
            >
              Ya tengo cuenta
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === "register" && (
              <>
                <div>
                  <label className="block text-xs text-[#86868b] mb-1">Nombre completo</label>
                  <input
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Ej. Carlos Mendoza"
                    className="input-dark w-full rounded-xl px-4 py-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#86868b] mb-1">Teléfono / WhatsApp</label>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+52 55 1234 5678"
                    className="input-dark w-full rounded-xl px-4 py-3 text-sm"
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-xs text-[#86868b] mb-1">Correo electrónico</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="tu@correo.com"
                className="input-dark w-full rounded-xl px-4 py-3 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs text-[#86868b] mb-1">Contraseña</label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Mínimo 6 caracteres"
                className="input-dark w-full rounded-xl px-4 py-3 text-sm"
              />
            </div>

            {error && (
              <div className="border-y border-red-500/35 bg-red-500/[0.08] px-4 py-2.5 text-xs text-red-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="btn-gold w-full py-3 rounded-full text-sm inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {busy
                ? "Procesando..."
                : mode === "register"
                  ? "Crear mi cuenta de cliente"
                  : "Entrar a mi cuenta"}
              <ArrowRight className="h-4 w-4" />
            </button>

            {mode === "login" && (
              <p className="text-center text-xs">
                <Link href="/login/recuperar" className="text-[#d4b06a] hover:underline">¿Olvidaste tu contraseña?</Link>
              </p>
            )}
          </form>
        </div>
      </main>
    </div>
  );
}
