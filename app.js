// ====== CONFIGURACIÓN (edita aquí) ======
const CONFIG = {
  whatsapp: "521XXXXXXXXXX",      // número con código de país, sin + ni espacios
  openHour: 10,                    // apertura
  closeHour: 20,                   // cierre (última cita termina a esta hora)
  slotMinutes: 30,
  closedDays: [0],                 // 0 = domingo
  currency: "$"
};

const SERVICES = [
  { id: "corte",  name: "Corte de cabello",  desc: "Clásico o fade, con lavado",  price: 200, min: 30 },
  { id: "barba",  name: "Arreglo de barba",  desc: "Perfilado y toalla caliente", price: 150, min: 30 },
  { id: "combo",  name: "Corte + barba",     desc: "El paquete completo",         price: 320, min: 60 },
  { id: "diseno", name: "Diseño / líneas",   desc: "Detalles y dibujos",          price: 80,  min: 30 },
  { id: "nino",   name: "Corte infantil",    desc: "Hasta 12 años",               price: 150, min: 30 }
];

const BARBERS = [
  { id: "a", name: "Alex",  role: "Fades y degradados" },
  { id: "b", name: "Bruno", role: "Barba y clásicos" },
  { id: "c", name: "Carla", role: "Diseños y texturas" }
];

// ====== UI ======
const $ = id => document.getElementById(id);
const fmt = n => CONFIG.currency + n;

$("serviceList").innerHTML = SERVICES.map(s =>
  `<li><div><strong>${s.name}</strong><small>${s.desc} · ${s.min} min</small></div><span class="price">${fmt(s.price)}</span></li>`).join("");

$("teamList").innerHTML = BARBERS.map(b =>
  `<div class="card"><div class="avatar">${b.name[0]}</div><h3>${b.name}</h3><p>${b.role}</p></div>`).join("");

$("service").innerHTML = SERVICES.map(s => `<option value="${s.id}">${s.name} — ${fmt(s.price)}</option>`).join("");
$("barber").innerHTML = BARBERS.map(b => `<option value="${b.id}">${b.name}</option>`).join("");
$("waLink").href = `https://wa.me/${CONFIG.whatsapp}`;

// ====== Reservas (guardadas en este navegador) ======
// NOTA: sin servidor, las citas solo viven en localStorage. Para producción
// conecta un backend (p. ej. Supabase) y reemplaza load()/save().
const KEY = "barber-a01-bookings";
const load = () => JSON.parse(localStorage.getItem(KEY) || "[]");
const save = list => localStorage.setItem(KEY, JSON.stringify(list));

const dateInput = $("date");
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
dateInput.min = todayStr();
dateInput.value = todayStr();

let selected = null;

function allSlots() {
  const out = [];
  for (let m = CONFIG.openHour * 60; m < CONFIG.closeHour * 60; m += CONFIG.slotMinutes) {
    out.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  }
  return out;
}

function renderSlots() {
  selected = null;
  const box = $("slots");
  const date = dateInput.value;
  if (!date) { box.innerHTML = '<span class="note">Elige una fecha.</span>'; return; }
  const day = new Date(date + "T00:00").getDay();
  if (CONFIG.closedDays.includes(day)) { box.innerHTML = '<span class="note">Cerrado ese día.</span>'; return; }

  const taken = new Set(load().filter(b => b.date === date && b.barber === $("barber").value).map(b => b.time));
  const now = new Date();
  box.innerHTML = allSlots().map(t => {
    const past = date === todayStr() && new Date(`${date}T${t}`) <= now;
    return `<button type="button" class="slot" data-t="${t}" ${taken.has(t) || past ? "disabled" : ""}>${t}</button>`;
  }).join("");
}

$("slots").addEventListener("click", e => {
  const b = e.target.closest(".slot");
  if (!b || b.disabled) return;
  document.querySelectorAll(".slot.sel").forEach(x => x.classList.remove("sel"));
  b.classList.add("sel");
  selected = b.dataset.t;
});
dateInput.addEventListener("change", renderSlots);
$("barber").addEventListener("change", renderSlots);

$("bookingForm").addEventListener("submit", e => {
  e.preventDefault();
  const msg = $("msg");
  const name = $("name").value.trim();
  const phone = $("phone").value.trim();
  const fail = t => { msg.className = "msg err"; msg.textContent = t; };

  if (!dateInput.value || !selected) return fail("Elige fecha y hora.");
  if (!name) return fail("Escribe tu nombre.");
  if (!/^[\d\s+()-]{7,}$/.test(phone)) return fail("Teléfono no válido.");

  const booking = { date: dateInput.value, time: selected, barber: $("barber").value, service: $("service").value, name, phone };
  const list = load();
  if (list.some(b => b.date === booking.date && b.time === booking.time && b.barber === booking.barber)) {
    renderSlots();
    return fail("Esa hora ya fue tomada. Elige otra.");
  }
  list.push(booking);
  save(list);

  const s = SERVICES.find(x => x.id === booking.service);
  const br = BARBERS.find(x => x.id === booking.barber);
  const text = `Hola, soy ${name}. Reservé ${s.name} con ${br.name} el ${booking.date} a las ${booking.time}.`;
  msg.className = "msg ok";
  msg.innerHTML = `¡Listo, ${name}! Cita confirmada: ${s.name} con ${br.name}, ${booking.date} a las ${booking.time}. ` +
    `<a href="https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">Avisar por WhatsApp</a>`;
  renderSlots();
});

renderSlots();
