# F03.07.04 — Monitoreo y recuperación (local)

Base: Barber-a01, commit 74a51b04d67fbdd5dcfaea12d5160b6430cafbe5, más entregables locales F03.07.02 y F03.07.03. Fecha: 22 de diciembre de 2026. No publicar ni desplegar, no activar proveedores o schedulers remotos.

## Controles implementados

- La aplicación conserva `GET /api/health` y el monitoreo de latencias/5xx existente. Staff > Observabilidad agrega una sección de continuidad con conteos y severidad, bajo el permiso existente `infrastructure:read`, no-cache y alcance de sesión. Si el esquema no permite evaluar, se muestra falta de evidencia y no se presenta un estado verde. Los conteos de continuidad no contienen IDs, cuerpos, mensajes, tokens o datos personales; no cambia los datos operativos preexistentes.
- Consulta agregada de solo lectura (una sentencia, timeout cliente de 5 s) sobre eventos críticos no resueltos, webhooks DEAD, PENDING con vencimiento >5 min, leases vencidos, revisión de pagos, refund UNCERTAIN o DISPATCHING >15 min, contratos Stripe REVIEW o creación/refund sin confirmación >15 min. No repite pagos ni modifica el estado.
- Cron: revisa nueve claves de trabajo, último estado, fracaso/parcial/ABANDONED, RUNNING >=15 min, SKIPPED. Solo las cuatro tareas declaradas en la configuración del repositorio tienen ventana esperada (diarias: 25 h; cada 30 min: 45 min). Sin evidencia es REVIEW, no prueba de fallo. Las otras tareas no se consideran programadas salvo evidencia explícita. La configuración aquí no demuestra que el scheduler real esté activo.
- Backups: evidencia COMPLETED en 24 h, restore en 7 días, último intento final FAILED, cola o ejecución de >1 h. La evidencia de catálogo no demuestra el contenido del archivo ni una restauración externa; el worker real dispone de prueba específica.
- Sonda independiente `continuity:local`: combina HTTP de salud y lectura de base por separado; valida cuerpo JSON pequeño (máx. 2048 bytes), timeout 5 s, no redirecciones. Rechaza destinos no loopback y DB no nombrada explícitamente como laboratorio. Nunca consulta API de Stripe/Vercel/Supabase. Salida JSON sin datos sensibles, código 0 OK, 1 REVIEW/WARNING, 2 CRITICAL, indisponibilidad HTTP/consulta DB o configuración inválida. No se instala como proceso periódico ni envía notificaciones reales. El monitor debe ejecutarse desde proceso independiente para ver una caída de la aplicación.
- Umbrales iniciales elegidos para laboratorio, no constituyen SLA contractual. La evaluación es una captura y puede cambiar; no convierte una falta de evidencia en certeza de fallo, ni calcula RTO/RPO reales. No se incorpora migración ni se alteran cron/proveedores.

## Reproducir

En PostgreSQL 16 local, aislado, crear una base nueva `barber_continuity_test_<sufijo>`, usar credenciales ficticias y aplicar migraciones. Mantener PAYMENTS_MODE=sandbox, NOTIFICATIONS_MODE=sandbox y deshabilitar los flags externos. Ejecutar:

```bash
pnpm db:migrate
pnpm exec vitest run tests/f03-07-04-continuity.test.ts tests/cron-jobs.integration.test.ts tests/cron-coordinator.test.ts tests/f03-06-05-health-failure.test.ts
CONTINUITY_CONFIRM=DISPOSABLE_LOCAL_DATABASE CONTINUITY_HEALTH_URL=http://127.0.0.1:3000/api/health pnpm continuity:local
```

La prueba SQL escribe defectos sintéticos dentro de una transacción y revierte; no ejecutar tests con credenciales reales. Para regresión general utilizar otra base nueva migrada y sembrada con fixtures locales.

## Runbook de respuesta y continuidad

1. Si health DOWN, comprobar proceso y DB de forma independiente; no confundir un fallo de observación con datos borrados. Pausar nuevas escrituras sensibles cuando corresponda mediante el procedimiento autorizado. Recuperar conectividad, comprobar health y operaciones por rol.
2. Si hay webhook DEAD/lease vencido, conservar entrada y revisar proveedor/conciliación de forma autorizada; la cola existente recupera leases bajo sus propias reglas, nunca iniciar un reembolso o cobro por una alerta. Reembolso ambiguo y Stripe CREATING requieren comprobación de efectos externos antes de cualquier decisión.
3. Cron RUNNING antiguo: pausar disparador, confirmar que todas las instancias terminaron, reconciliar efectos, ejecutar comando de recuperación existente con UUID exacto y confirmación explícita (F02.09). Marca ABANDONED y audita; no relanza. Reactivar solo con autorización.
4. Backup vencido/fallido: verificar almacenamiento/cifrado, estado del worker y registro; no borrar ni sobrescribir archivos. Restore drill exclusivamente en nueva base vacía y aislada, según F02.08. Validar migraciones, roles, integridad y saldos antes de cualquier recuperación real.
5. Para producción pendiente: configurar monitor externo independiente y alerta/ruta de guardia (deduplicación, escalamiento, recuperación), comprobar calendario y flags efectivos, Vercel/Supabase, almacenamiento independiente y ejercicios autorizados, medir RTO/RPO. No certificar Stripe TEST externo ni cobros reales (pendiente F03.07.03).


## Evidencias y cierre técnico local

- PostgreSQL 16.16, cuatro bases de ejecución separadas con 55 migraciones aplicadas en cada una.
- Pruebas focalizadas 13/13 más una comprobación estática de horarios/rutas: 14 casos distintos. Regresión completa Vitest 380 aprobadas, 0 fallos, 2 opt-in omitidas: Stripe TEST anteriormente aprobada (F03.07.03), backup ejecutada en esta fase con confirmación de laboratorio y resultado 1/1 aprobado. El primer intento separado de respaldo sin dicha confirmación fue rechazado correctamente y no ejecutó la restauración.
- ESLint y TypeScript aprobados; se corrigió un problema de tipado de query_timeout. Build Next.js 15.5.31, 96/96 páginas estáticas, salida 0.
- Ejercicio real sobre el build: health 200, alerta CRITICAL y salida 2 ante cron interrumpido; reconciliación real por comando autorizado a ABANDONED sin relanzar ni duplicar trabajos; salida 1 por evidencia no completa. PostgreSQL detenido: HTTP 503, monitor DOWN/UNAVAILABLE y salida 2. PostgreSQL reiniciado: HTTP 200, monitor UP/UP. Aplicación detenida: monitor DOWN/UP y salida 2, validando independencia. Acceso anónimo al endpoint Staff 401. Las alertas de backup/cron faltante se conservaron en la base del ejercicio porque no había evidencia completa, no se simula un estado verde.
- No se repitió la suite visual Playwright en esta subfase; se probó HTTP del build y consultas reales. La prueba autenticada visual del nuevo panel y la certificación de producción/monitor externo quedan pendientes. Los clips de evidencia contienen únicamente códigos agregados.
- Dictamen: F03.07.04 implementada y aprobada técnicamente en local. No hay publicación, merge, despliegue, pagos o avisos reales. No autoriza producción. El siguiente bloque acordado es F03.07.05 — pruebas integrales y cierre formal de F03, con pendientes externos explícitos.
