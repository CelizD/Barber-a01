"use client";

import { Bell } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSupportLiveResource, type ActivitySummary } from "@/hooks/useSupportLiveResource";

export function SupportActivityBell({ staff, onOpen }: { staff: boolean; onOpen: () => void }) {
  const live = useSupportLiveResource<ActivitySummary>(
    staff ? "/api/admin/tickets/activity" : "/api/support/tickets/activity",
    10000, true,
  );
  const previous = useRef<ActivitySummary>({ count: 0, urgentCount: 0 });
  const [read, setRead] = useState<ActivitySummary>({ count: 0, urgentCount: 0 });
  const [browserAlerts, setBrowserAlerts] = useState(false);
  const [sound, setSound] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  useEffect(
    () => () => {
      void audio.current?.close().catch(() => undefined);
    },
    [],
  );
  useEffect(() => {
    if (live.status === "unauthorized") {
      setRead({ count: 0, urgentCount: 0 });
      previous.current = { count: 0, urgentCount: 0 };
      return;
    }
    if (!live.data) return;
    const fresh = live.data.count - previous.current.count;
    const urgent = live.data.urgentCount > previous.current.urgentCount;
    previous.current = live.data;
    if (fresh <= 0) return;
    if (
      browserAlerts &&
      typeof Notification !== "undefined" &&
      Notification.permission === "granted"
    ) {
      try {
        new Notification(urgent ? "Soporte: mensaje urgente" : "Barbertheus: soporte", {
          body: "Hay nueva actividad de soporte. Abre el panel autenticado para verla.",
          tag: "barbertheus-support",
        });
      } catch {
        /* Browser/OS may not support this notification surface. */
      }
    }
    const ctx = audio.current;
    if (sound && ctx?.state === "running") {
      try {
        const tone = ctx.createOscillator();
        const gain = ctx.createGain();
        tone.frequency.value = urgent ? 880 : 660;
        gain.gain.setValueAtTime(0.07, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
        tone.connect(gain).connect(ctx.destination);
        tone.start();
        tone.stop(ctx.currentTime + 0.25);
      } catch {
        /* Sound is optional; the visible alert remains. */
      }
    }
  }, [live.data, live.status, browserAlerts, sound]);
  const unread = Math.max(0, (live.data?.count ?? 0) - read.count);
  const urgentCount = Math.max(0, (live.data?.urgentCount ?? 0) - read.urgentCount);

  async function toggleSound() {
    if (sound) {
      setSound(false);
      return;
    }
    try {
      audio.current ??= new AudioContext();
      await audio.current.resume();
      setSound(audio.current.state === "running");
    } catch {
      setSound(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs" aria-label="Avisos de soporte">
      <button
        type="button"
        className="btn-ghost rounded-full px-3 py-2 flex items-center gap-2"
        onClick={onOpen}
      >
        <Bell className="h-4 w-4" /> Soporte
        <span
          role="status"
          aria-live="polite"
          className={urgentCount ? "text-red-400 font-semibold" : "text-[#d4b06a]"}
        >
          {unread} {unread === 1 ? "aviso nuevo" : "avisos nuevos"}
          {urgentCount ? " · Urgente" : ""}
        </span>
      </button>
      {unread > 0 && (
        <button type="button" className="underline" onClick={() => setRead(live.data ?? { count: 0, urgentCount: 0 })}>
          Marcar avisos como leídos
        </button>
      )}
      <button
        type="button"
        className="btn-ghost rounded-full px-3 py-2"
        aria-pressed={sound}
        onClick={() => void toggleSound()}
      >
        Sonido: {sound ? "sí" : "no"}
      </button>
      <button
        type="button"
        className="btn-ghost rounded-full px-3 py-2"
        aria-pressed={browserAlerts}
        onClick={async () => {
          if (browserAlerts) setBrowserAlerts(false);
          else {
            try {
              if (typeof Notification === "undefined") return;
              setBrowserAlerts((await Notification.requestPermission()) === "granted");
            } catch {
              setBrowserAlerts(false);
            }
          }
        }}
      >
        Avisos del navegador: {browserAlerts ? "sí" : "no"}
      </button>
      {live.status === "retrying" && <span role="status">Reconectando avisos…</span>}
      {live.status === "unauthorized" && <span role="status">Sesión o permiso vencido.</span>}
    </div>
  );
}
