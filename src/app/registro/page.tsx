import { catalogEntitlements } from "@/modules/billing/commercial-catalog";
import Link from "next/link";
import { BrandMark } from "@/components/brand/BarbertheusBrand";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { globalSettings, saasPlans } from "@/db/schema";
import { DEFAULT_TRIAL_DAYS } from "@/modules/billing/pricing";
import { SaasSignupClient } from "@/components/onboarding/SaasSignupClient";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Empieza 7 días gratis — Vorantheus Barber SaaS",
  description:
    "Crea tu barbería en Vorantheus con 7 días de prueba gratis. Elige plan mensual, semestral (1 mes a mitad de precio) o anual (2 meses gratis).",
};

export default async function RegistroPage(props: {
  searchParams: Promise<{ voucher?: string; plan?: string; ref?: string }>;
}) {
  const search = await props.searchParams;
  const [plans, [settings]] = await Promise.all([
    db.select().from(saasPlans).where(eq(saasPlans.signupAvailable, true)).orderBy(asc(saasPlans.priceCents)),
    db.select().from(globalSettings).where(eq(globalSettings.id, "default")).limit(1),
  ]);

  return (
    <div className="min-h-screen flex flex-col bg-black text-[#f5f5f7]">
      <header className="apple-nav sticky top-0 z-30">
        <div className="max-w-5xl mx-auto px-5 sm:px-6 h-14 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5">
            <BrandMark />
            <span className="text-[15px] font-semibold tracking-[-0.02em]">
              BARBERTHEUS
            </span>
          </Link>
          <Link href="/login" className="btn-ghost px-4 py-1.5 rounded-full text-xs">
            Ya tengo cuenta
          </Link>
        </div>
      </header>

      <main className="max-w-5xl mx-auto w-full px-5 sm:px-6 py-12 sm:py-16 flex-1">
        <div className="pb-10 border-b border-white/[0.1]">
          <p className="text-xs font-medium uppercase tracking-[0.2em] text-[#d4b06a]">
            {settings?.defaultTrialDays ?? DEFAULT_TRIAL_DAYS} días gratis · Sin permanencia
          </p>
          <h1 className="text-3xl sm:text-5xl font-semibold tracking-[-0.035em] mt-2.5">
            Activa tu barbería en minutos.
          </h1>
          <p className="text-sm sm:text-base text-[#86868b] mt-2.5 max-w-2xl">
            Empieza con {settings?.defaultTrialDays ?? DEFAULT_TRIAL_DAYS} días de prueba gratis.
            Elige pago mensual, 6 meses (con 1 mes a mitad de precio) o anual (2 meses gratis).
          </p>
        </div>

        <SaasSignupClient
          plans={plans.map((p) => ({
            code: p.code,
            name: p.name,
            priceCents: p.priceCents,
            currency: p.currency,
            maxBarbers: p.maxBarbers,
            maxBranches: p.maxBranches,
            maxReceptionists: p.maxReceptionists,
            photoStorageGb: p.photoStorageGb,
            entitlements: catalogEntitlements(p),
          }))}
          trialDays={settings?.defaultTrialDays ?? DEFAULT_TRIAL_DAYS}
          locale={settings?.defaultLocale ?? "es-MX"}
          initialVoucher={search.voucher ?? ""}
          initialPlan={search.plan ?? "pro"}
          initialReferralCode={search.ref ?? ""}
        />
      </main>
    </div>
  );
}
