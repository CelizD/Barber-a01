"use client";

import { useState } from "react";
import { formatCurrency } from "@/lib/format";

type Product = { id: string; name: string; category: string; priceCents: number };
type Quote = { currency: string; totalCents: number; items: {
  productId: string; name: string; quantity: number; unitPriceCents: number; lineTotalCents: number;
}[] };

export function PublicProductCart({ slug, currency, locale, products }: {
  slug: string; currency: string; locale: string; products: Product[];
}) {
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = products.filter(p => (quantities[p.id] ?? 0) > 0);
  const total = selected.reduce((sum, p) => sum + p.priceCents * quantities[p.id], 0);
  const money = (cents: number, code = currency) => formatCurrency(cents, code, locale);

  function change(id: string, delta: number) {
    setQuantities(prev => {
      const value = Math.max(0, Math.min(20, (prev[id] ?? 0) + delta));
      if (value > 0 && !prev[id] && Object.values(prev).filter(n => n > 0).length >= 20) return prev;
      return { ...prev, [id]: value };
    });
    setQuote(null);
    setError("");
  }

  async function verify() {
    if (busy || !selected.length) return;
    setBusy(true);
    setQuote(null);
    setError("");
    try {
      const res = await fetch(`/api/public/${encodeURIComponent(slug)}/products/quote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: selected.map(p => ({ productId: p.id, quantity: quantities[p.id] })) }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "No fue posible validar los productos.");
        return;
      }
      setQuote(data);
    } catch {
      setError("No fue posible consultar la disponibilidad. Intenta nuevamente.");
    } finally {
      setBusy(false);
    }
  }

  if (!products.length) return null;

  return (
    <section className="mt-12 border-t border-white/[0.08] pt-8" aria-labelledby="public-products">
      <h2 id="public-products" className="text-2xl font-semibold text-[#f5f5f7]">Productos de la barbería</h2>
      <p className="mt-2 text-sm text-[#a19d94]">Selecciona y cotiza los productos disponibles. Por ahora, la compra se realiza en la barbería; la selección no reserva existencias ni se cobra con tu cita.</p>
      <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {products.map(product => {
          const quantity = quantities[product.id] ?? 0;
          return (
            <article key={product.id} className="surface-card rounded-xl p-4">
              <p className="text-xs text-[#a19d94]">{product.category}</p>
              <h3 className="mt-1 font-medium text-[#f5f5f7]">{product.name}</h3>
              <p className="mt-3 font-semibold text-[#d4b06a]">{money(product.priceCents)}</p>
              <div className="mt-3 flex items-center gap-3">
                <button type="button" className="btn-ghost rounded-lg px-3 py-2" aria-label={`Quitar ${product.name}`} disabled={busy || quantity === 0} onClick={() => change(product.id, -1)}>−</button>
                <span aria-live="polite" className="min-w-6 text-center">{quantity}</span>
                <button type="button" className="btn-ghost rounded-lg px-3 py-2" aria-label={`Agregar ${product.name}`} disabled={busy || quantity === 20 || (!quantity && selected.length >= 20)} onClick={() => change(product.id, 1)}>+</button>
              </div>
            </article>
          );
        })}
      </div>
      {selected.length > 0 && (
        <div className="surface-card mt-4 rounded-xl p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="font-semibold text-[#f5f5f7]">Total estimado: {money(total)}</p>
            <button type="button" className="btn-gold rounded-lg px-4 py-2" disabled={busy} onClick={verify}>{busy ? "Verificando…" : "Validar disponibilidad y precio"}</button>
          </div>
          {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
          {quote && (
            <div role="status" className="mt-3 border-t border-white/10 pt-3 text-sm">
              {quote.items.map(item => <p key={item.productId}>{item.quantity} × {item.name}: {money(item.lineTotalCents, quote.currency)}</p>)}
              <p className="mt-2 font-semibold">Total cotizado: {money(quote.totalCents, quote.currency)}</p>
              <p className="mt-1 text-[#a19d94]">Precio y disponibilidad al momento de la consulta. No se ha creado una compra.</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
