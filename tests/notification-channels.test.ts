import { afterEach, describe, expect, it, vi } from "vitest";
import { isChannelLive } from "@/lib/integrations/notifications";

afterEach(() => vi.unstubAllEnvs());

describe("independent live switches per channel", () => {
  it.each([
    ["sandbox", "sandbox", false, false],
    ["live", undefined, true, false],
    ["live", "sandbox", true, false],
    ["sandbox", "live", false, false],
    ["live", "live", true, true],
  ])("NOTIFICATIONS_MODE=%s, WHATSAPP_NOTIFICATIONS_MODE=%s", (general, whatsapp, email, wa) => {
    vi.stubEnv("NOTIFICATIONS_MODE", general);
    vi.stubEnv("WHATSAPP_NOTIFICATIONS_MODE", whatsapp);
    expect(isChannelLive("EMAIL")).toBe(email);
    expect(isChannelLive("WHATSAPP")).toBe(wa);
  });
});
