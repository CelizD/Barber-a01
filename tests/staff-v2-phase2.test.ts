import { describe, expect, it } from "vitest";
import { db } from "@/db";
import { saasKbArticles, saasNotificationTemplates } from "@/db/schema";
import { buildCsvDocument, toCsvCell } from "@/lib/csv";

describe("Staff OS v2.0 Phase 2 — Reports CSV, Templates & Knowledge Base", () => {
  it("builds RFC-4180 UTF-8 BOM CSV with proper escaping for Spanish accents and quotes", () => {
    expect(toCsvCell('Barbería "Elite", CDMX')).toBe('"Barbería ""Elite"", CDMX"');
    const csv = buildCsvDocument(
      ["Barbería", "Plan", "Monto"],
      [["Vorantheus Club", "Pro", "999.00"]],
    );
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("Barbería,Plan,Monto");
    expect(csv).toContain("Vorantheus Club,Pro,999.00");
  });

  it("has default editable notification templates and KB articles seeded via migration 0014", async () => {
    const [templates, articles] = await Promise.all([
      db.select().from(saasNotificationTemplates),
      db.select().from(saasKbArticles),
    ]);
    expect(templates.length).toBeGreaterThanOrEqual(5);
    expect(templates.some((t) => t.code === "TRIAL_ENDING")).toBe(true);
    expect(articles.length).toBeGreaterThanOrEqual(3);
  });
});
