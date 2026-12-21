"use client";

import { useEffect, useState } from "react";
import { Check, LocateFixed, MapPin } from "lucide-react";

export function TenantLocationSettings() {
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const [googleMapsUrl, setGoogleMapsUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/tenant/location")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data?.location) return;
        if (data.location.latitude !== null && data.location.latitude !== undefined) {
          setLatitude(String(data.location.latitude));
        }
        if (data.location.longitude !== null && data.location.longitude !== undefined) {
          setLongitude(String(data.location.longitude));
        }
        if (data.location.googleMapsUrl) {
          setGoogleMapsUrl(String(data.location.googleMapsUrl));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  function handleDetectGps() {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setError("Tu navegador no soporta geolocalización.");
      return;
    }
    setLocating(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLatitude(pos.coords.latitude.toFixed(6));
        setLongitude(pos.coords.longitude.toFixed(6));
        setLocating(false);
        setMessage("Ubicación GPS detectada. Presiona Guardar ubicación para publicarla en el Marketplace.");
      },
      () => {
        setLocating(false);
        setError("No se pudo obtener tu ubicación. Activa el permiso de ubicación en el navegador o pega tu enlace de Google Maps.");
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const latNum = latitude.trim() ? Number(latitude) : null;
      const lngNum = longitude.trim() ? Number(longitude) : null;
      const res = await fetch("/api/tenant/location", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          latitude: Number.isFinite(latNum) ? latNum : null,
          longitude: Number.isFinite(lngNum) ? lngNum : null,
          googleMapsUrl: googleMapsUrl.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "No se pudo guardar la ubicación.");
        return;
      }
      if (data.location?.latitude !== null && data.location?.latitude !== undefined) {
        setLatitude(String(data.location.latitude));
      }
      if (data.location?.longitude !== null && data.location?.longitude !== undefined) {
        setLongitude(String(data.location.longitude));
      }
      setMessage("Ubicación guardada. Los clientes ya pueden encontrarte como barbería cercana en el Marketplace.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={handleSave}
      className="pt-8 mt-8 border-t border-white/[0.1] max-w-xl space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-[#f5f5f7] flex items-center gap-2">
            <MapPin className="h-4 w-4 text-[#d4b06a]" />
            Ubicación GPS para el Marketplace
          </h3>
          <p className="text-xs text-[#86868b] mt-0.5">
            Permite que los clientes activen su ubicación en marketplace-barber.vorantheus.com y encuentren tu barbería como la más cercana.
          </p>
        </div>
        <button
          type="button"
          disabled={locating}
          onClick={handleDetectGps}
          className="btn-ghost px-3.5 py-1.5 rounded-full text-xs inline-flex items-center gap-1.5 text-[#e6c88a]"
        >
          <LocateFixed className="h-3.5 w-3.5" />
          {locating ? "Detectando..." : "Detectar mi ubicación"}
        </button>
      </div>

      <div>
        <label className="block text-xs text-[#86868b] mb-1">
          Enlace de Google Maps (opcional — extrae coordenadas automáticamente)
        </label>
        <input
          type="url"
          value={googleMapsUrl}
          onChange={(e) => setGoogleMapsUrl(e.target.value)}
          placeholder="https://www.google.com/maps/@19.4326,-99.1332,17z"
          className="input-dark w-full rounded-lg px-3 py-2 text-xs sm:text-sm"
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs text-[#86868b] mb-1">Latitud</label>
          <input
            type="text"
            value={latitude}
            onChange={(e) => setLatitude(e.target.value)}
            placeholder="19.432608"
            className="input-dark w-full rounded-lg px-3 py-2 text-sm font-mono"
          />
        </div>
        <div>
          <label className="block text-xs text-[#86868b] mb-1">Longitud</label>
          <input
            type="text"
            value={longitude}
            onChange={(e) => setLongitude(e.target.value)}
            placeholder="-99.133209"
            className="input-dark w-full rounded-lg px-3 py-2 text-sm font-mono"
          />
        </div>
      </div>

      {message && (
        <p className="text-xs text-emerald-300 border-y border-emerald-500/30 bg-emerald-500/[0.08] px-3.5 py-2">
          {message}
        </p>
      )}
      {error && (
        <p className="text-xs text-red-300 border-y border-red-500/30 bg-red-500/[0.08] px-3.5 py-2">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={busy}
        className="btn-gold px-5 py-2 rounded-full text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
      >
        <Check className="h-3.5 w-3.5" />
        {busy ? "Guardando..." : "Guardar ubicación GPS"}
      </button>
    </form>
  );
}
