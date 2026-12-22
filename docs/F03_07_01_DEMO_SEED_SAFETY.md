# F03.07.01 — Protección de datos demo y correcciones de seguridad

## Riesgo y alcance

Los cinco scripts de seed pueden crear usuarios con credenciales de fixture conocidas, citas, puntos, ventas y suscripciones sintéticas. La guía de despliegue anterior instruía ejecutar algunos contra Supabase. Además, el seed de fase 4 recorría todas las barberías, no solo las de demostración.

## Controles de prevención

- Guardia compartida y obligatoria dentro de cada punto de entrada, incluso al invocar directamente con tsx. Antes de la primera consulta: rechazar NODE_ENV=production y entornos Vercel; exigir DEMO_SEED_CONFIRM=DISPOSABLE_LOCAL_DATABASE, modos de pagos/notificaciones sandbox y DATABASE_URL explícita a PostgreSQL de loopback con usuario, contraseña, puerto y nombre permitido. Rechazar parámetros y fragmentos en la URL.
- Nombres permitidos: vorantheus_barber, barber_release_test_*, barber_billing_test_*, barber_seed_test_* y barber_perf_*. La conexión debe pertenecer a una instancia local desechable, nunca a un túnel o proxy de una base real.
- Antes de mutaciones: comprobar current_database() y ausencia de barberías distintas a los dos fixtures. El seed de fase 4 limita explícitamente sus consultas a esos fixtures.
- Puerto de Docker Compose expuesto únicamente en loopback. Opt-in acotado al paso de CI o al subprocess del validador integral; no se habilita por defecto en .env.example ni durante el despliegue.
- Documentación de producción sin seeds y sin instrucción de activar proveedores live durante certificación. Los planes comerciales ya se crean mediante la migración 0038.

## Validación

La suite cubre destinos remotos, nombres ajenos, parámetros de conexión ambiguos, entornos desplegados, falta de confirmación, modos live, verificación del destino real, detección de barberías no demo y ejecución directa de los cinco scripts con confirmación ausente. El CI existente debe demostrar igualmente que las cinco seeds autorizadas funcionan, además de las migraciones, auditoría, regresión, restore y Playwright.

## Límites y siguiente fase

Esta es una barrera contra errores operativos, no una certificación del servidor de producción. Loopback no prueba que no exista un túnel, los identificadores de fixture no prueban ausencia de datos reales, y no se garantiza aislamiento si otro proceso modifica la base durante el seed. Usar exclusivamente una instancia dedicada y descartable; nunca ejecutar contra una copia con datos reales.

No se incluyen migraciones nuevas, cambios de usuarios reales, rotación de secretos, cambios de flags externos ni llamadas a proveedores. F03.07.02 debe contrastar el entorno real, inventario de cuentas demo de forma no invasiva, permisos y TLS, respaldos y controles de staff. Si aparecen cuentas demo en producción, investigar y revocar mediante un procedimiento autorizado, sin borrado automático. No declarar producción ni Stripe live certificados.
