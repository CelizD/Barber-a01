"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type Snapshot<T> = {
  url: string;
  data: T | null;
  status: "loading" | "connected" | "retrying" | "unauthorized";
};

/** Sequential authenticated polling, bounded retries, no stale response after switching tickets. */
export function useSupportLiveResource<T>(url: string | null, interval = 4000) {
  const [snapshot, setSnapshot] = useState<Snapshot<T> | null>(null);
  const refreshRef = useRef<() => void>(() => undefined);
  const refresh = useCallback(() => refreshRef.current(), []);

  useEffect(() => {
    if (!url) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let failures = 0;
    let unauthorized = false;
    const schedule = () => {
      if (!stopped && !unauthorized) {
        const delay = Math.min(
          30000,
          Math.max(document.hidden ? 15000 : interval, interval * 2 ** failures),
        );
        timer = setTimeout(run, delay);
      }
    };
    async function run() {
      if (stopped || unauthorized || controller) return;
      if (timer) clearTimeout(timer);
      if (!navigator.onLine) {
        setSnapshot((prev) => ({
          url: url!,
          data: prev?.url === url ? prev.data : null,
          status: "retrying",
        }));
        schedule();
        return;
      }
      const active = new AbortController();
      controller = active;
      const deadline = setTimeout(() => active.abort(), 12000);
      try {
        const response = await fetch(url!, {
          cache: "no-store",
          credentials: "same-origin",
          signal: active.signal,
        });
        if (stopped || controller !== active || active.signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          unauthorized = true;
          if (!stopped && controller === active)
            setSnapshot({ url: url!, data: null, status: "unauthorized" });
          return;
        }
        if (!response.ok) throw new Error("Support sync failed");
        const data = (await response.json()) as T;
        if (stopped || controller !== active || active.signal.aborted) return;
        failures = 0;
        setSnapshot({ url: url!, data, status: "connected" });
      } catch {
        if (stopped || controller !== active) return;
        failures = Math.min(failures + 1, 4);
        setSnapshot((prev) => ({
          url: url!,
          data: prev?.url === url ? prev.data : null,
          status: "retrying",
        }));
      } finally {
        clearTimeout(deadline);
        if (controller === active) {
          controller = undefined;
          schedule();
        }
      }
    }
    function restart() {
      if (stopped || unauthorized) return;
      if (timer) clearTimeout(timer);
      const old = controller;
      controller = undefined;
      old?.abort();
      void run();
    }
    function visible() {
      if (!document.hidden) restart();
    }
    refreshRef.current = restart;
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", restart);
    window.addEventListener("offline", restart);
    void run();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      controller?.abort();
      refreshRef.current = () => undefined;
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", restart);
      window.removeEventListener("offline", restart);
    };
  }, [url, interval]);

  return {
    data: snapshot?.url === url ? snapshot.data : null,
    status: snapshot?.url === url ? snapshot.status : "loading",
    refresh,
  };
}
