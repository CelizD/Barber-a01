"use client";

import { useState } from "react";
import { Building2, MapPin, Phone, Plus } from "lucide-react";

interface BranchRow {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  isPrimary: boolean;
  isActive: boolean;
}

interface Props {
  initialBranches: BranchRow[];
  maxBranches: number;
  planName: string;
}

export function BranchesPanel({ initialBranches, maxBranches, planName }: Props) {
  const [branches, setBranches] = useState(initialBranches);
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleCreateBranch(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setError(null);
    const res = await fetch("/api/branches", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, address, phone }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? "No se pudo crear la sucursal");
      return;
    }
    setBranches((prev) => [...prev, data.branch]);
    setName("");
    setAddress("");
    setPhone("");
    setFeedback(`Sucursal "${data.branch.name}" creada.`);
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <section className="lg:col-span-7 surface-card rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-serif text-2xl font-semibold flex items-center gap-2">
              <Building2 className="h-5 w-5 text-[#c9a45c]" />
              Sucursales Activas
            </h2>
            <p className="text-xs text-[#a19d94]">
              Plan {planName}: {branches.filter((b) => b.isActive).length} de {maxBranches}{" "}
              sucursales utilizadas.
            </p>
          </div>
        </div>

        <div className="space-y-3">
          {branches.map((b) => (
            <div
              key={b.id}
              className="rounded-lg border border-white/[0.08] bg-[#0d0d11] p-4 flex items-start justify-between gap-3"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-medium text-[#f4f1ea]">{b.name}</span>
                  {b.isPrimary && (
                    <span className="text-[10px] px-2 py-0.5 rounded bg-[#c9a45c]/15 text-[#dfbe7a] border border-[#c9a45c]/30">
                      Principal
                    </span>
                  )}
                </div>
                {b.address && (
                  <p className="text-xs text-[#a19d94] mt-1 flex items-center gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-[#c9a45c]" />
                    {b.address}
                  </p>
                )}
                {b.phone && (
                  <p className="text-xs text-[#a19d94] mt-0.5 flex items-center gap-1.5">
                    <Phone className="h-3.5 w-3.5 text-[#c9a45c]" />
                    {b.phone}
                  </p>
                )}
              </div>
              <span className="text-xs px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">
                {b.isActive ? "Activa" : "Inactiva"}
              </span>
            </div>
          ))}
        </div>
      </section>

      <form onSubmit={handleCreateBranch} className="lg:col-span-5 surface-card rounded-xl p-6 space-y-3.5 h-fit">
        <h3 className="font-serif text-xl font-semibold flex items-center gap-2">
          <Plus className="h-4 w-4 text-[#c9a45c]" />
          Nueva sucursal
        </h3>
        {feedback && (
          <div className="rounded-md bg-emerald-500/10 border border-emerald-500/30 px-3 py-2 text-xs text-emerald-300">
            {feedback}
          </div>
        )}
        {error && (
          <div className="rounded-md bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-xs text-amber-200">
            {error}
          </div>
        )}
        <input
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Nombre (ej. Sucursal Condesa)"
          className="input-dark w-full rounded-md px-3 py-2 text-sm"
        />
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="Dirección"
          className="input-dark w-full rounded-md px-3 py-2 text-sm"
        />
        <input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="Teléfono"
          className="input-dark w-full rounded-md px-3 py-2 text-sm"
        />
        <button type="submit" className="btn-gold w-full py-2.5 rounded-md text-sm">
          Agregar sucursal
        </button>
      </form>
    </div>
  );
}
