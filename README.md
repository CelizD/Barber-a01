# BARBERTHEUS — Vorantheus Barber SaaS

Plataforma SaaS multi-tenant para barberías construida como **monolito modular** con **Next.js 15 (App Router)**, **TypeScript**, **PostgreSQL 16 + Drizzle ORM**, **Tailwind CSS v4** y **Vitest**.

## Módulos implementados (certificación operativa pendiente)
1. **Roles y permisos**: `SUPER_ADMIN` (con **2FA TOTP** obligatorio), `OWNER`, `BARBER` y `CLIENT`, sesiones JWT `HttpOnly`, RBAC y `audit_logs`.
2. **Agenda y reservas 24/7 sin login (`/b/[slug]`)**: disponibilidad en tiempo real, prevención estricta de dobles reservas (`btree_gist`), cancelación y reprogramación autoservicio, anticipo opcional anti no-show y adaptadores Email/WhatsApp.
3. **Clientes / CRM**: historial, notas, preferencias, identificación de cliente frecuente y reconocimiento automático al reservar.
4. **Barberos**: perfil, especialidad, servicios asignados, comisiones configurables, agenda individual, bloqueos/días libres y estado activo/inactivo.
5. **Calificación y ranking de barberos**: reseñas de 1–5 estrellas post-cita, ranking filtrable (`week`/`month`/`all`) y ordenable (`rating`/`services`/`revenue`/`tips`), visibilidad pública opcional y moderación por el dueño.
6. **Caja y pagos**: cobro desde cita o mostrador, efectivo/tarjeta/enlace de pago, propinas digitales, ventas del día y cierre de caja con control de discrepancias.
7. **Comisiones y nómina**: cálculo automático por barbero, reparto de propinas, reporte por periodo y registro de liquidaciones.
8. **Inventario**: productos y stock, descuento automático transaccional al vender, movimientos y alertas de stock bajo.
9. **Marketing y fidelización**: programa de puntos y canje de recompensas, promociones de horas valle, campañas de reactivación automática e historial.
10. **Reportes ejecutivos**: ventas por día/semana/mes, servicios más vendidos, rendimiento por barbero, tasa de no-shows y clientes nuevos vs. recurrentes.
11. **Administración del SaaS**: gestión de barberías/tenants, usuarios y roles, planes y suscripciones, facturación SaaS, métricas globales (MRR, GMV), configuración global, auditoría y soporte con acceso asistido (impersonation auditado).
12. **Técnico**: multi-tenant y **multi-sucursal** con límites por plan, diseño responsive oscuro Vorantheus, cifrado **AES-256-GCM** y backups cifrados (`pnpm db:backup`).

## Inicio rápido local

Los datos demo son sintéticos, incluyen credenciales públicas de prueba y **no deben utilizarse en producción ni en una base compartida**. Usa una instancia PostgreSQL local y desechable (no un túnel a Supabase).

```bash
cp .env.example .env
# Desde Bash: cargar únicamente la configuración local de confianza.
set -a
. ./.env
set +a
docker compose up -d
pnpm install --frozen-lockfile
pnpm db:migrate
export DEMO_SEED_CONFIRM=DISPOSABLE_LOCAL_DATABASE
pnpm db:seed
pnpm exec tsx scripts/seed-phase2.ts
pnpm exec tsx scripts/seed-phase3.ts
pnpm exec tsx scripts/seed-phase4.ts
pnpm exec tsx scripts/seed-memberships.ts
unset DEMO_SEED_CONFIRM
pnpm dev
```

Los usuarios y las barberías de prueba están definidos en los scripts de seed y fixtures E2E; solo existen cuando se preparan deliberadamente datos locales. No reutilices sus credenciales, incluido el secreto TOTP de prueba. Para producción consulta [la guía de despliegue](docs/DEPLOY_SUPABASE.md) y [la política de protección de datos demo](docs/F03_07_01_DEMO_SEED_SAFETY.md).

## Comandos útiles
```bash
pnpm check:all   # lint + typecheck + test (unit + PostgreSQL) + next build
pnpm db:backup   # worker externo: procesa un respaldo solicitado (ver docs/F02_08_DISASTER_RECOVERY.md)
```