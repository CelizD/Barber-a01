"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type Snapshot<T> = {
  url: string;
  data: T | null;
  status: "loading" | "connected" | "retrying" | "unauthorized";
};

/** Sequential authenticated polling, bounded retries, no stale response after switching tickets. */
export type ActivitySummary = { count: number; urgentCount: number };
type ActivityPage = {
  events: { id: string; priority: string }[];
  cursor: string;
  hasMore: boolean;
};
export function useSupportLiveResource<T>(
  url: string | null,
  interval = 10000,
  incremental = false,
  expectedScope?: string,
) {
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
    let cursor: string | null = null;
    let activity = { count: 0, urgentCount: 0 };
    let hasMore = false;
    const schedule = () => {
      if (!stopped && !unauthorized) {
        const delay =
          hasMore && failures === 0 && navigator.onLine
            ? 250
            : Math.min(
                30000,
                Math.max(document.hidden ? 30000 : interval, interval * 2 ** failures) +
                  Math.random() * 500,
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
        const response = await fetch(
          incremental && cursor ? `${url}?cursor=${encodeURIComponent(cursor)}` : url!,
          {
            cache: "no-store",
            credentials: "same-origin",
            signal: active.signal,
          },
        );
        if (stopped || controller !== active) return;
        if (active.signal.aborted) throw new Error("Support sync timeout");
        if (response.status === 401 || response.status === 403) {
          unauthorized = true;
          if (!stopped && controller === active)
            setSnapshot({ url: url!, data: null, status: "unauthorized" });
          return;
        }
        if (!response.ok) throw new Error("Support sync failed");
        const data = (await response.json()) as T;
        if (stopped || controller !== active) return;
        if (active.signal.aborted) throw new Error("Support sync timeout");
        if (expectedScope && (data as {scope?: string}).scope !== expectedScope) {
          unauthorized = true;
          setSnapshot({ url: url!, data: null, status: "unauthorized" });
          return;
        }
        if (incremental) {
          const page = data as ActivityPage;
          if (
            !Array.isArray(page.events) ||
            typeof page.cursor !== "string" ||
            typeof page.hasMore !== "boolean"
          )
            throw new Error("Invalid activity response");
          activity = {
            count: activity.count + page.events.length,
            urgentCount:
              activity.urgentCount + page.events.filter((e) => e.priority === "URGENT").length,
          };
          cursor = page.cursor;
          hasMore = page.hasMore;
        }
        failures = 0;
        setSnapshot({ url: url!, data: incremental ? (activity as T) : data, status: "connected" });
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
      // Focus and visibilitychange commonly fire together. Reuse an active
      // authenticated request rather than aborting/restarting it.
      if (!document.hidden && !controller) restart();
    }
    refreshRef.current = restart;
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", restart);
    window.addEventListener("focus", visible);
    window.addEventListener("offline", restart);
    void run();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      controller?.abort();
      refreshRef.current = () => undefined;
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", restart);
      window.removeEventListener("focus", visible);
      window.removeEventListener("offline", restart);
    };
  }, [url, interval, incremental, expectedScope]);

  const sameScope = !expectedScope || !snapshot?.data || (snapshot.data as {scope?:string}).scope === expectedScope;
  return {
    data: snapshot?.url === url && sameScope ? snapshot.data : null,
    status: snapshot?.url === url ? snapshot.status : "loading",
    refresh,
  };
}
