/** Only accept HTTPS attachment links without embedded credentials. */
export function isSafeSupportAttachment(value: string): boolean {
  if (value === "") return true;
  if (value.length > 2048 || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}
