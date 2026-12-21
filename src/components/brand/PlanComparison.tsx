import { Check, Lock } from "lucide-react";
import { commercialFeatures, commercialFeatureKeys, coreCommercialFeatures, type CommercialEntitlements } from "@/modules/billing/commercial-catalog";

export function PlanFeatureList({ entitlements }: { entitlements: CommercialEntitlements }) {
  return <ul className="space-y-2 text-sm">
    {coreCommercialFeatures.map(label => <li key={label} className="flex gap-2 items-start text-[#d9d5cd]"><Check aria-hidden className="h-4 w-4 shrink-0 text-[#d4b06a]" />{label}</li>)}
    {commercialFeatureKeys.map(key => <li key={key} className={"flex gap-2 items-start " + (entitlements[key] ? "text-[#d9d5cd]" : "text-[#86868b]")}>
      {entitlements[key] ? <Check aria-hidden className="h-4 w-4 shrink-0 text-[#d4b06a]" /> : <Lock aria-hidden className="h-4 w-4 shrink-0" />}
      <span>{commercialFeatures[key]}{!entitlements[key] && <span className="block text-[11px]">No incluido</span>}</span>
    </li>)}
  </ul>;
}
