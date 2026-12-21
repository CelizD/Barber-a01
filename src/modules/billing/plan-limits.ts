const messages: Record<string,string> = {
  PLAN_SUBSCRIPTION_INACTIVE: "Tu suscripción no está vigente. Regularízala para agregar recursos o fotos.",
  PLAN_LIMIT_PHOTOS: "Alcanzaste el límite de almacenamiento de fotos de tu plan. Elimina fotos o cambia de plan.",
  PLAN_LIMIT_BARBERS: "Alcanzaste el límite de barberos activos de tu plan. Desactiva uno o cambia de plan.",
  PLAN_LIMIT_BRANCHES: "Alcanzaste el límite de sucursales activas de tu plan.",
  PLAN_LIMIT_RECEPTIONISTS: "Alcanzaste el límite de cuentas activas de recepción de tu plan.",
};

export function commercialLimitMessage(error: unknown): string | null {
  let current = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const cause = current as { code?: string; message?: string; cause?: unknown };
    if (cause.code === "P0001" && cause.message && Object.hasOwn(messages, cause.message)) return messages[cause.message];
    current = cause.cause;
  }
  return null;
}
