"use client";

import { useId, useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { filterNavigation } from "@/lib/dashboard-navigation";
import type { RegisteredMobileNav } from "./DashboardShell";

export function DashboardNavigation({ nav, mobile = false, onNavigate }: {
  nav: RegisteredMobileNav;
  mobile?: boolean;
  onNavigate: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const searchId = useId();
  const groups = useMemo(() => filterNavigation(nav.groups, query), [nav.groups, query]);
  return (
    <nav aria-label="Módulos del panel" className="flex min-h-0 flex-1 flex-col">
      <div className="px-3 pb-3 pt-4">
        <label htmlFor={searchId} className="sr-only">Buscar módulos</label>
        <div className="relative">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#a5a5af]" />
          <input id={searchId} type="search" value={query} onChange={event => setQuery(event.target.value)}
            placeholder="Buscar módulos" autoComplete="off"
            className={`input-dark w-full rounded-lg py-2.5 pl-9 pr-12 ${mobile ? "text-base" : "text-sm"}`} />
          {query && <button type="button" aria-label="Limpiar búsqueda" onClick={() => setQuery("")}
            className={`absolute right-1 top-1/2 grid ${mobile ? "size-10" : "size-8"} -translate-y-1/2 place-items-center rounded-md text-[#b6b6bf] hover:bg-white/10`}>
            <X aria-hidden="true" className="size-4" />
          </button>}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4">
        {groups.length === 0 && <p role="status" className="px-2 py-4 text-sm text-[#b6b6bf]">{query ? "No encontramos módulos." : "No tienes módulos habilitados."}</p>}
        {groups.map(group => (
          <section key={group.title} className="mb-4 last:mb-0">
            <h2 className="px-3 pb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#a5a5af]">{group.title}</h2>
            <ul className="space-y-1">
              {group.items.map(item => {
                const active = nav.activeId === item.id;
                return <li key={item.id}>
                  <button type="button" aria-current={active ? "page" : undefined}
                    onClick={() => { setQuery(""); onNavigate(item.id); }}
                    className={`dashboard-nav-item flex w-full items-center gap-3 rounded-lg border border-transparent px-3 text-left text-[13px] font-medium ${mobile ? "min-h-12 py-3" : "min-h-10 py-2"} ${active ? "dashboard-nav-active" : "text-[#b9b9c2] hover:bg-white/[0.05] hover:text-white"}`}>
                    <span aria-hidden="true" className={active ? "shrink-0 text-[#e9c782]" : "shrink-0 text-[#a5a5af]"}>{item.icon}</span>
                    <span className="min-w-0 flex-1 break-words">{item.label}</span>
                    {active && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-[#e9c782]" />}
                  </button>
                </li>;
              })}
            </ul>
          </section>
        ))}
      </div>
    </nav>
  );
}
