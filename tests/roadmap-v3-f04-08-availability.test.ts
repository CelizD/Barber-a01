import { describe, expect, it } from "vitest";
import { computeAvailableSlots, isCalendarDate } from "@/modules/booking/availability";
const base = { dateYmd: "2028-02-29", scheduleStart: "09:00", scheduleEnd: "10:00", durationMinutes: 30, busyIntervals: [], now: new Date("2028-02-28T00:00:00Z") };
describe("F04.08 availability input validation", () => {
  it("rejects impossible dates", () => { expect(isCalendarDate("2027-02-29")).toBe(false); expect(computeAvailableSlots({...base, dateYmd: "2028-02-30"})).toEqual([]); });
  it("accepts leap dates", () => { expect(isCalendarDate(base.dateYmd)).toBe(true); expect(computeAvailableSlots(base)).toHaveLength(2); });
  it("rejects malformed clocks", () => { expect(computeAvailableSlots({...base, scheduleStart: "09:99"})).toEqual([]); });
  it("rejects fractional steps and durations", () => { expect(computeAvailableSlots({...base, stepMinutes: 1e-12})).toEqual([]); expect(computeAvailableSlots({...base, durationMinutes: 0.5})).toEqual([]); });
});
