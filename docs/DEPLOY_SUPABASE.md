# Guía de Despliegue — Supabase (PostgreSQL 16) + HTTPS

## 1. Crear base de datos en Supabase
1. Entra a [supabase.com](https://supabase.com) y crea un proyecto nuevo.
2. Ve a **Project Settings → Database → Connection string (URI)**:
   - **`DATABASE_URL`**: usa el **Transaction Pooler** (puerto `6543`) con `?pgbouncer=true`.
   - **`DIRECT_URL`**: usa el **Session Pooler / Direct connection** (puerto `5432`) para ejecutar migraciones.

## 2. Migraciones controladas contra Supabase (sin datos demo)
Verifica primero el historial de migraciones, los permisos y el backup/restauración en staging. Ejecuta solo las migraciones pendientes con autorización de despliegue y las variables privadas del entorno correcto:

```bash
export DATABASE_URL="postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres"
export DIRECT_URL="postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres"

pnpm db:migrate
```

> **Nunca ejecutes `db:seed`, `seed-phase2.ts`, `seed-phase3.ts`, `seed-phase4.ts` ni `seed-memberships.ts` contra Supabase, staging remoto o producción.** Las migraciones contienen el catálogo comercial versionado (0038); las cuentas reales se aprovisionan mediante el flujo autorizado de administración. No utilices contraseñas o TOTP demo. Mantén los seeds aislados en PostgreSQL local y desechable, según [F03.07.01](F03_07_01_DEMO_SEED_SAFETY.md).

> El pool de PostgreSQL y el migrador detectan automáticamente `*.supabase.co` / `*.supabase.com` y habilitan SSL verificando el certificado. Si tu certificado no encadena a una CA del sistema, configura `DATABASE_SSL_CA` con la CA correcta (PEM o base64); comprueba en staging tanto el pool como el migrador antes del despliegue. No desactives la verificación para conectarte a producción.

## 3. Publicar la aplicación con HTTPS

### Opción A — Vercel (recomendada con GitHub + Supabase)
1. En [vercel.com](https://vercel.com), importa el repositorio **`CelizD/Barber-a01`**.
2. Agrega las variables de entorno en **Settings → Environment Variables**:
   - `DATABASE_URL` y `DIRECT_URL` (de Supabase)
   - `JWT_SECRET` y `ENCRYPTION_KEY` (mínimo 32 caracteres aleatorios: `openssl rand -hex 32`)
   - `CRON_SECRET` (`openssl rand -hex 24`)
   - `APP_URL="https://tu-dominio.com"`
   - `NOTIFICATIONS_MODE="sandbox"` y `PAYMENTS_MODE="sandbox"` durante la certificación. No activar proveedores reales ni facturación sin validación TEST y aprobación explícita.
3. Haz **Deploy**. Vercel leerá automáticamente `vercel.json` y ejecutará `/api/cron/reminders` cada hora.
4. En **Settings → Domains**, vincula tu dominio personalizado (HTTPS automático).

### Opción B — Docker / Cloud Run / Render / Railway
Usa el `Dockerfile` incluido (`output: "standalone"`, puerto `3000`, healthcheck en `/api/health`) pasando las mismas variables de entorno y programa un cron horario a `POST https://tu-dominio.com/api/cron/reminders` con header `Authorization: Bearer <CRON_SECRET>`.
