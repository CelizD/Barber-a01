"use client";

import { useState } from "react";
import { Download, FileSpreadsheet, Printer } from "lucide-react";

const DATASETS = [
  { id: "invoices", label: "Ingresos y Facturas SaaS" },
  { id: "subscriptions", label: "Suscripciones y Ciclos" },
  { id: "tenants", label: "Barberías Registradas" },
  { id: "vouchers", label: "Vouchers y Tarjetas de Regalo" },
  { id: "tickets", label: "Tickets de Soporte" },
  { id: "affiliates", label: "Afiliados y Comisiones" },
  { id: "audit", label: "Auditoría de Seguridad" },
] as const;

export function StaffReportsPanel() {
  const [preview, setPreview] = useState<{
    title: string;
    generatedAt: string;
    headers: string[];
    rows: unknown[][];
  } | null>(null);
  const [loading, setLoading] = useState(false);

  async function handlePreview(dataset: string) {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/reports/export?dataset=${dataset}&format=json`);
      if (res.ok) {
        setPreview(await res.json());
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-8">
      <div className="pb-4 border-b border-white/[0.1]">
        <h2 className="text-xl font-semibold tracking-[-0.025em] flex items-center gap-2">
          <FileSpreadsheet className="h-5 w-5 text-[#d4b06a]" />
          Centro de Reportes y Exportaciones (CSV / Excel / PDF)
        </h2>
        <p className="text-xs text-[#86868b] mt-1">
          Descarga reportes reales en CSV compatible con Excel (UTF-8) o genera vista imprimible en
          PDF al instante.
        </p>
      </div>

      <div className="border-y border-white/[0.1] divide-y divide-white/[0.08]">
        {DATASETS.map((ds) => (
          <div
            key={ds.id}
            className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
          >
            <span className="font-medium text-[#f5f5f7]">{ds.label}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={loading}
                onClick={() => handlePreview(ds.id)}
                className="btn-ghost px-3.5 py-1.5 rounded-full text-xs"
              >
                Vista previa / PDF
              </button>
              <a
                href={`/api/admin/reports/export?dataset=${ds.id}&format=csv`}
                className="btn-apple-white px-3.5 py-1.5 rounded-full text-xs inline-flex items-center gap-1.5"
              >
                <Download className="h-3.5 w-3.5" />
                CSV / Excel
              </a>
            </div>
          </div>
        ))}
      </div>

      {preview && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-base font-semibold">{preview.title}</h3>
              <p className="text-[11px] text-[#86868b]">
                Generado: {new Date(preview.generatedAt).toLocaleString("es-MX")} ·{" "}
                {preview.rows.length} registros
              </p>
            </div>
            <button
              type="button"
              onClick={() => window.print()}
              className="btn-gold px-4 py-1.5 rounded-full text-xs flex items-center gap-1.5"
            >
              <Printer className="h-3.5 w-3.5" />
              Imprimir / Guardar PDF
            </button>
          </div>

          <div className="overflow-x-auto border-y border-white/[0.1]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/[0.1] text-[#86868b]">
                <tr>
                  {preview.headers.map((h) => (
                    <th key={h} className="py-2.5 pr-4 font-medium whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {preview.rows.slice(0, 50).map((row, rIdx) => (
                  <tr key={rIdx}>
                    {row.map((cell, cIdx) => (
                      <td key={cIdx} className="py-2.5 pr-4 whitespace-nowrap text-[#f5f5f7]/90">
                        {String(cell ?? "")}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
