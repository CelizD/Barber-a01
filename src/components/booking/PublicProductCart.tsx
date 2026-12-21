"use client";

import { useRef, useState } from "react";
import { formatCurrency } from "@/lib/format";

type Product = { id: string; name: string; category: string; priceCents: number };
type Quote = { currency: string; totalCents: number; items: {
  productId: string; name: string; quantity: number; unitPriceCents: number; lineTotalCents: number;
}[] };

type Order = NonNullable<Awaited<ReturnType<typeof import("@/modules/booking/product-checkout").getBookingProductOrder>>>;
const statusLabel: Record<string, string> = {
  NONE: "Productos reservados", READY: "Compra preparada", CREATING: "Preparando enlace",
  LINKED: "Pago pendiente", REVIEW: "En revisión por la barbería", PAID: "Pago confirmado",
  CANCELLED: "Compra cancelada", REFUNDED: "Compra reembolsada", RELEASED: "Reserva vencida",
};

export function PublicProductCart({ slug, currency, locale, products, bookingToken, checkoutEnabled, initialOrder }: {
  slug: string; currency: string; locale: string; products: Product[];
  bookingToken?: string; checkoutEnabled?: boolean; initialOrder?: Order | null;
}) {
  const [order, setOrder] = useState(initialOrder ?? null);
  const requestId = useRef<string | null>(null);
  const endpoint = bookingToken ? `/api/public/${encodeURIComponent(slug)}/bookings/${encodeURIComponent(bookingToken)}/products` : null;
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
    requestId.current = null;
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

  async function refreshOrder() {
    if (!endpoint) return;
    setBusy(true);
    try {
      const res = await fetch(endpoint, { cache: "no-store" });
      if (!res.ok) throw new Error();
      setOrder((await res.json()).order);
      setError("");
    } catch { setError("No fue posible consultar el pedido."); }
    finally { setBusy(false); }
  }

  async function purchase(resume = false) {
    if (!endpoint || !checkoutEnabled || busy || (!resume && !quote)) return;
    const source = resume ? order : quote;
    if (!source) return;
    requestId.current ??= crypto.randomUUID();
    setBusy(true);
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: resume && order ? order.requestId : requestId.current,
          currency: source.currency, expectedTotalCents: source.totalCents,
          items: source.items.map(item => ({ productId: item.productId, quantity: item.quantity })),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "No se pudo iniciar el pago.");
      setOrder(data.order);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Consulta el estado del pedido antes de volver a intentar.");
      try {
        const res = await fetch(endpoint, { cache: "no-store" });
        if (res.ok) setOrder((await res.json()).order);
      } catch { /* Keep original request ID for a safe retry. */ }
    } finally { setBusy(false); }
  }

  const active = order && !["CANCELLED", "RELEASED"].includes(order.status);
  if (active) return (
    <section className="mt-8 surface-card rounded-xl p-4" aria-label="Pedido de productos">
      <h2 className="text-xl font-semibold">Tu pedido de productos</h2>
      <p role="status" className="mt-2 text-[#d4b06a]">{(statusLabel[order.status] ?? "Pendiente") + (order.fulfilled ? " · Entregado" : "")}</p>
      <ul className="mt-3 text-sm">{order.items.map(item => <li key={item.productId}>{item.quantity} × {item.name}: {money(item.quantity * item.unitPriceCents, order.currency)}</li>)}</ul>
      <p className="mt-3 font-semibold">Total: {money(order.totalCents, order.currency)}</p>
      <p className="mt-2 text-sm text-[#a19d94]">Este pedido es independiente del servicio. Cancelar o reprogramar la cita no cancela la compra; contacta a la barbería para cambios o reembolsos.</p>
      <div className="mt-4 flex flex-wrap gap-3">
        {order.checkoutUrl && <a className="btn-gold rounded-lg px-4 py-2" href={order.checkoutUrl} target="_blank" rel="noreferrer noopener" referrerPolicy="no-referrer">Abrir pago y volver aquí</a>}
        {checkoutEnabled && ["NONE", "READY"].includes(order.status) && <button className="btn-gold rounded-lg px-4 py-2" type="button" disabled={busy} onClick={() => purchase(true)}>Continuar compra</button>}
        <button className="btn-ghost rounded-lg px-4 py-2" type="button" disabled={busy} onClick={refreshOrder}>Actualizar estado</button>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
    </section>
  );
  if (!products.length) return null;

  return (
    <section className="mt-12 border-t border-white/[0.08] pt-8" aria-labelledby="public-products">
      <h2 id="public-products" className="text-2xl font-semibold text-[#f5f5f7]">Productos de la barbería</h2>
      <p className="mt-2 text-sm text-[#a19d94]">{checkoutEnabled ? "Selecciona productos para recoger en la barbería. El pago es independiente del servicio reservado." : "Selecciona y cotiza los productos disponibles. La selección no reserva existencias ni se cobra con tu cita."}</p>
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
              {checkoutEnabled && endpoint && <button type="button" className="btn-gold mt-3 rounded-lg px-4 py-2" disabled={busy} onClick={() => purchase()}>Reservar y pagar productos</button>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
