export const commercialFeatures = {
  memberships: "Crear membresías Club VIP",
  giftcards: "Emitir tarjetas de regalo y paquetes",
  business_reports: "Reportes avanzados del negocio",
  advanced_promotions: "Promociones de horarios y descuentos",
  loyalty_campaigns: "Campañas de fidelización",
  loyalty_analytics: "Analítica avanzada de fidelización",
  loyalty_wallet: "Fidelización y tarjetas Wallet",
} as const;
export type CommercialFeature = keyof typeof commercialFeatures;
export type CommercialEntitlements = Record<CommercialFeature, boolean>;
export const commercialFeatureKeys = Object.keys(commercialFeatures) as CommercialFeature[];
export const coreCommercialFeatures = [
  "Reservas online 24/7 y agenda", "CRM, servicios y equipo", "Caja POS e inventario",
  "Catálogo de productos y compra en reservas", "Fila walk-in y lista de espera",
  "Registro de actividad y permisos personalizables", "Portafolio de fotos",
  "Comisiones, tickets y recibos",
];
export function catalogEntitlements(plan: { maxReceptionists: number | null; featureFlagsJson: Record<string, boolean> }): CommercialEntitlements {
  return Object.fromEntries(commercialFeatureKeys.map(key => [key,
    plan.featureFlagsJson[key] === true || (plan.featureFlagsJson[key] === undefined && plan.maxReceptionists === null),
  ])) as CommercialEntitlements;
}
export const GB_BYTES = 1_000_000_000;
export function photoUsageLabel(bytes: number): string {
  return bytes >= GB_BYTES ? (bytes / GB_BYTES).toFixed(2) + " GB" : (bytes / 1_000_000).toFixed(2) + " MB";
}
