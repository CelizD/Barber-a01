import { describe, expect, it, vi } from "vitest";
const qr = vi.hoisted(() => ({ generate: vi.fn(async (url: string) => "qr:" + url) }));
vi.mock("qrcode", () => ({ default: { toDataURL: qr.generate } }));
import { getWalkInReceptionQr } from "@/modules/walkin/reception-qr";

describe("public reception QR cache", () => {
  it("deduplicates concurrent generation and separates URLs", async () => {
    const first = await Promise.all([getWalkInReceptionQr("test-a"), getWalkInReceptionQr("test-a")]);
    expect(first[0]).toEqual(first[1]);
    expect(qr.generate).toHaveBeenCalledTimes(1);
    const other = await getWalkInReceptionQr("test-b");
    expect(other.walkInUrl).not.toBe(first[0].walkInUrl);
    expect(qr.generate).toHaveBeenCalledTimes(2);
  });
  it("evicts old keys and retries failures", async () => {
    qr.generate.mockRejectedValueOnce(new Error("temporary error"));
    await expect(getWalkInReceptionQr("retry")).rejects.toThrow("temporary");
    await expect(getWalkInReceptionQr("retry")).resolves.toHaveProperty("qrDataUrl");
    for (let i = 0; i < 128; i++) await getWalkInReceptionQr("evict-" + i);
    const calls = qr.generate.mock.calls.length;
    await getWalkInReceptionQr("test-a");
    expect(qr.generate.mock.calls.length).toBe(calls + 1);
  });
});
