"use client";

import { Bell } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSupportLiveResource } from "@/hooks/useSupportLiveResource";

type Activity = { id: string; ticketId: string; priority: string; createdAt: string };

export function SupportActivityBell({ staff, onOpen }: { staff: boolean; onOpen: () => void }) {
  const live = useSupportLiveResource<{ events: Activity[] }>(
    staff ? "/api/admin/tickets/activity" : "/api/support/tickets/activity",
    4000,
  );
  const seen = useRef<Set<string> | null>(null);
  const [unread, setUnread] = useState<Activity[]>([]);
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
      setUnread([]);
      seen.current = null;
      return;
    }
    if (!live.data) return;
    const events = live.data.events;
    if (!seen.current) {
      // Existing messages predate this dashboard session, not new events.
      seen.current = new Set(events.map((e) => e.id));
      return;
    }
    const fresh = events.filter((event) => !seen.current!.has(event.id));
    // Match the bounded server activity window; avoid an ever-growing memory footprint.
    seen.current = new Set(events.map((e) => e.id));
    if (!fresh.length) return;
    setUnread((previous) => [...fresh, ...previous].slice(0, 100));
    const urgent = fresh.some((e) => e.priority === "URGENT");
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
  const urgentCount = unread.filter((e) => e.priority === "URGENT").length;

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
          {unread.length} {unread.length === 1 ? "aviso nuevo" : "avisos nuevos"}
          {urgentCount ? " · Urgente" : ""}
        </span>
      </button>
      {unread.length > 0 && (
        <button type="button" className="underline" onClick={() => setUnread([])}>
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
