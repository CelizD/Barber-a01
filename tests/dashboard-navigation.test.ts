import { describe, expect, it } from "vitest";
import { filterNavigation, permittedNavigation } from "@/lib/dashboard-navigation";

const groups = [
  { title: "Operación diaria", items: [{ id: "agenda", label: "Agenda" }] },
  { title: "Caja y finanzas", items: [{ id: "receipts", label: "Facturación y tickets" }] },
  { title: "Administración", items: [{ id: "audit", label: "Auditoría" }] },
];
describe("dashboard navigation", () => {
  it("normalizes accents, casing and whitespace and supports multiple terms", () => {
    expect(filterNavigation(groups, "  FINANZAS facturacion  ")).toEqual([groups[1]]);
    expect(filterNavigation(groups, "auditoria")).toEqual([groups[2]]);
  });
  it("preserves order and all items for empty searches", () => {
    expect(filterNavigation(groups, "  ")).toEqual(groups);
  });
  it("does not reveal disallowed modules or empty groups", () => {
    const authorized = permittedNavigation(groups, id => id === "agenda");
    expect(authorized).toEqual([groups[0]]);
    expect(filterNavigation(authorized, "facturacion")).toEqual([]);
    expect(filterNavigation(authorized, "administracion")).toEqual([]);
  });
  it("handles sessions with no authorized modules and no matches", () => {
    expect(permittedNavigation(groups, () => false)).toEqual([]);
    expect(filterNavigation(groups, "unknown")).toEqual([]);
  });
});
