"use client";

import { useState } from "react";
import { useClientPage } from "./useClientPage";

type ClientOption = { id: string; fullName: string; phone: string };

export function ClientSearchSelect({ id, value, onChange, placeholder, required = false }: {
  id: string; value: string; onChange: (id: string) => void; placeholder: string; required?: boolean;
}) {
  const page = useClientPage<ClientOption>("selector");
  const [selected, setSelected] = useState<ClientOption | undefined>();
  const options = selected?.id === value && !page.clients.some(c => c.id === value)
    ? [selected, ...page.clients] : page.clients;
  return <div className="space-y-2">
    <input aria-label="Buscar cliente por nombre, teléfono o correo" value={page.query} maxLength={180}
      onChange={e => page.search(e.target.value)} placeholder="Buscar cliente..."
      className="input-dark w-full rounded-md px-3 py-2 text-sm" />
    <select id={id} required={required} value={value}
      onChange={e => { setSelected(options.find(c => c.id === e.target.value)); onChange(e.target.value); }}
      className="input-dark w-full rounded-md px-3 py-2 text-sm">
      <option value="">{placeholder}</option>
      {options.map(c => <option key={c.id} value={c.id}>{c.fullName} · {c.phone}</option>)}
    </select>
    <div className="flex flex-wrap items-center gap-2 text-xs text-[#a19d94]">
      {page.loading ? <span role="status">Buscando clientes…</span> : page.error
        ? <button type="button" onClick={page.refresh}>Error al consultar. Reintentar.</button>
        : <>
          <span>{page.clients.length ? `Página ${page.page}` : "Sin resultados"}</span>
          <button type="button" disabled={page.page === 1} onClick={page.previous} className="btn-ghost px-2 py-1 disabled:opacity-40">Anterior</button>
          <button type="button" disabled={!page.hasNext} onClick={page.next} className="btn-ghost px-2 py-1 disabled:opacity-40">Siguiente</button>
        </>}
    </div>
  </div>;
}
