# Barber A01

Sitio web de barbería (estilo moderno/urbano) con reserva de citas.

## Uso
Abre `index.html` en el navegador, sin instalar nada.

## Personalizar
- `app.js` → bloque `CONFIG`, `SERVICES` y `BARBERS` (nombre, precios, horario, WhatsApp).
- `styles.css` → colores en `:root`.
- `index.html` → textos, dirección y redes.

## Nota sobre las reservas
Las citas se guardan en `localStorage` del navegador (demo). Para uso real
conecta un backend (p. ej. Supabase) reemplazando `load()` y `save()` en `app.js`.
