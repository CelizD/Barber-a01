export const SAT_REGIMENES = [
  { code: "626", label: "626 — Régimen Simplificado de Confianza (RESICO)" },
  { code: "612", label: "612 — Personas Físicas con Actividades Empresariales" },
  { code: "601", label: "601 — General de Ley Personas Morales" },
  { code: "621", label: "621 — Incorporación Fiscal" },
  { code: "616", label: "616 — Sin obligaciones fiscales" },
  { code: "605", label: "605 — Sueldos y Salarios" },
] as const;

export const SAT_USOS_CFDI = [
  { code: "S01", label: "S01 — Sin efectos fiscales" },
  { code: "G03", label: "G03 — Gastos en general" },
  { code: "P01", label: "P01 — Por definir" },
  { code: "D10", label: "D10 — Pagos por servicios educativos" },
] as const;
