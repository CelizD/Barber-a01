# SQL de recuperación — Barbertheus

## Antes de ejecutar
1. Haz un backup real de PostgreSQL.
2. Comprueba que estás conectado a la base de datos de Barbertheus correcta.
3. No borres ni recrees `_migrations`: contiene el historial de despliegues.

## Comprobar migraciones registradas
```sql
CREATE TABLE IF NOT EXISTS _migrations (
  name varchar(255) PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

SELECT name, applied_at
FROM _migrations
ORDER BY name;
```

## Ejecutar migraciones pendientes
Preferido desde el proyecto:
```bash
pnpm db:migrate
```
El runner aplica los archivos SQL pendientes de `src/db/migrations` en orden lexicográfico y registra cada migración en `_migrations`.

## Reconciliación de esquema 0016
El archivo `src/db/migrations/0016_production_reconciliation_support.sql` repara de forma idempotente:
- Rol `RECEPTIONIST` y columnas de Staff.
- Códigos de recuperación, sesiones, vouchers y redenciones.
- Ciclos de suscripción, anuncios y plantillas.
- Afiliados y referidos.
- Eventos de observabilidad, API keys, snapshots y releases.
- Tickets con detalles técnicos y mensajes.

Si no puedes ejecutar el runner, abre el archivo SQL de migración 0016 y ejecútalo completo en el SQL Editor de Supabase/PostgreSQL después del backup.

## Verificar el rol de recepción
```sql
SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'public.users'::regclass
  AND contype = 'c'
  AND pg_get_constraintdef(oid) ILIKE '%role%';

SELECT column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'users'
  AND column_name IN ('staff_role', 'last_login_at', 'last_login_ip')
ORDER BY column_name;
```

## Verificar soporte
```sql
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('saas_support_tickets', 'saas_ticket_messages')
ORDER BY table_name;

SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'saas_support_tickets'
ORDER BY ordinal_position;
```

## Importante
La migración 0016 presupone que la base inicial y los módulos anteriores (0001–0012) ya existen. Si faltan migraciones antiguas, no ejecutes 0016 aislada: ejecuta `pnpm db:migrate` para que se apliquen en orden. Nunca marques manualmente una migración como aplicada si no has confirmado que sus tablas, columnas, índices y restricciones existen.
