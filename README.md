# Vorantheus Barber SaaS

Plataforma SaaS multi-tenant para barberías construida como **monolito modular** con **Next.js 15 (App Router)**, **TypeScript**, **PostgreSQL 16 + Drizzle ORM**, **Tailwind CSS v4** y **Vitest**.

## Alcance Fase 1 (Implementado)
- **Multi-tenant & preparación multi-sucursal**: aislamiento por `tenant_id` y tabla `branches` activa desde la migración inicial.
- **Roles y seguridad**: `SUPER_ADMIN` (con **2FA TOTP** obligatorio), `OWNER`, `BARBER` y `CLIENT`, sesiones JWT en cookies `HttpOnly`, RBAC y `audit_logs`.
- **Agenda y reservas 24/7 sin login (`/b/[slug]`)**: disponibilidad en tiempo real, prevención estricta de dobles reservas (`btree_gist` en PostgreSQL), cancelación y reprogramación autoservicio por enlace seguro, anticipo configurable y adaptadores Email/WhatsApp en modo sandbox.
- **CRM de clientes**: reconocimiento automático al reservar por teléfono/correo, notas, preferencias e identificación de cliente frecuente.
- **Barberos, calificaciones y ranking**: perfiles con especialidad y comisión, bloqueos de agenda/días libres, reseñas de 1–5 estrellas post-cita, ranking filtrable (`week`, `month`, `all`) y ordenable (`rating`, `services`, `revenue`, `tips`) con moderación del dueño.
- **Consola Super Admin**: creación/suspensión de barberías, configuración global (moneda, idioma, zona horaria) y auditoría.

## Inicio rápido local

```bash
cp .env.example .env
docker compose up -d
pnpm install
pnpm db:migrate
pnpm db:seed
pnpm dev
```

## Credenciales demo (semilla local)
- **Portal público 24/7**: `/b/vorantheus-club` (y segundo tenant `/b/obsidian-cuts`)
- **Dueño**: `owner@vorantheus.com` / `Owner123!`
- **Barbero**: `mateo@vorantheus.com` / `Barber123!`
- **Super Admin (2FA)**: `admin@vorantheus.com` / `Admin123!` — secreto TOTP dev: `JBSWY3DPEHPK3PXP`

## Verificación
```bash
pnpm check:all
```