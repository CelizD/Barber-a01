/** Reject large bodies while streaming, including requests without Content-Length.
 * Stripe signatures are checked against the unchanged, valid UTF-8 payload. */
export class RequestBodyError extends Error {
  constructor(readonly status: 400 | 413) {
    super(status === 413 ? "Solicitud demasiado grande" : "Solicitud inválida");
  }
}

export async function readBoundedText(request: Request, maxBytes: number): Promise<string> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("Invalid body limit");
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    if (!/^\d+$/.test(declared)) throw new RequestBodyError(400);
    if (Number(declared) > maxBytes) throw new RequestBodyError(413);
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let size = 0, result = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new RequestBodyError(413);
      result += decoder.decode(value, { stream: true });
    }
    if (declared !== null && Number(declared) !== size) throw new RequestBodyError(400);
    return result + decoder.decode();
  } catch (error) {
    // Don't await cancellation: an uncooperative upload must not delay rejection.
    void reader.cancel().catch(() => {});
    throw error instanceof RequestBodyError ? error : new RequestBodyError(400);
  } finally {
    reader.releaseLock();
  }
}
