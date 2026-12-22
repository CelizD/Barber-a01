import QRCode from "qrcode";

// Cache ONLY the deterministic QR of a public URL. Never hold a queue, session,
// or private tenant data here. Key includes the origin; a renamed slug misses.
const maxEntries = 128;
const cache = new Map<string, Promise<string>>();

export async function getWalkInReceptionQr(tenantSlug: string): Promise<{
  walkInUrl: string;
  qrDataUrl: string;
}> {
  const appUrl = process.env.APP_URL ?? "http://localhost:3000";
  const walkInUrl = `${appUrl}/b/${tenantSlug}/walkin`;
  let pending = cache.get(walkInUrl);
  if (pending) {
    cache.delete(walkInUrl);
    cache.set(walkInUrl, pending);
  } else {
    pending = QRCode.toDataURL(walkInUrl, {
      margin: 1,
      width: 220,
      color: { dark: "#09090b", light: "#f4f1ea" },
    });
    cache.set(walkInUrl, pending);
    if (cache.size > maxEntries) cache.delete(cache.keys().next().value!);
    // A failed generation must not poison future requests.
    const entry = pending;
    void entry.catch(() => {
      if (cache.get(walkInUrl) === entry) cache.delete(walkInUrl);
    });
  }
  return { walkInUrl, qrDataUrl: await pending };
}
