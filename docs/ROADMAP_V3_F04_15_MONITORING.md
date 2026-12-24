# Roadmap V3 F04.15 — Monitoreo integral (QA local)

Fecha de referencia: 23 de diciembre de 2026. Base verificada: `46da1c4972f988c34435886f4e5644a369ae6831` (main, CI #156, PR #69 integrado). Esta fase amplía F03.06.05 y el monitor de continuidad F03.07.04; no corresponde a las fases históricas de fidelización.

## Inventario y cambios

| Señal | Implementación |
| --- | --- |
| Disponibilidad | `/api/health` prueba PostgreSQL, 200/503, sin caché ni diagnóstico sensible; `continuity:local` verifica desde fuera del proceso por HTTP local. Proporción de sondas observadas, no SLA. |
| HTTP, latencia y errores | Se conserva `observeRoute`, el histograma p50/p95/p99 y el anillo local. Se instrumentan 99 operaciones estáticas, incluyendo soporte Owner/Staff, legal, facturación y respaldos/exportación. No se registran cuerpos, query strings, IP, identificadores de tenant/usuario o mensajes del proveedor. La cobertura es de handlers instrumentados, no de middleware, páginas ni streams. |
| Multinstancia | Migración 0064: histograma compartido por operación/minuto, combinación atómica de contadores y buckets, no promedios de percentiles. Opt-in `OBSERVABILITY_SHARED_ENABLED=true`, apagado por defecto; cinco minutos cerrados y evidencia explícitamente parcial. |
| PostgreSQL | Panel local: pool y espera, memoria CPU/RSS y event loop. Continuidad: estimación de conexiones cliente visibles en `pg_stat_activity` respecto de capacidad ordinaria del servidor, revisión al 80%. No mide cuota/cola del pooler Supabase. |
| Recuperación y R2 | Señales previas de backup fallido/atascado, sin evidencia en 24 h o restauración en siete días; nueva retención pendiente, último trabajo R2 completado/fallido y bytes de archivos registrados. `storage_mode` lo escribe el worker al reclamar nuevos trabajos; los históricos conservan NULL (desconocido); si el origen aún tiene esquema anterior, el worker detecta explícitamente la ausencia de la columna y conserva su flujo previo sin inferir evidencia. No se accede al bucket desde el panel. Restauraciones independientes mantienen evidencia fuera de la fuente. |
| Stripe | Conteos de eventos procesados en 24 h (facturación SaaS y pagos), último evento de facturación, dead letter, atraso, lease vencido, reembolsos/contratos ambiguos existentes. No se llama a Stripe ni se infiere conectividad/certificación. |
| Resend | Conteos 24 h de solicitudes de email aceptadas, sandbox, fallidas y campañas live aceptadas/fallidas/inciertas. Fallo de verificación por email también se registra con código fijo por proceso. Aceptación no equivale a entrega. No hay nueva llamada a proveedor real. |
| Cron | Se reutiliza `cron_job_runs` y coordinador; incluye ahora `support-sla` (sin programación añadida). Señales de fallo, degradación, vigencia y bloqueo; se conservan los cuatro horarios declarados y las funciones opt-in. |
| Seguridad | Staff `infrastructure:read`, MFA/revocación preexistentes, respuesta no-store, tabla agregada con RLS y sin privilegios de PUBLIC/anon/authenticated. Sin endpoint de ingesta público. Los eventos manuales Staff mantienen su contrato anterior y permisos de mantenimiento. |
| Incidentes | Señales de ruta (>=20 observaciones y >=5% 5xx o lentitud >=1 s), continuidad WARNING/CRITICAL, alertas de email, SLA vencido y retención. Panel + CLI de continuidad; entrega externa y cron real no autorizados. |

## Agregación y límites

- 99 etiquetas fijas × 10 ranuras = **990 filas máximas** en la tabla compartida; la ventana consultada siempre abarca los cinco minutos cerrados anteriores al reloj PostgreSQL. Una ranura antigua se reemplaza, nunca se suma a un minuto distinto ni sobrescribe una ranura nueva.
- Cada proceso puede intentar un solo lote por minuto activo, tras responder con `after()`. No hay I/O por solicitud, espera de escritura en el camino de respuesta, timers, recursos adicionales, dependencia SaaS ni limpieza periódica. Una cola local con espera causa abandono de ese lote. No se reintenta una escritura con confirmación ambigua para evitar dobles incrementos.
- Un cold start, proceso sin petición posterior, callback cancelado, error DB, reloj desalineado o lote vencido puede perder observaciones. No hay enumeración de instancias, garantía de exactitud global ni disponibilidad si la aplicación está completamente caída. La métrica compartida nunca se etiqueta como completa, incluso si hay datos. No se reconstruye tráfico perdido. La expiración de consulta es del cliente; no equivale a cancelación garantizada en el servidor.
- Al añadir una etiqueta en el futuro, crear una nueva migración que amplíe la restricción y actualizar la regresión de catálogo; no editar 0064 después de aplicarla.
- El límite de logs permanece en 30/minuto/proceso y cuenta supresión. Los datos del anillo son métricas sin información de clientes; una fila fuera de ventana puede permanecer hasta reutilizar su ranura, con almacenamiento total acotado.
- Estimación conservadora de operaciones: hasta 1,440 intentos de escritura por proceso continuamente activo/día, normalmente menos. Cada lote contiene como máximo 495 combinaciones; coste real depende de instancias, tráfico, WAL, almacenamiento, egress y cuotas. Medir antes de activar; si aumenta espera del pool o consumo, desactivar la bandera. No se modifica el plan gratuito ni se contratan add-ons.
- Los bytes R2 son únicamente archivos registrados por el worker, no inventario de bucket, manifiestos, versiones, huérfanos ni tarifa. Costes y cuotas reales de R2/Supabase/Vercel/GitHub se revisan con sus paneles y prueba QA autorizada; no se inventan importes.

## Runbook de incidentes

1. **Salud DOWN/503:** confirmar desde un monitor independiente autorizado; revisar estado del proveedor y pool sin compartir secretos. No reiniciar producción ni ejecutar SQL automáticamente. En local, detener/reiniciar exclusivamente PostgreSQL de QA y observar recuperación de la salud.
2. **5xx o p95/p99 altos:** comparar ventana, operación, conteo, RSS/CPU, espera de pool y evidencias; correlacionar con request ID generado en servidor y versión. No introducir URLs reales, cuerpos, tokens, claves o datos de clientes en logs/eventos.
3. **Conexiones >=80% / cola:** revisar consultas lentas, tráfico, número de instancias y pooler autorizado; desactivar primero agregación opt-in si agrava espera. No aumentar límites ni plan sin autorización.
4. **R2/backup/restore:** verificar si job quedó RUNNING/FAILED/RETENTION_PENDING; no borrar ni reintentar operaciones ambiguas. Usar `docs/F04_21_R2_QA_RUNBOOK.md` exclusivamente en bucket QA privado, credenciales separadas y restauración independiente. Conservar informe de evidencia fuera del origen; no escribir automáticamente restore_verified_at a la fuente. RPO/RTO sólo se certifican mediante ensayo real.
5. **Webhook/Stripe:** revisar cola, lease, eventos y conciliación; no repetir un cargo/refund incierto ni cambiar a LIVE. Utilizar TEST real únicamente tras autorización.
6. **Resend:** diferenciar sandbox, aceptación de API, fallo/ambigüedad y entrega final. No reenviar automáticamente si la entrega es incierta; revisar proveedor en QA autorizado y trazas sin destinatarios.
7. **Cron:** contrastar trabajos registrados y cadencia declarada, no asumir registro en Vercel. Para stale RUNNING, reconciliar evidencia y usar procedimiento `cron:recover` únicamente con aprobación y destino revisado. Support SLA continúa sin schedule; el worker exige secreto y flag preexistentes.
8. **Escalamiento:** Staff abre/actualiza incidente en mecanismo existente, severidad, evidencia mínima, impacto, responsable y próxima revisión. Si fuga, pérdida o cobro indebido, detener piloto (P0). No prometer SLA contractual. Salud y CLI siguen disponibles sin el dashboard sólo si sus dependencias responden. La alerta externa que funcione durante una caída completa sigue pendiente.
9. **Rollback QA:** desactivar `OBSERVABILITY_SHARED_ENABLED` y confirmar que GET Staff indica deshabilitado; los datos de telemetría existentes no se eliminan. No revertir migraciones históricas. Para despliegue/rollback productivos, preparar plan separado y obtener autorización.

## Validación local reproducible y límites de certificación

Usar Node.js 22, pnpm 12.21.0, PostgreSQL 17, bases nuevas loopback con datos sintéticos. Aplicar las migraciones hasta 0064 sólo en QA; no reutilizar conexión productiva. La suite dedicada requiere `F04_15_MONITORING_INTEGRATION=true` y `F04_15_MONITORING_CONFIRM=DISPOSABLE_LOCAL_DATABASE` en una base `barber_release_test_*`; CI crea una base independiente, prueba dos escritores, retención, RLS, errores y evidencia sin identificadores. Las pruebas generales dejan la bandera compartida desactivada. Para smoke HTTP habilitarla sólo en el servidor local, observar minutos cerrados y no asumir cobertura global.

`pnpm obs:smoke:local`, `pnpm perf:baseline`, `pnpm perf:baseline:http`, `pnpm perf:load:local` y `pnpm security:smoke:local` requieren `barber_perf_*` y `PERF_LOCAL_CONFIRM=DISPOSABLE_LOCAL_DATABASE`. `pnpm continuity:local` exige `CONTINUITY_CONFIRM=DISPOSABLE_LOCAL_DATABASE`, `barber_release_test_*` o `barber_continuity_test_*` y health local. `validate:release --integral` exige nueva base vacía `barber_release_test_*` y `RELEASE_DB_CONFIRM=DISPOSABLE_EMPTY_DB`; no usar un fixture ya migrado.

No se utiliza bucket de producción, Stripe LIVE, credenciales de proveedores ni datos reales. El workflow de R2 conserva su bloqueo literal. Vercel main y la rama de esta fase permanecen deshabilitados; no se añade schedule. Los resultados locales y el CI no certifican proveedores reales, alta disponibilidad, costes de nube, piloto o lanzamiento. La decisión de F04.16 y migraciones productivas continúa NO-GO hasta certificación separada.

### Evidencia del laboratorio — 23 de diciembre de 2026 (Tijuana)

- Node 22.24.0, pnpm 12.21.0, PostgreSQL 17.12; instalación congelada, 64 migraciones y semillas sintéticas, ESLint, TypeScript y build Next.js aprobados. Suite general: 430 aprobadas/11 condicionales omitidas en esa corrida; la segunda prueba exclusiva de monitoreo se añadió durante el ensayo. Suite dedicada PostgreSQL: 2/2 (incluye concurrencia de escritores). Infraestructura Node: 80/80. Integridad financiera y multiempresa: 6/6; integración de infraestructura, tres variantes de esquema Staff, Stripe simulado, consentimiento y restauración independiente aprobados. Auditoría de dependencias sin hallazgos altos/críticos (queda un aviso moderado de esbuild transitivo de desarrollo).
- Se detectó y corrigió una regresión de compatibilidad del worker con esquemas anteriores sin `storage_mode`; repetición de backup local y transporte R2 HTTP simulado: 2/2; repetición de recuperación completa con comprobación del nuevo modo `LOCAL`: 1/1. No se certificó Cloudflare real.
- Playwright: 29/29 sin reintentos en base nueva. La primera ejecución no pudo iniciar navegador (el ejecutable del entorno no existía); se repitió íntegramente con Chromium Headless Shell 156.0.8078.129 obtenido del paquete Debian, no con el binario descargado por Playwright (CDN inaccesible). CI empleará su navegador habitual.
- Smoke de observabilidad, baseline DB/HTTP y smoke de seguridad aprobados. El primer intento de carga fue rechazado por la protección de nombre de base; se repitió en la base desechable requerida. `validate:release --integral` se inspeccionó y se ejecutaron sus ensayos pertinentes directamente, no se afirma una ejecución del orquestador integral.
- Dos procesos Next.js reales sobre una sola DB: 12 sondas de salud (incluidas dos de arranque) agregadas en el minuto cerrado, cero errores en ese minuto; al parar PostgreSQL ambos devolvieron 503 y al arrancarlo ambos volvieron a 200. El CLI externo devolvió WARNING y salida 1 correctamente por evidencia de respaldo ausente y cron opcional en el fixture, no una falsa certificación verde.

Carga local (pool máximo 5, mezcla 70% disponibilidad, 20% CRM, 10% salud, loopback, con otras pruebas concurrentes en el laboratorio):

| Concurrencia | Solicitudes | p50 ms | p95 ms | p99 ms | Inválidas/5xx/transporte |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 100 | 117.73 | 158.73 | 172.86 | 0/0/0 |
| 25 | 250 | 333.38 | 425.48 | 489.31 | 0/0/0 |
| 50 | 500 | 572.12 | 928.08 | 1125.30 | 0/0/0 |
| 100 | 1000 | 1025.11 | 1459.43 | 1521.03 | 0/0/0 |
| 25 | 1500 | 271.57 | 361.00 | 509.38 | 0/0/0 |

3,350 solicitudes normales correctas. Carrera de 24 reservas: una 201 y 23 conflictos 409, un único registro en ese intervalo; dos reservas independientes correctas, limitación 429 comprobada. Saturación provocada de cinco conexiones: salud 503 tras ~5 s, 11 respuestas 500 bajo bloqueo deliberado, y recuperación 200 tras liberar; salud recuperada en ~26.85 ms. Reconexión de cinco clientes ociosos terminados: salud 200, alerta de latencia y cinco fallos internos tipados detectados. Carga posterior: 100/100 correctas, p95 159.39 ms. La latencia a 100 concurrentes y la degradación por saturación son riesgos de capacidad que revisar en F04.16; estas cifras no son SLO/SLA, RTO de desastre ni mediciones de la nube.

**Estado de certificación:** validación local de los cambios, no autorización productiva. CI remoto y su resultado tras integración deben verificarse por separado; alertas externas, proveedores reales, cargas cloud y costes reales continúan pendientes.
