# Roadmap V3 F04.02 — Aislamiento multiempresa

Estado: remediación estática parcial; certificación dinámica pendiente. Sólo local.

Hallazgo: 0056 protege referencias de citas y POS, pero las relaciones de horarios, servicios asignados, reseñas y notificaciones conservaban FK simples que no garantizaban igualdad de tenant ante escrituras privilegiadas. 0059 añade ocho FK compuestas conservando las acciones de borrado existentes. No corrige datos automáticamente; una inconsistencia aborta la migración. No modifica permisos de usuarios ni sustituye RLS o autorización de API.

Evidencia: ocho comprobaciones estáticas de correspondencia con el esquema original, claves destino y nombres de pruebas pasaron. Se agregó preflight SQL de sólo lectura y prueba de catálogo PostgreSQL opt-in. No se ejecutaron SQL, Vitest, build, lint ni typecheck: faltan PostgreSQL, pnpm y dependencias locales. La prueba de catálogo no sustituye pruebas negativas de escritura y acceso HTTP con dos tenants.

Pendiente: aplicar 0059 a una base aislada PostgreSQL 16/17 con las migraciones anteriores; comprobar preflight cero discrepancias, rechazos de escrituras cruzadas y borrado compatible, RLS/ACL, pruebas de API por rol y suite completa. Revisar relaciones restantes (membresías, usuarios globales y otros módulos) según semántica. No certificar ni publicar hasta superar estas pruebas. No se modificó GitHub, Vercel ni Supabase.
