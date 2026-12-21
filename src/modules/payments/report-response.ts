import { NextResponse } from "next/server";
import { financialReport, reportQuerySchema } from "./reporting";
import { PaymentReconciliationError } from "@/lib/integrations/payment-errors";
export const reportJson = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
export async function respondFinancialReport(request: Request, tenantId: string) {
  const params = new URL(request.url).searchParams;
  for (const key of ["from", "to", "account", "format"])
    if (params.getAll(key).length > 1) return reportJson({ error: "Parámetros duplicados" }, 400);
  const parsed = reportQuerySchema.safeParse({
    from: params.get("from"),
    to: params.get("to"),
    account: params.get("account") ?? undefined,
    format: params.get("format") ?? undefined,
  });
  if (!parsed.success)
    return reportJson({ error: "Selecciona fechas válidas (1–90 días) y cuenta válida" }, 400);
  try {
    const data = await financialReport(tenantId, parsed.data);
    if ("csv" in data && typeof data.csv === "string")
      return new Response(data.csv, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition":
            'attachment; filename="barbertheus-' +
            parsed.data.format.replace("_csv", "") +
            "-" +
            parsed.data.from +
            "-" +
            parsed.data.to +
            '.csv"',
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    return reportJson(data);
  } catch (e) {
    return e instanceof PaymentReconciliationError
      ? reportJson({ error: e.message }, e.status)
      : reportJson({ error: "No se pudo consultar el reporte" }, 503);
  }
}
