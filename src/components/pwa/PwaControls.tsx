"use client";

import { useEffect, useState } from "react";
import { Bell, BellRing, Check, Download, Smartphone } from "lucide-react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

interface Props {
  tenantSlug?: string | null;
  compact?: boolean;
}

export function PwaControls({ tenantSlug, compact = false }: Props) {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIos, setIsIos] = useState(false);
  const [showIosHint, setShowIosHint] = useState(false);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [statusToast, setStatusToast] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      ("standalone" in window.navigator &&
        Boolean((window.navigator as { standalone?: boolean }).standalone));
    setIsInstalled(standalone);

    const ua = window.navigator.userAgent.toLowerCase();
    setIsIos(/iphone|ipad|ipod/.test(ua));

    // Register Service Worker
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js")
        .then((reg) => reg.pushManager.getSubscription())
        .then((sub) => {
          if (sub) setPushSubscribed(true);
        })
        .catch(() => undefined);
    }

    function handleBeforeInstall(e: Event) {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    }

    function handleAppInstalled() {
      setIsInstalled(true);
      setDeferredPrompt(null);
      setStatusToast("Vorantheus instalado en tu pantalla de inicio.");
    }

    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    window.addEventListener("appinstalled", handleAppInstalled);

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  async function handleInstall() {
    if (deferredPrompt) {
      try {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice.outcome === "accepted" || choice.outcome === "dismissed") {
          setDeferredPrompt(null);
        }
      } catch {
        setStatusToast(
          "El navegador no pudo iniciar la instalación. Usa el menú de tu navegador para instalar la app.",
        );
        setDeferredPrompt(null);
      }
      return;
    }
    if (isIos) setShowIosHint((v) => !v);
  }

  async function handleTogglePush() {
    if (
      typeof window === "undefined" ||
      !("Notification" in window) ||
      !("serviceWorker" in navigator)
    ) {
      setStatusToast("Tu navegador no soporta notificaciones push.");
      return;
    }

    setPushBusy(true);
    setStatusToast(null);
    try {
      const registration = await navigator.serviceWorker.ready;

      if (pushSubscribed) {
        const existing = await registration.pushManager.getSubscription();
        if (existing) {
          await fetch("/api/push/subscribe", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ endpoint: existing.endpoint }),
          });
          await existing.unsubscribe();
        }
        setPushSubscribed(false);
        setStatusToast("Alertas push desactivadas en este dispositivo.");
        return;
      }

      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setStatusToast("Permiso de notificaciones denegado en el navegador.");
        return;
      }

      const keyRes = await fetch("/api/push/subscribe");
      const keyData = await keyRes.json();
      if (!keyData.configured || !keyData.vapidPublicKey) {
        // Permission granted locally even if VAPID keys are not configured yet on server
        setStatusToast(
          "Permiso activo. Configura VAPID_PUBLIC_KEY en producción para push en segundo plano.",
        );
        return;
      }

      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(keyData.vapidPublicKey),
        }));

      const subJson = subscription.toJSON();
      const saveRes = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpoint: subJson.endpoint,
          keys: subJson.keys,
          tenantSlug: tenantSlug ?? undefined,
        }),
      });

      if (!saveRes.ok) {
        setStatusToast(saveRes.status === 401 ? "Inicia sesión para activar las alertas push." : "No se pudo registrar el dispositivo para alertas push.");
        return;
      }

      setPushSubscribed(true);
      setStatusToast("¡Alertas push activadas en este dispositivo!");
    } catch {
      setStatusToast("No se pudieron activar las alertas push.");
    } finally {
      setPushBusy(false);
    }
  }

  const canShowInstall = !isInstalled && (Boolean(deferredPrompt) || isIos);

  return (
    <div className="relative flex items-center gap-2">
      {canShowInstall && (
        <button
          type="button"
          onClick={handleInstall}
          className="btn-ghost px-2.5 py-1.5 rounded-md text-xs flex items-center gap-1.5 text-[#dfbe7a]"
          title="Instalar en pantalla de inicio"
        >
          {isIos ? <Smartphone className="h-3.5 w-3.5" /> : <Download className="h-3.5 w-3.5" />}
          <span className={compact ? "hidden sm:inline" : ""}>Instalar App</span>
        </button>
      )}

      <button
        type="button"
        onClick={handleTogglePush}
        disabled={pushBusy}
        className={`px-2.5 py-1.5 rounded-md text-xs flex items-center gap-1.5 border transition-colors ${
          pushSubscribed
            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
            : "btn-ghost text-[#a19d94] hover:text-[#f4f1ea]"
        }`}
        title={
          pushSubscribed
            ? "Alertas push activas (clic para desactivar)"
            : "Activar notificaciones push"
        }
      >
        {pushSubscribed ? (
          <>
            <BellRing className="h-3.5 w-3.5" />
            <span className={compact ? "hidden md:inline" : ""}>Push activo</span>
            <Check className="h-3 w-3" />
          </>
        ) : (
          <>
            <Bell className="h-3.5 w-3.5" />
            <span className={compact ? "hidden md:inline" : ""}>
              {pushBusy ? "..." : "Alertas"}
            </span>
          </>
        )}
      </button>

      {showIosHint && (
        <div className="absolute right-0 top-10 z-50 w-64 rounded-lg border border-[#c9a45c]/40 bg-[#111115] p-3 text-[11px] text-[#f4f1ea] shadow-xl">
          <p className="font-semibold text-[#dfbe7a]">Instalar en iPhone / iPad</p>
          <p className="mt-1 text-[#a19d94]">
            Toca el botón <strong>Compartir</strong> en Safari y elige{" "}
            <strong>&ldquo;Agregar a inicio&rdquo;</strong> para tener el icono de Vorantheus en tu
            pantalla.
          </p>
        </div>
      )}

      {statusToast && (
        <div className="absolute right-0 top-10 z-50 w-72 rounded-lg border border-[#c9a45c]/40 bg-[#111115] px-3 py-2 text-[11px] text-[#dfbe7a] shadow-xl flex items-center justify-between gap-2">
          <span>{statusToast}</span>
          <button
            type="button"
            onClick={() => setStatusToast(null)}
            className="text-[#a19d94] hover:text-[#f4f1ea]"
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
