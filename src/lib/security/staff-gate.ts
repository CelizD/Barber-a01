export const STAFF_GATE_COOKIE = "vorantheus_staff_gate";
const GATE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function constantTimeEquals(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function getStaffGateConfig(): { user: string; pass: string } | null {
  const user = process.env.STAFF_BASIC_USER?.trim();
  const pass = process.env.STAFF_BASIC_PASS?.trim();
  if (!user || !pass) return null;
  return { user, pass };
}

export function isStaffGateEnabled(): boolean {
  if (process.env.STAFF_GATE_ENABLED?.trim().toLowerCase() !== "true") {
    return false;
  }
  return getStaffGateConfig() !== null;
}

export function verifyStaffGateCredentials(
  providedUser: string,
  providedPass: string,
  override?: { user: string; pass: string } | null,
): boolean {
  const cfg = override !== undefined ? override : getStaffGateConfig();
  if (!cfg) return true;
  const uMatch = constantTimeEquals(providedUser.trim(), cfg.user.trim());
  const pMatch = constantTimeEquals(providedPass.trim(), cfg.pass.trim());
  return uMatch && pMatch;
}

async function computeHmacHex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function deriveSigningSecret(cfg: { user: string; pass: string }): string {
  const pepper = process.env.JWT_SECRET?.trim() || "vorantheus-staff-gate-v1";
  return `${pepper}:${cfg.user}:${cfg.pass}`;
}

export async function createStaffGateToken(
  override?: { user: string; pass: string } | null,
): Promise<string | null> {
  const cfg = override !== undefined ? override : getStaffGateConfig();
  if (!cfg) return null;
  const expiresAt = Date.now() + GATE_TTL_MS;
  const payload = `v1.${expiresAt}`;
  const sig = await computeHmacHex(deriveSigningSecret(cfg), payload);
  return `${payload}.${sig}`;
}

export async function verifyStaffGateToken(
  token: string | null | undefined,
  override?: { user: string; pass: string } | null,
): Promise<boolean> {
  const cfg = override !== undefined ? override : getStaffGateConfig();
  if (!cfg) return true;
  if (!token) return false;

  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return false;

  const expiresAt = Number(parts[1]);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    return false;
  }

  const expectedSig = await computeHmacHex(
    deriveSigningSecret(cfg),
    `${parts[0]}.${parts[1]}`,
  );
  return constantTimeEquals(parts[2] ?? "", expectedSig);
}
