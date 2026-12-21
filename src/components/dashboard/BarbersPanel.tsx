"use client";

import { EmployeePermissionsPicker } from "./EmployeePermissionsPicker";
import { defaultTenantPermissions } from "@/lib/security/tenant-permissions";
import { useEffect, useState } from "react";
import {
  CalendarClock,
  Camera,
  Check,
  Copy,
  Eye,
  EyeOff,
  Headset,
  KeyRound,
  Mail,
  Plus,
  RefreshCw,
  Scissors,
  Sparkles,
  UserCheck,
} from "lucide-react";

export interface BarberItem {
  id: string;
  displayName: string;
  specialty: string;
  bio?: string | null;
  avatarUrl: string | null;
  commissionRate: number;
  branchId?: string | null;
  email?: string | null;
  hasAccount?: boolean;
  isActive: boolean;
}

export interface ReceptionistItem {
  id: string;
  fullName: string;
  email: string;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

interface BranchOption {
  id: string;
  name: string;
  isPrimary: boolean;
}

interface CredentialsPackage {
  role: string;
  roleLabel: string;
  shopName: string;
  fullName: string;
  email: string;
  password: string;
  loginUrl: string;
  commissionRate?: number;
  specialty?: string;
}

interface DaySchedule {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  isWorking: boolean;
}

const DAY_NAMES = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];

function defaultWeek(): DaySchedule[] {
  return Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    startTime: "09:00",
    endTime: "20:00",
    isWorking: dayOfWeek !== 0,
  }));
}

function slugifyToken(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 24);
}

function generateQuickEmail(name: string, tenantSlug: string, prefix: string): string {
  const token = slugifyToken(name) || prefix;
  const domain = slugifyToken(tenantSlug).replace(/\./g, "-") || "barberia";
  const rand = Math.floor(10 + Math.random() * 89);
  return `${token}.${rand}@${domain}.vorantheus.app`;
}

function generateQuickPassword(): string {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghjkmnpqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$%*";
  const all = upper + lower + digits + symbols;
  const pick = (pool: string) => pool[Math.floor(Math.random() * pool.length)];
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  for (let i = 0; i < 8; i++) chars.push(pick(all));
  return chars.sort(() => Math.random() - 0.5).join("");
}

function buildCredentialsText(pkg: CredentialsPackage): string {
  const lines = [
    `Hola ${pkg.fullName},`,
    `Ya tienes acceso como ${pkg.roleLabel} en ${pkg.shopName}.`,
    "",
    `Enlace de acceso: ${pkg.loginUrl}`,
    `Correo: ${pkg.email}`,
    `Contraseña: ${pkg.password}`,
  ];
  if (pkg.role === "BARBER") {
    if (pkg.specialty) lines.push(`Especialidad: ${pkg.specialty}`);
    if (pkg.commissionRate !== undefined) lines.push(`Comisión: ${pkg.commissionRate}%`);
  } else {
    lines.push("Permisos: Agenda, Fila Walk-in, Lista de espera, Caja POS, Clientes CRM, Gift Cards, Membresías y Recibos.");
  }
  return lines.join("\n");
}

async function resizeImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const size = 200;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(new Error("Canvas no disponible"));
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      };
      img.onerror = () => reject(new Error("No se pudo leer la imagen"));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error("Error leyendo archivo"));
    reader.readAsDataURL(file);
  });
}

interface Props {
  tenantSlug?: string;
  branches?: BranchOption[];
  initialBarbers: BarberItem[];
  onBarbersChanged: (barbers: BarberItem[]) => void;
}

export function BarbersPanel({
  tenantSlug = "barberia",
  branches = [],
  initialBarbers,
  onBarbersChanged,
}: Props) {
  const [barberPermissions, setBarberPermissions] = useState(() => defaultTenantPermissions("BARBER"));
  const [linkPermissions, setLinkPermissions] = useState(() => defaultTenantPermissions("BARBER"));
  const [recPermissions, setRecPermissions] = useState(() => defaultTenantPermissions("RECEPTIONIST"));
  const [section, setSection] = useState<"barbers" | "reception">("barbers");
  const [barbers, setBarbers] = useState<BarberItem[]>(initialBarbers);
  const [receptionists, setReceptionists] = useState<ReceptionistItem[]>([]);
  const [loadingReception, setLoadingReception] = useState(true);

  // Create barber form
  const [newName, setNewName] = useState("");
  const [newSpecialty, setNewSpecialty] = useState("");
  const [newBio, setNewBio] = useState("");
  const [newCommission, setNewCommission] = useState(40);
  const [newBranchId, setNewBranchId] = useState(
    branches.find((b) => b.isPrimary)?.id ?? branches[0]?.id ?? "",
  );
  const [newBarberEmail, setNewBarberEmail] = useState("");
  const [newBarberPassword, setNewBarberPassword] = useState("");
  const [showBarberPass, setShowBarberPass] = useState(false);
  const [savingBarber, setSavingBarber] = useState(false);

  // Link account for existing barber without login
  const [linkingBarberId, setLinkingBarberId] = useState<string | null>(null);
  const [linkEmail, setLinkEmail] = useState("");
  const [linkPassword, setLinkPassword] = useState("");

  // Create receptionist form
  const [recName, setRecName] = useState("");
  const [recEmail, setRecEmail] = useState("");
  const [recPassword, setRecPassword] = useState("");
  const [showRecPass, setShowRecPass] = useState(false);
  const [savingRec, setSavingRec] = useState(false);

  // Schedule editor
  const [scheduleBarberId, setScheduleBarberId] = useState<string | null>(null);
  const [days, setDays] = useState<DaySchedule[]>(defaultWeek());
  const [savingSchedule, setSavingSchedule] = useState(false);

  // Feedback & copyable credentials package
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [issuedPkg, setIssuedPkg] = useState<CredentialsPackage | null>(null);
  const [copiedPkg, setCopiedPkg] = useState(false);

  useEffect(() => {
    let active = true;
    async function loadTeam() {
      try {
        const [barbersRes, recRes] = await Promise.all([
          fetch("/api/barbers"),
          fetch("/api/team/receptionists"),
        ]);
        if (active && barbersRes.ok) {
          const data = await barbersRes.json();
          if (Array.isArray(data.barbers)) {
            setBarbers(data.barbers);
            onBarbersChanged(data.barbers);
          }
        }
        if (active && recRes.ok) {
          const data = await recRes.json();
          if (Array.isArray(data.receptionists)) {
            setReceptionists(data.receptionists);
          }
        }
      } finally {
        if (active) setLoadingReception(false);
      }
    }
    void loadTeam();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function syncBarbers(next: BarberItem[]) {
    setBarbers(next);
    onBarbersChanged(next);
  }

  async function handleCopyPackage(pkg: CredentialsPackage) {
    await navigator.clipboard.writeText(buildCredentialsText(pkg));
    setCopiedPkg(true);
    setTimeout(() => setCopiedPkg(false), 2000);
  }

  async function handleCreateBarber(e: React.FormEvent) {
    e.preventDefault();
    setSavingBarber(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/barbers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName: newName,
          specialty: newSpecialty,
          bio: newBio || undefined,
          commissionRate: Number(newCommission),
          branchId: newBranchId || null,
          email: newBarberEmail.trim(),
          password: newBarberPassword.trim(),
          permissions: newBarberEmail.trim() ? barberPermissions : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error ?? "No se pudo registrar el barbero.");
        return;
      }
      syncBarbers([...barbers, data.barber]);
      setNewName("");
      setNewSpecialty("");
      setNewBio("");
      setNewBarberEmail("");
      setNewBarberPassword("");
      setBarberPermissions(defaultTenantPermissions("BARBER"));
      setFeedback(`Barbero ${data.barber.displayName} registrado con horario L–S y servicios asignados.`);
      if (data.credentialsPackage) {
        setIssuedPkg(data.credentialsPackage);
      }
    } finally {
      setSavingBarber(false);
    }
  }

  async function handleLinkExistingBarber(barberId: string) {
    setFeedback(null);
    setErrorMsg(null);
    const res = await fetch(`/api/barbers/${barberId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        accountEmail: linkEmail.trim(),
        newPassword: linkPassword.trim() || undefined,
        permissions: linkPermissions,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorMsg(data.error ?? "No se pudo crear el acceso para el barbero.");
      return;
    }
    syncBarbers(barbers.map((b) => (b.id === barberId ? data.barber : b)));
    setLinkingBarberId(null);
    setLinkEmail("");
    setLinkPassword("");
    setLinkPermissions(defaultTenantPermissions("BARBER"));
    setFeedback(`Acceso creado para ${data.barber.displayName}.`);
    if (data.credentialsPackage) setIssuedPkg(data.credentialsPackage);
  }

  async function handleResetBarberPassword(barber: BarberItem) {
    setFeedback(null);
    setErrorMsg(null);
    const res = await fetch(`/api/barbers/${barber.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resetPassword: true }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorMsg(data.error ?? "No se pudo restablecer la contraseña.");
      return;
    }
    setFeedback(`Nueva contraseña generada para ${barber.displayName}.`);
    if (data.credentialsPackage) setIssuedPkg(data.credentialsPackage);
  }

  async function handleCreateReceptionist(e: React.FormEvent) {
    e.preventDefault();
    setSavingRec(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/team/receptionists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: recName,
          email: recEmail.trim(),
          password: recPassword.trim(),
          permissions: recPermissions,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error ?? "No se pudo crear la cuenta de recepción.");
        return;
      }
      setReceptionists((prev) => [data.receptionist, ...prev]);
      setRecName("");
      setRecEmail("");
      setRecPassword("");
      setRecPermissions(defaultTenantPermissions("RECEPTIONIST"));
      setFeedback(`Cuenta de Recepción creada para ${data.receptionist.fullName}.`);
      if (data.credentialsPackage) setIssuedPkg(data.credentialsPackage);
    } finally {
      setSavingRec(false);
    }
  }

  async function handleToggleReceptionist(rec: ReceptionistItem) {
    setFeedback(null);
    setErrorMsg(null);
    const res = await fetch("/api/team/receptionists", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: rec.id, isActive: !rec.isActive }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorMsg(data.error ?? "No se pudo actualizar la cuenta.");
      return;
    }
    setReceptionists((prev) => prev.map((r) => (r.id === rec.id ? data.receptionist : r)));
    setFeedback(`${rec.fullName} ahora está ${data.receptionist.isActive ? "activa" : "inactiva"}.`);
  }

  async function handleResetReceptionistPassword(rec: ReceptionistItem) {
    setFeedback(null);
    setErrorMsg(null);
    const res = await fetch("/api/team/receptionists", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: rec.id, resetPassword: true }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorMsg(data.error ?? "No se pudo restablecer la contraseña.");
      return;
    }
    setFeedback(`Nueva contraseña generada para ${rec.fullName}.`);
    if (data.credentialsPackage) setIssuedPkg(data.credentialsPackage);
  }

  async function handleAvatarUpload(barberId: string, file: File | null) {
    if (!file) return;
    setFeedback(null);
    setErrorMsg(null);
    try {
      const avatarUrl = await resizeImageToDataUrl(file);
      const res = await fetch(`/api/barbers/${barberId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatarUrl }),
      });
      if (res.ok) {
        const data = await res.json();
        syncBarbers(barbers.map((b) => (b.id === barberId ? data.barber : b)));
        setFeedback("Foto de barbero actualizada.");
      }
    } catch {
      setErrorMsg("No se pudo procesar la imagen seleccionada.");
    }
  }

  async function handleToggleActive(barber: BarberItem) {
    const res = await fetch(`/api/barbers/${barber.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: !barber.isActive }),
    });
    if (res.ok) {
      const data = await res.json();
      syncBarbers(barbers.map((b) => (b.id === barber.id ? data.barber : b)));
      setFeedback(`${barber.displayName} ahora está ${data.barber.isActive ? "activo" : "inactivo"}.`);
    }
  }

  async function openScheduleEditor(barberId: string) {
    setScheduleBarberId(barberId);
    const res = await fetch(`/api/barbers/${barberId}/schedule`);
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.days) && data.days.length === 7) {
        setDays(data.days);
        return;
      }
    }
    setDays(defaultWeek());
  }

  async function handleSaveSchedule() {
    if (!scheduleBarberId) return;
    setSavingSchedule(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/barbers/${scheduleBarberId}/schedule`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days }),
      });
      if (res.ok) {
        setFeedback("Horario semanal actualizado correctamente.");
        setScheduleBarberId(null);
      } else {
        const data = await res.json();
        setErrorMsg(data.error ?? "No se pudo guardar el horario");
      }
    } finally {
      setSavingSchedule(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Sub-navigation: Barbers vs Reception */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-white/[0.09]">
        <div>
          <h2 className="text-xl font-semibold tracking-[-0.025em] text-[#f5f5f7]">
            Equipo y cuentas de acceso
          </h2>
          <p className="text-xs text-[#86868b] mt-1">
            Crea cuentas reales de Barberos (con horario y comisión) y de Recepción (Agenda, Walk-In y Caja POS).
          </p>
        </div>

        <div className="inline-flex border border-white/[0.12] rounded-full p-0.5 bg-white/[0.02]">
          <button
            type="button"
            onClick={() => setSection("barbers")}
            className={`px-4 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
              section === "barbers"
                ? "bg-[#f5f5f7] text-black"
                : "text-[#86868b] hover:text-[#f5f5f7]"
            }`}
          >
            <Scissors className="h-3.5 w-3.5" />
            Barberos ({barbers.length})
          </button>
          <button
            type="button"
            onClick={() => setSection("reception")}
            className={`px-4 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
              section === "reception"
                ? "bg-[#f5f5f7] text-black"
                : "text-[#86868b] hover:text-[#f5f5f7]"
            }`}
          >
            <Headset className="h-3.5 w-3.5" />
            Recepción ({receptionists.length})
          </button>
        </div>
      </div>

      {feedback && (
        <div className="border-y border-[#d4b06a]/35 bg-[#d4b06a]/[0.07] px-4 py-2.5 text-xs text-[#e6c88a]">
          {feedback}
        </div>
      )}
      {errorMsg && (
        <div className="border-y border-red-500/35 bg-red-500/[0.08] px-4 py-2.5 text-xs text-red-300">
          {errorMsg}
        </div>
      )}

      {/* Copyable Credentials Package */}
      {issuedPkg && (
        <div className="border border-[#d4b06a]/40 bg-[#d4b06a]/[0.06] rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[11px] uppercase tracking-[0.16em] text-[#d4b06a] font-medium">
                Accesos listos para entregar · {issuedPkg.roleLabel}
              </p>
              <h3 className="text-sm font-semibold text-[#f5f5f7] mt-0.5">
                {issuedPkg.fullName} — {issuedPkg.email}
              </h3>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleCopyPackage(issuedPkg)}
                className="btn-gold px-4 py-2 rounded-full text-xs inline-flex items-center gap-1.5"
              >
                {copiedPkg ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedPkg ? "Copiado" : "Copiar todo"}
              </button>
              <button
                type="button"
                onClick={() => setIssuedPkg(null)}
                className="btn-ghost px-3 py-2 rounded-full text-xs"
              >
                Cerrar
              </button>
            </div>
          </div>
          <pre className="text-xs font-mono text-[#f5f5f7]/90 bg-black/50 border border-white/[0.08] rounded-lg p-3.5 whitespace-pre-wrap overflow-x-auto">
            {buildCredentialsText(issuedPkg)}
          </pre>
        </div>
      )}

      {section === "barbers" ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          {/* Barber List */}
          <div className="lg:col-span-7 divide-y divide-white/[0.09] border-t border-white/[0.09]">
            {barbers.length === 0 && (
              <p className="py-8 text-sm text-[#86868b]">
                Aún no tienes barberos registrados. Usa el formulario de la derecha para crear el primero.
              </p>
            )}
            {barbers.map((barber) => {
              const isEditingSchedule = scheduleBarberId === barber.id;
              const isLinking = linkingBarberId === barber.id;
              const branchName = branches.find((br) => br.id === barber.branchId)?.name;

              return (
                <div key={barber.id} className="py-5 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                    <div className="flex items-start gap-3.5">
                      <label className="relative h-12 w-12 rounded-full overflow-hidden border border-[#d4b06a]/35 bg-white/[0.05] flex items-center justify-center cursor-pointer group shrink-0">
                        {barber.avatarUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={barber.avatarUrl}
                            alt={barber.displayName}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <span className="text-xs font-semibold text-[#d4b06a]">
                            {barber.displayName
                              .split(" ")
                              .map((p) => p[0])
                              .join("")
                              .slice(0, 2)}
                          </span>
                        )}
                        <span className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                          <Camera className="h-4 w-4 text-[#f5f5f7]" />
                        </span>
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => handleAvatarUpload(barber.id, e.target.files?.[0] ?? null)}
                        />
                      </label>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-medium text-[#f5f5f7]">{barber.displayName}</h3>
                          {barber.hasAccount || barber.email ? (
                            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 rounded-full">
                              <UserCheck className="h-3 w-3" />
                              {barber.email ?? "Cuenta vinculada"}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/25 px-2 py-0.5 rounded-full">
                              Sin acceso al panel
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[#86868b] mt-0.5">{barber.specialty}</p>
                        <p className="text-xs text-[#d4b06a] mt-1">
                          Comisión: {barber.commissionRate}%
                          {branchName ? ` · ${branchName}` : ""} · clic en foto para cambiar avatar
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          isEditingSchedule ? setScheduleBarberId(null) : openScheduleEditor(barber.id)
                        }
                        className="btn-ghost px-2.5 py-1.5 rounded-full text-xs inline-flex items-center gap-1.5"
                      >
                        <CalendarClock className="h-3.5 w-3.5 text-[#d4b06a]" />
                        Horario L–D
                      </button>

                      {barber.hasAccount || barber.email ? (
                        <button
                          type="button"
                          onClick={() => handleResetBarberPassword(barber)}
                          className="btn-ghost px-2.5 py-1.5 rounded-full text-xs inline-flex items-center gap-1.5"
                        >
                          <RefreshCw className="h-3.5 w-3.5 text-[#86868b]" />
                          Nueva clave
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            if (isLinking) {
                              setLinkingBarberId(null);
                            } else {
                              setLinkingBarberId(barber.id);
                              setLinkPermissions(defaultTenantPermissions("BARBER"));
                              setLinkEmail(generateQuickEmail(barber.displayName, tenantSlug, "barbero"));
                              setLinkPassword(generateQuickPassword());
                            }
                          }}
                          className="btn-ghost px-2.5 py-1.5 rounded-full text-xs inline-flex items-center gap-1.5 text-[#e6c88a]"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          Crear acceso
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleToggleActive(barber)}
                        className={`text-xs px-2.5 py-1.5 rounded-full border ${
                          barber.isActive
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                            : "border-white/10 text-[#86868b]"
                        }`}
                      >
                        {barber.isActive ? "Activo" : "Inactivo"}
                      </button>
                    </div>
                  </div>

                  {/* Inline account creation for legacy barbers without login */}
                  {isLinking && (
                    <div className="pt-4 border-t border-white/[0.08] space-y-3">
                      <p className="text-xs font-medium text-[#e6c88a]">
                        Crear cuenta de acceso para {barber.displayName}
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <input
                          type="email"
                          required
                          value={linkEmail}
                          onChange={(e) => setLinkEmail(e.target.value)}
                          placeholder="correo@barberia.com"
                          className="input-dark rounded-lg px-3 py-2 text-xs"
                        />
                        <input
                          type="text"
                          value={linkPassword}
                          onChange={(e) => setLinkPassword(e.target.value)}
                          placeholder="Contraseña (o déjala generada)"
                          className="input-dark rounded-lg px-3 py-2 text-xs font-mono"
                        />
                      </div>
                      <EmployeePermissionsPicker role="BARBER" value={linkPermissions} onChange={setLinkPermissions} />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => handleLinkExistingBarber(barber.id)}
                          className="btn-gold px-4 py-1.5 rounded-full text-xs"
                        >
                          Crear y mostrar accesos
                        </button>
                        <button
                          type="button"
                          onClick={() => setLinkingBarberId(null)}
                          className="btn-ghost px-3 py-1.5 rounded-full text-xs"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Weekly Schedule Editor */}
                  {isEditingSchedule && (
                    <div className="pt-4 border-t border-white/[0.08] space-y-2.5">
                      <p className="text-xs font-medium text-[#e6c88a]">
                        Horario semanal de {barber.displayName}
                      </p>
                      {days.map((d) => (
                        <div key={d.dayOfWeek} className="grid grid-cols-12 items-center gap-2 text-xs">
                          <label className="col-span-4 flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={d.isWorking}
                              onChange={(e) =>
                                setDays((prev) =>
                                  prev.map((x) =>
                                    x.dayOfWeek === d.dayOfWeek
                                      ? { ...x, isWorking: e.target.checked }
                                      : x,
                                  ),
                                )
                              }
                              className="accent-[#d4b06a]"
                            />
                            <span className={d.isWorking ? "text-[#f5f5f7]" : "text-[#86868b]"}>
                              {DAY_NAMES[d.dayOfWeek]}
                            </span>
                          </label>
                          <input
                            type="time"
                            disabled={!d.isWorking}
                            value={d.startTime}
                            onChange={(e) =>
                              setDays((prev) =>
                                prev.map((x) =>
                                  x.dayOfWeek === d.dayOfWeek
                                    ? { ...x, startTime: e.target.value }
                                    : x,
                                ),
                              )
                            }
                            className="col-span-4 input-dark rounded px-2 py-1 text-xs disabled:opacity-40"
                          />
                          <input
                            type="time"
                            disabled={!d.isWorking}
                            value={d.endTime}
                            onChange={(e) =>
                              setDays((prev) =>
                                prev.map((x) =>
                                  x.dayOfWeek === d.dayOfWeek
                                    ? { ...x, endTime: e.target.value }
                                    : x,
                                ),
                              )
                            }
                            className="col-span-4 input-dark rounded px-2 py-1 text-xs disabled:opacity-40"
                          />
                        </div>
                      ))}
                      <div className="flex gap-2 pt-2">
                        <button
                          type="button"
                          disabled={savingSchedule}
                          onClick={handleSaveSchedule}
                          className="btn-gold px-4 py-1.5 rounded-full text-xs inline-flex items-center gap-1"
                        >
                          <Check className="h-3.5 w-3.5" />
                          {savingSchedule ? "Guardando..." : "Guardar horario"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setScheduleBarberId(null)}
                          className="btn-ghost px-3 py-1.5 rounded-full text-xs"
                        >
                          Cerrar
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Create Barber + Login Account Form */}
          <form
            onSubmit={handleCreateBarber}
            className="lg:col-span-5 lg:border-l lg:border-white/[0.09] lg:pl-8 space-y-4 h-fit"
          >
            <div className="pb-3 border-b border-white/[0.09]">
              <h3 className="text-base font-semibold text-[#f5f5f7] flex items-center gap-2">
                <Plus className="h-4 w-4 text-[#d4b06a]" />
                Agregar barbero con cuenta
              </h3>
              <p className="text-xs text-[#86868b] mt-1">
                Se crea su perfil en agenda, horario L–S, servicios y acceso a su panel de Barbero.
              </p>
            </div>

            <div>
              <label className="block text-xs text-[#86868b] mb-1">Nombre artístico / completo</label>
              <input
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Ej. Andrés León"
                className="input-dark w-full rounded-lg px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs text-[#86868b] mb-1">Especialidad</label>
              <input
                required
                value={newSpecialty}
                onChange={(e) => setNewSpecialty(e.target.value)}
                placeholder="Ej. Fade moderno, navaja clásica y barba"
                className="input-dark w-full rounded-lg px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs text-[#86868b] mb-1">Biografía breve (opcional)</label>
              <input
                value={newBio}
                onChange={(e) => setNewBio(e.target.value)}
                placeholder="Ej. 6 años de experiencia en diseño de barba"
                className="input-dark w-full rounded-lg px-3 py-2 text-sm"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#86868b] mb-1">Comisión (%)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={newCommission}
                  onChange={(e) => setNewCommission(Number(e.target.value))}
                  className="input-dark w-full rounded-lg px-3 py-2 text-sm"
                />
              </div>
              {branches.length > 0 && (
                <div>
                  <label className="block text-xs text-[#86868b] mb-1">Sucursal</label>
                  <select
                    value={newBranchId}
                    onChange={(e) => setNewBranchId(e.target.value)}
                    className="input-dark w-full rounded-lg px-3 py-2 text-sm"
                  >
                    {branches.map((br) => (
                      <option key={br.id} value={br.id}>
                        {br.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-white/[0.09] space-y-3">
              <p className="text-[11px] uppercase tracking-[0.14em] text-[#d4b06a] font-medium">
                Credenciales de acceso del barbero
              </p>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs text-[#86868b]">Correo de acceso</label>
                  <button
                    type="button"
                    onClick={() =>
                      setNewBarberEmail(generateQuickEmail(newName, tenantSlug, "barbero"))
                    }
                    className="inline-flex items-center gap-1 text-[11px] text-[#e6c88a] hover:underline"
                  >
                    <Mail className="h-3 w-3" />
                    Generar correo
                  </button>
                </div>
                <input
                  type="email"
                  required
                  value={newBarberEmail}
                  onChange={(e) => setNewBarberEmail(e.target.value)}
                  placeholder="barbero@tubarberia.com"
                  className="input-dark w-full rounded-lg px-3 py-2 text-sm"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs text-[#86868b]">Contraseña (o auto-generada)</label>
                  <button
                    type="button"
                    onClick={() => {
                      setNewBarberPassword(generateQuickPassword());
                      setShowBarberPass(true);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-[#e6c88a] hover:underline"
                  >
                    <Sparkles className="h-3 w-3" />
                    Generar clave
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showBarberPass ? "text" : "password"}
                    value={newBarberPassword}
                    onChange={(e) => setNewBarberPassword(e.target.value)}
                    placeholder="Déjalo vacío para generar automáticamente"
                    className="input-dark w-full rounded-lg pl-3 pr-10 py-2 text-sm font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowBarberPass((p) => !p)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#86868b] hover:text-[#f5f5f7]"
                  >
                    {showBarberPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>

            {newBarberEmail.trim() && <EmployeePermissionsPicker role="BARBER" value={barberPermissions} onChange={setBarberPermissions} />}
            <button
              type="submit"
              disabled={savingBarber}
              className="btn-gold w-full py-2.5 rounded-full text-sm disabled:opacity-50"
            >
              {savingBarber ? "Registrando..." : "Registrar barbero y generar accesos"}
            </button>
          </form>
        </div>
      ) : (
        /* RECEPTIONISTS TAB */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-7 divide-y divide-white/[0.09] border-t border-white/[0.09]">
            {loadingReception ? (
              <p className="py-8 text-xs text-[#86868b]">Cargando cuentas de recepción...</p>
            ) : receptionists.length === 0 ? (
              <p className="py-8 text-sm text-[#86868b]">
                Aún no tienes cuentas de recepción. Crea una a la derecha para que tu recepcionista gestione citas, walk-in y caja sin ver tus finanzas privadas.
              </p>
            ) : (
              receptionists.map((rec) => (
                <div
                  key={rec.id}
                  className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-medium text-[#f5f5f7]">{rec.fullName}</h3>
                      <span className="text-[11px] px-2 py-0.5 rounded-full border border-[#d4b06a]/30 bg-[#d4b06a]/10 text-[#e6c88a]">
                        Recepción
                      </span>
                    </div>
                    <p className="text-xs text-[#86868b] mt-0.5">{rec.email}</p>
                    <p className="text-[11px] text-[#86868b] mt-1">
                      {rec.lastLoginAt
                        ? `Último acceso: ${new Date(rec.lastLoginAt).toLocaleString("es-MX")}`
                        : "Sin accesos todavía"}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleResetReceptionistPassword(rec)}
                      className="btn-ghost px-2.5 py-1.5 rounded-full text-xs inline-flex items-center gap-1.5"
                    >
                      <RefreshCw className="h-3.5 w-3.5 text-[#86868b]" />
                      Nueva clave
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleReceptionist(rec)}
                      className={`text-xs px-2.5 py-1.5 rounded-full border ${
                        rec.isActive
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                          : "border-white/10 text-[#86868b]"
                      }`}
                    >
                      {rec.isActive ? "Activa" : "Inactiva"}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <form
            onSubmit={handleCreateReceptionist}
            className="lg:col-span-5 lg:border-l lg:border-white/[0.09] lg:pl-8 space-y-4 h-fit"
          >
            <div className="pb-3 border-b border-white/[0.09]">
              <h3 className="text-base font-semibold text-[#f5f5f7] flex items-center gap-2">
                <Headset className="h-4 w-4 text-[#d4b06a]" />
                Crear cuenta de Recepción
              </h3>
              <p className="text-xs text-[#86868b] mt-1">
                Acceso operativo a mostrador sin permisos de nómina, reportes financieros ni configuración.
              </p>
            </div>

            <div>
              <label className="block text-xs text-[#86868b] mb-1">Nombre completo</label>
              <input
                required
                value={recName}
                onChange={(e) => setRecName(e.target.value)}
                placeholder="Ej. Sofía Ramírez"
                className="input-dark w-full rounded-lg px-3 py-2 text-sm"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs text-[#86868b]">Correo de acceso</label>
                <button
                  type="button"
                  onClick={() =>
                    setRecEmail(generateQuickEmail(recName, tenantSlug, "recepcion"))
                  }
                  className="inline-flex items-center gap-1 text-[11px] text-[#e6c88a] hover:underline"
                >
                  <Mail className="h-3 w-3" />
                  Generar correo
                </button>
              </div>
              <input
                type="email"
                required
                value={recEmail}
                onChange={(e) => setRecEmail(e.target.value)}
                placeholder="recepcion@tubarberia.com"
                className="input-dark w-full rounded-lg px-3 py-2 text-sm"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs text-[#86868b]">Contraseña (o auto-generada)</label>
                <button
                  type="button"
                  onClick={() => {
                    setRecPassword(generateQuickPassword());
                    setShowRecPass(true);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] text-[#e6c88a] hover:underline"
                >
                  <Sparkles className="h-3 w-3" />
                  Generar clave
                </button>
              </div>
              <div className="relative">
                <input
                  type={showRecPass ? "text" : "password"}
                  value={recPassword}
                  onChange={(e) => setRecPassword(e.target.value)}
                  placeholder="Déjalo vacío para generar automáticamente"
                  className="input-dark w-full rounded-lg pl-3 pr-10 py-2 text-sm font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowRecPass((p) => !p)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#86868b] hover:text-[#f5f5f7]"
                >
                  {showRecPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <EmployeePermissionsPicker role="RECEPTIONIST" value={recPermissions} onChange={setRecPermissions} />

            <button
              type="submit"
              disabled={savingRec}
              className="btn-gold w-full py-2.5 rounded-full text-sm disabled:opacity-50"
            >
              {savingRec ? "Creando cuenta..." : "Crear cuenta de Recepción"}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
