import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { globalSettings, saasPlans } from "@/db/schema";
import { DEFAULT_TRIAL_DAYS } from "./pricing";

export type PublicCatalog =
  | { available: true; plans: (typeof saasPlans.$inferSelect)[]; trialDays: number; locale: string }
  | { available: false; plans: []; trialDays: null; locale: null };

/** A public outage must not invent a price or permit unverified signup. */
export async function getPublicCatalog(): Promise<PublicCatalog> {
  try {
    const [plans, [settings]] = await Promise.all([
      db
        .select()
        .from(saasPlans)
        .where(eq(saasPlans.signupAvailable, true))
        .orderBy(asc(saasPlans.priceCents)),
      db.select().from(globalSettings).where(eq(globalSettings.id, "default")).limit(1),
    ]);
    if (plans.length) {
      return {
        available: true,
        plans,
        trialDays: settings?.defaultTrialDays ?? DEFAULT_TRIAL_DAYS,
        locale: settings?.defaultLocale ?? "es-MX",
      };
    }
  } catch {
    // Do not expose connection strings, SQL details or prices to visitors.
    console.error("[public-catalog] Database catalog unavailable");
  }
  return { available: false, plans: [], trialDays: null, locale: null };
}
