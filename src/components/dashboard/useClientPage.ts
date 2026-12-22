"use client";

import { useEffect, useState } from "react";

interface ClientPage<T> {
  clients: T[];
  nextCursor: string | null;
}

/** Keep only one page of private CRM results in memory, never browser storage. */
export function useClientPage<T>(view: "crm" | "selector", enabled = true) {
  const [query, setQuery] = useState("");
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; page?: ClientPage<T>; error?: string }>();
  const cursor = cursors.at(-1) ?? null;
  const key = JSON.stringify([query, cursor, revision, view]);
  useEffect(() => {
    if (!enabled) { setResult(undefined); return; }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ view, limit: "50", q: query.trim() });
        if (cursor) params.set("cursor", cursor);
        const response = await fetch("/api/clients?" + params, {
          cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw new Error("No se pudieron consultar los clientes.");
        const page: ClientPage<T> = await response.json();
        if (!controller.signal.aborted) setResult({ key, page });
      } catch {
        if (!controller.signal.aborted) setResult({ key, error: "No se pudieron consultar los clientes." });
      }
    }, query ? 300 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [enabled, query, cursor, key, view]);
  const current = enabled && result?.key === key ? result : undefined;
  return {
    query,
    search(value: string) { setQuery(value); setCursors([null]); },
    clients: current?.page?.clients ?? [],
    loading: enabled && !current,
    error: current?.error,
    page: cursors.length,
    hasNext: Boolean(current?.page?.nextCursor),
    next() { const next = current?.page?.nextCursor; if (next) setCursors(prev => [...prev, next]); },
    previous() { setCursors(prev => prev.length > 1 ? prev.slice(0, -1) : prev); },
    refresh() { setRevision(prev => prev + 1); },
    update(updater: (client: T) => T) {
      setResult(prev => prev?.page ? { ...prev, page: { ...prev.page, clients: prev.page.clients.map(updater) } } : prev);
    },
  };
}
