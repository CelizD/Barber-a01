import { currentDocuments } from "@/modules/legal/service";
import { catalogEntitlements } from "@/modules/billing/commercial-catalog";
import Link from "next/link";
import { BrandMark } from "@/components/brand/BarbertheusBrand";
import { getPublicCatalog } from "@/modules/billing/public-catalog";
import { SaasSignupClient } from "@/components/onboarding/SaasSignupClient";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Contrata tu barbería — BARBERTHEUS",
  description: "Consulta los planes disponibles y contrata BARBERTHEUS.",
};

export default async function RegistroPage(props: {
  searchParams: Promise<{ voucher?: string; plan?: string; ref?: string }>;
}) {
  const search = await props.searchParams;
  const [catalog, legal] = await Promise.all([getPublicCatalog(),currentDocuments()]);

  return (
    <div className="min-h-screen flex flex-col bg-black text-[#f5f5f7]">
      <header className="apple-nav sticky top-0 z-30">
        <div className="max-w-5xl mx-auto px-5 sm:px-6 h-14 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5">
            <BrandMark />
            <span className="text-[15px] font-semibold tracking-[-0.02em]">BARBERTHEUS</span>
          </Link>
          <Link href="/login" className="btn-ghost px-4 py-1.5 rounded-full text-xs">
            Ya tengo cuenta
          </Link>
        </div>
      </header>

      <main className="max-w-5xl mx-auto w-full px-5 sm:px-6 py-12 sm:py-16 flex-1">
        {!catalog.available ? (
          <div role="status" className="surface-card rounded-xl p-6">
            <h1 className="text-2xl font-semibold">Contratación temporalmente no disponible.</h1>
            <p className="mt-3 text-sm text-[#86868b]">
              No podemos confirmar los planes en este momento. No se realizará ningún cobro. Intenta
              nuevamente más tarde.
            </p>
            <Link href="/" className="mt-5 inline-flex btn-ghost rounded-full px-4 py-2">
              Volver al inicio
            </Link>
          </div>
        ) : (
          <>
            <div className="pb-10 border-b border-white/[0.1]">
              <p className="text-xs font-medium uppercase tracking-[0.2em] text-[#d4b06a]">
                {catalog.trialDays} días gratis · Sin permanencia
              </p>
              <h1 className="text-3xl sm:text-5xl font-semibold tracking-[-0.035em] mt-2.5">
                Activa tu barbería en minutos.
              </h1>
              <p className="text-sm sm:text-base text-[#86868b] mt-2.5 max-w-2xl">
                Empieza con {catalog.trialDays} días de prueba gratis. Elige pago mensual, 6 meses
                (con 1 mes a mitad de precio) o anual (2 meses gratis).
              </p>
            </div>

            <SaasSignupClient
              plans={catalog.plans.map((p) => ({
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
              legal={{terms:legal.terms ? {id:legal.terms.id,title:legal.terms.title,version:legal.terms.version}:null,privacy:legal.privacy ? {id:legal.privacy.id,title:legal.privacy.title,version:legal.privacy.version}:null}}
              trialDays={catalog.trialDays}
              locale={catalog.locale}
              initialVoucher={search.voucher ?? ""}
              initialPlan={search.plan ?? "pro"}
              initialReferralCode={search.ref ?? ""}
            />
          </>
        )}
      </main>
    </div>
  );
}
