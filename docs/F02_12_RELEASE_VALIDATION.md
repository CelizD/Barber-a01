# F02.12 — Validación integral y preparación para producción

## Dictamen: NO-GO para producción
La compilación y pruebas aisladas no demuestran el funcionamiento del sistema contra PostgreSQL o Stripe. No publicar migraciones, activar cobros ni aceptar clientes de pago hasta aprobar los criterios de esta fase. El código y los commits anteriores permanecen locales.

## Evidencia de la revisión local
**Nota:** Este apartado registra F02.12 original. La certificación posterior F02.12.01 está en [F02_12_01_LOCAL_CERTIFICATION.md](F02_12_01_LOCAL_CERTIFICATION.md), con PostgreSQL, E2E y recuperación reales aprobados.
- Manifest de 49 migraciones numeradas sin huecos; no equivale a ejecución SQL. Los cuatro incrementos 0046–0049 se encuentran en esta cadena.
- Se ejecutaron 45 pruebas offline existentes, siete simulaciones del servicio Stripe y cuatro pruebas de autorización de facturación. Se cubren contratación, consentimiento, retorno de Checkout perdido, deduplicación, pago rechazado y posterior confirmado, importe/cliente incorrecto, cancelación sin reactivación tardía, reembolso repetido, sesión multiempresa, impersonación, CSRF y rol Staff. Las simulaciones emplean respuestas Stripe y un cliente de base de datos falsos, no verifican la sintaxis, restricciones o concurrencia de PostgreSQL.
- Se corrigieron errores de lint por tipos any de Stripe y una dependencia de efecto React de soporte. Se usa importación específica de decodeJwt para evitar transportar módulos JOSE que no utiliza la política de middleware.
- Recuperación: si el request de creación de Checkout fue aceptado pero la confirmación local se perdió, el evento firmado de Checkout terminado puede vincular la reserva CREATING tras verificar el contrato exacto contra Stripe. No se crea un segundo Checkout. Si ninguna sesión se completó, la reserva sigue bloqueada y se requiere revisión del proveedor; no se habilita un reenvío automático.
- Compilación Next.js de producción realizada sin servicios reales (96 páginas estáticas generadas por Next, más rutas dinámicas). Validación HTTP offline: consultar informe de ejecución. Chromium no disponible en el entorno actual: el lanzador existe pero falta el binario real.
- PostgreSQL no existe como servicio local en este entorno: conexión a 127.0.0.1:5432 devuelve ECONNREFUSED. No se ejecutaron las migraciones ni las pruebas integrales SQL, de backups reales o Playwright E2E. No se ha contactado Stripe ni usado credenciales externas.

## Comandos reproducibles
Usar un checkout limpio con dependencias instaladas (pnpm install --frozen-lockfile), sin archivos .env distintos de .env.example. El ejecutor genera secretos ficticios, configura sandbox y desactiva Stripe y backups reales fuera de la prueba específica.

- pnpm validate:release --offline
  Comprueba lint, TypeScript, tests aislados (incluidas simulaciones), build y smoke HTTP de landing/login; health debe devolver 503 porque la BD está deshabilitada. No prueba la interfaz en un navegador.
- Para además probar Chromium offline: RELEASE_OFFLINE_BROWSER=true pnpm validate:release --offline
  Instalar antes Chromium de Playwright; opcionalmente proporcionar PLAYWRIGHT_CHROMIUM_EXECUTABLE con un binario real.
- Para prueba integral: crear una BD local PostgreSQL 16 VACÍA con nombre barber_release_test_<sufijo>. Instalar pg_dump, pg_restore, y Chromium de Playwright. El usuario de BD de prueba requiere permisos de migración y CREATEDB para el simulacro de recuperación. Nunca proporcionar credenciales de Supabase o producción. En una terminal Bash:
  DATABASE_URL=postgresql://usuario:password@127.0.0.1:5432/barber_release_test_fixture RELEASE_DB_CONFIRM=DISPOSABLE_EMPTY_DB pnpm validate:release --integral
  En PowerShell establecer las mismas variables mediante $env:DATABASE_URL y $env:RELEASE_DB_CONFIRM antes de ejecutar.
  El ejecutor rechaza hosts remotos, nombres no reservados, parámetros de conexión y bases no vacías; usa DIRECT_URL idéntico a DATABASE_URL en hijos. Aplica todas las migraciones, coteja su registro exacto, las ejecuta nuevamente verificando idempotencia, carga seeds ficticios, ejecuta toda la suite, build, restauración real en bases desechables y Playwright. No borra la BD de prueba principal; crear otra vacía para otra ejecución. La prueba de restauración crea/elimina únicamente sus bases con nombre aleatorio.
- Stripe E2E: seguir F02_11_STRIPE_BILLING_TEST.md usando exclusivamente barber_billing_test_<sufijo>, una cuenta Stripe TEST independiente y tarjetas ficticias. El runner integral deshabilita la pasarela para impedir cargos; no reemplaza esta prueba.

## Criterios de liberación obligatorios
1. PostgreSQL 16 y migraciones 0001–0049 desde vacío; repetir y comprobar que no duplica ni altera registros. Ensayar actualización de una copia anonimizada de main y revisar RLS, índices, constraints, compatibilidad con el pooler y rollback/restauración. Verificar roles de PostgreSQL y permisos Supabase.
2. CI completo verde (lint/typecheck/test/build/test:e2e). Ensayos de contratación, agenda, caja, sedes, clientes y aislamiento entre empresas; verificar que no se accede a un recurso ajeno ni se muta mediante impersonación.
3. Stripe TEST: contrato, final de prueba, renovación, impago, reintento gestionado por Stripe, pago recuperado, rechazo de firma, eventos duplicados o desordenados, timeout, recuperación de Checkout, cancelación y reembolso. Conciliar totales y referencias con el proveedor.
4. Verificar que solo hay un motor de cobro por suscripción, y que el estado de acceso no se deriva de un retorno del navegador. Diseñar transición live, suspensión y actualización de tarjeta de propietarios suspendidos. No activar el piloto F02.11 en producción (está intencionalmente bloqueado).
5. Ejecutar pruebas de carga existentes F02.07 y definir presupuestos de latencia, saturación de pool, p95/p99 y límites de Vercel; medir con datos sintéticos representativos y tráfico concurrente. La compilación o la prueba HTTP local no son un benchmark de carga.
6. Probar backup cifrado y recuperación independiente; definir RPO/RTO, retención, almacenamiento externo y alerta por fallo. Revisar cron autorizados, monitorización, logs sanitizados y runbooks.
7. Configurar Stripe, dominios, CSP, Cloudflare, secrets y flags de despliegue solamente tras autorización expresa. Revisar dependencias y vulnerabilidades en CI con acceso a registries; no confundir lint con auditoría de seguridad.
8. Preparar condiciones comerciales, privacidad, facturación mexicana mediante PAC, impuestos, timbrado y cancelaciones. El formulario fiscal no genera CFDI. Preparar soporte, piloto interno y despliegue escalonado con capacidad de detenerlo.

## Estrategia de publicación futura
Subir la rama solo por solicitud expresa. Abrir PR, esperar CI completo, revisar la migración y rollback. En staging migrar primero con disparadores pausados; ejecutar smoke y piloto Stripe TEST. Mantener facturación live y workers nuevos apagados hasta autorización y aprobación formal. Realizar respaldo verificado antes de producción. Si un criterio falla, cancelar el lanzamiento y corregirlo antes de desplegar.
