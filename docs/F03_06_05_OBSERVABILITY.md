# F03.06.05 — Monitoreo de errores, latencia y disponibilidad

## Alcance local

- 65 operaciones HTTP críticas instrumentadas con etiquetas estáticas de método y ruta.
  Incluye autenticación, citas/disponibilidad, clientes, caja, galería, webhooks,
  notificaciones, Staff, tareas programadas y salud. El inventario exacto está en
  `src/lib/observability/operations.ts`.
- `X-Request-Id` generado por el servidor, duración monotónica y estado HTTP;
  excepción inesperada devuelve 500 genérico, sin stack ni mensaje del proveedor.
  No altera cookies, estados ni cuerpos de respuestas manejadas por la aplicación.
- Log JSON para 5xx y operaciones de al menos 1000 ms, limitado a 30 logs/minuto
  por proceso. Se registra el número de logs suprimidos.
- Fallas internas de auditoría, proveedor de notificaciones y conexión PostgreSQL
  inactiva: códigos fijos en vez de mensajes del driver/proveedor.
- Ninguna dependencia externa, tarea periódica, migración, cambio de proveedor,
  envío de alertas o despliegue. No se enciende Stripe real.

## Métricas y panel Staff

`GET /api/admin/observability` requiere `infrastructure:read`. La respuesta
no se almacena en caché y las métricas nuevas no incluyen cuerpos, cabeceras
entrantes, IP, URLs reales, query strings, identificadores de usuarios/tenants,
tokens, contraseñas, SQL, mensajes de excepción ni metadata de eventos.
Los datos operativos preexistentes de Staff (p. ej. riesgos de suscripciones,
eventos manuales) conservan sus permisos y finalidad. Los conteos de sesiones,
bloqueos, alertas y webhooks se calculan en PostgreSQL sin depender de listas
truncadas. La carga del panel cancela solicitudes obsoletas.

- Solicitudes, 4xx, 5xx, porcentaje de 5xx, promedio y máximo.
- p50, p95, p99 aproximados mediante histograma fijo y límite superior.
- Cinco ventanas de un minuto; en un instante dado incluyen entre cuatro y
  cinco minutos de historial. Memoria acotada por el número de operaciones
  instrumentadas y los buckets; sin guardar una muestra por petición.
- Señal por operación si hay al menos 20 muestras y 5% o más de 5xx o de
  respuestas con duración >=1000 ms. Umbrales iniciales, no compromisos SLA.
- RSS, heap, CPU acumulada y media equivalente a un núcleo (puede exceder 100%),
  utilización del event loop, uptime, conexiones totales/libres/en espera/máximas.
- Última sonda de salud y proporción observada de sondas exitosas, no SLA.
- Panel Staff existente: actualización manual, estados y tabla de latencias,
  alertas de revisión y recursos.

## Disponibilidad

`GET /api/health`: conserva el contrato de respuesta; 200 si PostgreSQL
responde, 503 si no, sin exponer la causa interna. No-cache y request ID.
Sonda SELECT 1, 2 s de timeout de consulta más el timeout de adquisición
de conexiones existente (5 s). No consulta red externa ni otros proveedores.

## Validación local

Recrear una base PostgreSQL 16 desechable con nombre `barber_perf_*`,
migraciones y seeds ficticios. Configurar las variables locales y sandbox
habituales; ejecutar:

```bash
pnpm typecheck
pnpm lint
pnpm exec vitest run tests/f03-06-05-*.test.ts tests/health.test.ts
pnpm test
pnpm build
```

Con la aplicación ejecutándose en 127.0.0.1 y la base desechable,
`PERF_LOCAL_CONFIRM=DISPOSABLE_LOCAL_DATABASE pnpm obs:smoke:local`
prueba HTTP, roles, login MFA de fixture, agregación entre handlers y no-cache.
No ejecutar contra producción. Probar fallo de la sonda desconectando
solamente la base aislada de pruebas.

## Límites y siguiente paso

Telemetría en memoria por proceso; un reinicio/cold start elimina el
historial. No agrega réplicas, no persiste series históricas y no sustituye
un monitor externo que compruebe la disponibilidad incluso si toda la aplicación
está fuera de servicio. No se recopila latencia de red del cliente ni
tiempo de transmisión de streams. El panel necesita PostgreSQL para verificar
la sesión Staff; durante una caída, la salud pública y los logs son las
señales disponibles. No se mide overhead bajo carga en esta subfase.
F03.06.06 deberá medirlo y probar concurrencia, capacidad y recuperación.

| Subfase | Estado |
| --- | --- |
| F03.06.01 Auditoría y métricas iniciales | Realizada local |
| F03.06.02 PostgreSQL e índices | Realizada local |
| F03.06.03 API, caché y paginación | Realizada local |
| F03.06.04 CPU y memoria | Realizada local |
| F03.06.05 Monitoreo | Implementada local |
| F03.06.06 Carga, concurrencia y estrés | Pendiente |
| F03.06.07 Seguridad y QA final | Pendiente |

## Resultados locales (22 de diciembre de 2026)

- PostgreSQL 16.16: 53 migraciones aplicadas en una base sintética nueva.
- TypeScript y ESLint: aprobados. 96 páginas generadas en el build.
- Vitest: 324 aprobadas, 0 fallidas, 1 omitida (restauración de backups
  requiere entorno dedicado), 79 archivos aprobados. 8 pruebas nuevas.
- Smoke HTTP con build local: salud 200, disponibilidad inválida 400,
  métricas anónimas 401, Staff autenticado con MFA 200; métricas agregadas
  entre cinco operaciones observadas, sin etiqueta derivada del slug de prueba.
- Desconexión PostgreSQL local: salud 503 con `db: disconnected`, sin datos del driver.
- El panel no se certificó visualmente: Chromium no está disponible en el entorno.
