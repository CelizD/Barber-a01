"use client";
import { useRef, useState } from "react";

type Draft = { body: string; isInternalNote: boolean; messageId?: string };
const empty: Draft = { body: "", isInternalNote: false };

/** Drafts are keyed by ticket. A retry of an unchanged payload reuses its message
 * UUID, including when the server committed but the response was lost. */
export function useSupportReplyDrafts(ticketId: string | null) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const draft = ticketId ? (drafts[ticketId] ?? empty) : empty;
  function edit(patch: Partial<Pick<Draft, "body" | "isInternalNote">>) {
    if (!ticketId || inFlight.current) return;
    setDrafts((previous) => {
      const current = previous[ticketId] ?? empty;
      const next = { ...current, ...patch };
      if (next.body !== current.body || next.isInternalNote !== current.isInternalNote)
        delete next.messageId;
      return { ...previous, [ticketId]: next };
    });
  }
  async function send(sendRequest: (id: string, payload: Required<Draft>) => Promise<void>) {
    if (!ticketId || !draft.body.trim() || inFlight.current) return false;
    const id = ticketId;
    const payload = { ...draft, messageId: draft.messageId ?? crypto.randomUUID() };
    inFlight.current = true;
    setBusy(true);
    setDrafts((previous) => ({ ...previous, [id]: payload }));
    try {
      await sendRequest(id, payload);
      setDrafts((previous) => {
        const next = { ...previous };
        delete next[id];
        return next;
      });
      return true;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return { draft, edit, send, busy };
}
