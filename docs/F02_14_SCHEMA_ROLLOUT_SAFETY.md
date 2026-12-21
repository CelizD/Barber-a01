# F02.14 — Compatibilidad de esquema y prevención de incidentes de despliegue

## Incidente del 21 de diciembre de 2026

El PR #60 estaba desplegado aunque Supabase todavía no tenía 0046–0049. El Staff autenticado consultaba las tablas SaaS nuevas incluso con Stripe TEST deshabilitado, provocando PostgreSQL 42P01 y una respuesta 500 de Server Components. El usuario aplicó la transacción verificada y reportó 49 migraciones. No se tiene una sesión privilegiada para certificar directamente el ledger, el dashboard autenticado, las variables de Vercel, el backup ni Stripe TEST externo.

Después de la actualización reportada, los health de `barber.vorantheus.com` y `staff-barber.vorantheus.com` respondieron HTTP 200 (db connected); las páginas públicas de login y contratación devolvieron 200 y las APIs Staff sin sesión 401. El dashboard sin sesión redirigió al login (307). CI #117 y el estado de Vercel del commit integrado fueron exitosos. Esto no certifica funcionamiento autenticado de producción.

## Protección local

- Antes de referenciar las tablas de ciclo avanzado de SaaS, verificar que existen y que ambos triggers de exclusión de autoridad de cobro estén activos.
- Si faltan, conservar catálogo, suscripciones y facturas históricas; devolver `schemaReady=false` y campos de propiedad/reembolso desconocidos (`null`), no valores ficticios.
- Mostrar aviso en Staff y deshabilitar controles de facturación avanzada, planes y emisión de facturas. Las operaciones Staff de facturación y extensión de prueba son bloqueadas en servidor. Los pagos de citas se mantienen independientes.
- La comprobación es deliberadamente acotada a las relaciones y triggers relevantes; no certifica todo el esquema, ni oculta otros errores de BD. No cambia variables ni habilita Stripe.
- Pruebas PostgreSQL en tres estados: 0045, 0048, 0049. La CI comprueba tanto el esquema anterior como el actual en una BD local desechable.

## Gate operativo obligatorio antes de integrar

1. Ejecutar `docs/SQL_F02_13_PRODUCTION_PREFLIGHT.sql` sobre el proyecto correcto, sin escrituras.
2. Verificar respaldo recuperable previo, variables de Vercel y banderas de módulos apagadas.
3. Revisar compatibilidad de esquema antes/después de cada migración; probar upgrades sobre una copia aislada.
4. Aplicar migraciones autorizadas antes del despliegue que las requiera, verificar su ledger, RLS, permisos y restricciones, y solo entonces aprobar la integración. Evitar cambios incompatibles en la misma ventana (expandir, desplegar, retirar campo antiguo en otro lanzamiento).
5. Post-deploy: verificar CI, health, MFA y dashboard con cuenta autorizada, más operaciones de lectura por rol.
6. Si falta alguna evidencia, no declarar certificación comercial. Mantener Stripe Billing desactivado hasta validar TEST externo y recibir aprobación separada.

El gate operativo no es un bloqueo automático sobre Vercel/Supabase; CI valida esquemas de prueba, no accede a producción. Los futuros cambios de esquema deben seguir el procedimiento. No se publicaron ni desplegaron cambios F02.13/F02.14.

## Resultado local de F02.14

- PostgreSQL 16.16: prueba de transición aprobada en 0045, 0048 y 0049, conservando los registros históricos y rechazando mutaciones con esquema incompleto.
- Regresión seleccionada: 14/14 pruebas en siete archivos, incluidas exclusión de autoridad, gates de Stripe, facturación manual, auditoría de entorno y health.
- ESLint de archivos modificados y TypeScript aprobados; build Next.js 15.5.31 exitoso, 96/96 páginas.
- Chromium: 2/2 pruebas autenticadas con MFA, una en la BD 0045 y una en la BD 0049. Staff responde 200 en ambas; en 0045 muestra aviso, el PATCH de facturación responde 503, y en 0049 no se muestra el aviso.
- CI remoto nuevo y validación autenticada real pendientes. Todos los fixtures fueron locales y ficticios.
