"use client";

import { useState } from "react";
import { AlertTriangle, Package, Plus } from "lucide-react";
import { formatCurrency } from "@/lib/format";
import type { ProductWithAlert } from "@/modules/inventory/service";

interface Props {
  currency: string;
  locale: string;
  initialProducts: ProductWithAlert[];
  onInventoryUpdated: (products: ProductWithAlert[]) => void;
}

export function InventoryPanel({ currency, locale, initialProducts, onInventoryUpdated }: Props) {
  const [products, setProducts] = useState(initialProducts);
  const [name, setName] = useState("");
  const [sku, setSku] = useState("");
  const [category, setCategory] = useState("Grooming");
  const [price, setPrice] = useState("350");
  const [stock, setStock] = useState("10");
  const [threshold, setThreshold] = useState("5");
  const [feedback, setFeedback] = useState<string | null>(null);

  const lowStockProducts = products.filter((p) => p.isLowStock);

  async function refresh() {
    const res = await fetch("/api/inventory");
    if (res.ok) {
      const data = await res.json();
      setProducts(data.products ?? []);
      onInventoryUpdated(data.products ?? []);
    }
  }

  async function handleCreateProduct(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch("/api/inventory", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sku: sku || undefined,
        name,
        category,
        priceCents: Math.round(Number(price || 0) * 100),
        stockQuantity: Number(stock || 0),
        lowStockThreshold: Number(threshold || 5),
      }),
    });
    if (res.ok) {
      setName("");
      setSku("");
      setFeedback("Producto agregado al inventario.");
      await refresh();
    }
  }

  async function handleStockDelta(id: string, quantityDelta: number) {
    const res = await fetch(`/api/inventory/${id}/stock`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        quantityDelta,
        type: quantityDelta > 0 ? "RESTOCK" : "ADJUSTMENT",
        reason: quantityDelta > 0 ? "Reabastecimiento rápido" : "Ajuste de merma/consumo",
      }),
    });
    if (res.ok) {
      await refresh();
    }
  }

  return (
    <div className="space-y-6">
      {lowStockProducts.length > 0 && (
        <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-4 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-200">
            <p className="font-semibold text-sm text-amber-300">
              Alerta de stock bajo ({lowStockProducts.length} productos)
            </p>
            <p className="mt-1">
              {lowStockProducts.map((p) => `${p.name} (${p.stockQuantity} uds)`).join(" · ")}
            </p>
          </div>
        </div>
      )}

      {feedback && (
        <div className="rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2 text-xs text-[#dfbe7a]">
          {feedback}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-8 surface-card rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-white/[0.08] flex items-center gap-2">
            <Package className="h-5 w-5 text-[#c9a45c]" />
            <h2 className="font-serif text-xl font-semibold">Productos y Stock</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-[#a19d94] border-b border-white/[0.08]">
                <tr>
                  <th className="py-3 px-4">Producto</th>
                  <th className="py-3 px-4">Precio</th>
                  <th className="py-3 px-4">Stock</th>
                  <th className="py-3 px-4">Estado</th>
                  <th className="py-3 px-4">Ajuste rápido</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {products.map((p) => (
                  <tr key={p.id}>
                    <td className="py-3 px-4">
                      <div className="font-medium text-[#f4f1ea]">{p.name}</div>
                      <div className="text-xs text-[#a19d94]">
                        {p.category} {p.sku ? `· ${p.sku}` : ""}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-[#c9a45c] font-medium">
                      {formatCurrency(p.priceCents, currency, locale)}
                    </td>
                    <td className="py-3 px-4 font-semibold">
                      {p.stockQuantity}{" "}
                      <span className="text-xs font-normal text-[#a19d94]">
                        (mín. {p.lowStockThreshold})
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      {p.isLowStock ? (
                        <span className="text-[11px] px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                          Stock bajo
                        </span>
                      ) : (
                        <span className="text-[11px] px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">
                          Óptimo
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleStockDelta(p.id, 5)}
                          className="btn-ghost px-2.5 py-1 rounded text-xs"
                        >
                          +5
                        </button>
                        <button
                          type="button"
                          disabled={p.stockQuantity <= 0}
                          onClick={() => handleStockDelta(p.id, -1)}
                          className="btn-ghost px-2.5 py-1 rounded text-xs"
                        >
                          -1
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <form onSubmit={handleCreateProduct} className="lg:col-span-4 surface-card rounded-xl p-6 space-y-3.5 h-fit">
          <h3 className="font-serif text-xl font-semibold flex items-center gap-2">
            <Plus className="h-4 w-4 text-[#c9a45c]" />
            Nuevo producto
          </h3>
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Nombre (ej. Cera Mate 100g)"
            className="input-dark w-full rounded-md px-3 py-2 text-sm"
          />
          <div className="grid grid-cols-2 gap-2.5">
            <input
              value={sku}
              onChange={(e) => setSku(e.target.value)}
              placeholder="SKU (opcional)"
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            />
            <input
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="Categoría"
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            />
          </div>
          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="block text-[11px] text-[#a19d94] mb-1">Precio ({currency})</label>
              <input
                type="number"
                min={0}
                required
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                className="input-dark w-full rounded-md px-2.5 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#a19d94] mb-1">Stock</label>
              <input
                type="number"
                min={0}
                required
                value={stock}
                onChange={(e) => setStock(e.target.value)}
                className="input-dark w-full rounded-md px-2.5 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#a19d94] mb-1">Mínimo</label>
              <input
                type="number"
                min={0}
                required
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                className="input-dark w-full rounded-md px-2.5 py-2 text-sm"
              />
            </div>
          </div>
          <button type="submit" className="btn-gold w-full py-2.5 rounded-md text-sm">
            Guardar producto
          </button>
        </form>
      </div>
    </div>
  );
}
