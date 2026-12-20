import * as OTPAuth from "otpauth";

const ISSUER = "Vorantheus Barber";

export function generateTotpSecret(): string {
  const secret = new OTPAuth.Secret({ size: 20 });
  return secret.base32;
}

export function buildTotp(secretBase32: string, accountEmail: string): OTPAuth.TOTP {
  return new OTPAuth.TOTP({
    issuer: ISSUER,
    label: accountEmail,
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
}

export function buildTotpUri(secretBase32: string, accountEmail: string): string {
  return buildTotp(secretBase32, accountEmail).toString();
}

export function verifyTotpCode(secretBase32: string, accountEmail: string, code: string): boolean {
  const cleaned = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(cleaned)) return false;
  const totp = buildTotp(secretBase32, accountEmail);
  const delta = totp.validate({ token: cleaned, window: 1 });
  return delta !== null;
}

export function generateCurrentTotpCode(secretBase32: string, accountEmail: string): string {
  return buildTotp(secretBase32, accountEmail).generate();
}
