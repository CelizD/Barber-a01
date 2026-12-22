# F03.06.01 — Auditoría y línea base de rendimiento

Base: main 74ecfe3801ca0ed1b31e08cc8807db66782ea637 (PR #63).
Alcance: diagnóstico local y herramientas de medición; no modificar comportamiento
de producción, dependencias, índices, políticas de acceso, proveedores ni esquema.

## Inventario inicial

590 archivos versionados en la base, 140 handlers de API (archivos route.ts),
52 migraciones y 84 archivos dentro de tests/ (incluye auxiliares).
Monolito modular Next.js 15.5.31 / PostgreSQL 16 / Drizzle 0.44.7.
El tamaño de un archivo o el número de endpoints no mide latencia.

## Hallazgos y priorización

| Prioridad | Evidencia en código | Hipótesis por verificar | Próxima fase |
| --- | --- | --- | --- |
| Alta | src/app/dashboard/owner/page.tsx: Promise.all con 22 operaciones de módulos, tras las dos lecturas de suscripción/uso | El primer render obtiene datos de módulos no abiertos; aumenta cola del pool y tamaño RSC | 02/03 |
| Alta | La misma página consulta todo clients del tenant sin límite, ordenado por visitsCount | Filas, tamaño de respuesta y ordenación crecen con CRM | 02/03 |
| Alta | src/app/dashboard/admin/page.tsx: lista tenants sin límite; service.ts limita usuarios a 100 | Necesidad de paginación por cursor con búsqueda completa y permisos, sin perder historial | 02/03 |
| Alta | src/lib/notifications/dashboard.ts: CTE MATERIALIZED sobre todo historial elegible, conteo exacto y orden, aunque la página devuelve 40 | Un sondeo frecuente reevalúa historial y recibos; medir con volumen antes de alterar exactitud | 02/03 |
| Alta | src/db/index.ts: pool de 5 conexiones en producción por proceso, 15 fuera de producción; timeout de conexión de 5 s | Saturación combinada de funciones Vercel y consultas concurrentes; medir espera y número total de conexiones | 02/04 |
| Media | src/modules/portfolio/service.ts: máximo 120 imágenes, acepta data URL de hasta 1.5 M de caracteres | Payload excesivo si muchas fotos están embebidas; dimensionar antes de migrar objetos | 03/04 |
| Media | src/components/dashboard/DashboardShell.tsx, LiveNotificationsBell.tsx y SupportActivityBell.tsx: sesión cada 30 s, campanas cada 10 s | Coste recurrente por sesión visible; 100 sesiones a una campana equivalen a 10 solicitudes/s nominales, más 3.33/s de sesión y posibles canales adicionales | 03/06 |
| Media | src/lib/auth/password.ts: scryptSync en hash y verificación | Bloqueo del event loop bajo logins simultáneos; medir, no reducir coste criptográfico | 04 |
| Media | /api/health solo ejecuta SELECT 1 | No hay métricas de readiness de esquema, latencia ni salud de los proveedores | 05 y F03.07 |

No son vulnerabilidades ni cuellos de botella confirmados a escala: son
hipótesis derivadas de rutas reales. F02.07 ya optimizó disponibilidad y
agregaciones Staff, F03.02 hizo lazy loading de componentes visuales: no
duplicar esas mejoras ni confundir lazy loading UI con carga de datos en servidor.
Preservar RLS, permisos, aislamiento, lectura exacta, validación de sesiones,
idempotencia y transacciones de caja/agenda en todas las optimizaciones.

## Medición reproducible

1. Usar PostgreSQL 16 desechable, base dedicada `barber_perf_*` y URL con IP
   literal loopback. No usar túneles o proxies hacia una base real. Semillas
   exclusivamente ficticias; no ejecutar seeds contra Supabase.
2. Preparar migraciones 0001–0052 y los seeds locales; aislar proveedores en
   sandbox. No utilizar credenciales de Vercel, Stripe, Wallet o correo reales.
3. Ejecutar `PERF_LOCAL_CONFIRM=DISPOSABLE_LOCAL_DATABASE pnpm perf:baseline`.
   Es una transacción READ ONLY con timeout de 5 s; realiza un calentamiento y
   20 lecturas secuenciales por caso. Reporta p50/p95/máximo (nearest rank),
   filas, bytes JSON serializados (no bytes de red), nodos y tiempos de
   EXPLAIN ANALYZE/BUFFERS, sin registrar filas, IDs ni credenciales.
   Son consultas representativas de las rutas y deben mantenerse sincronizadas
   con el código al cambiar las consultas en F03.06.02.
4. Ejecutar el build y `pnpm exec playwright test tests/e2e/integrated-panels.spec.ts`.
   La suite existente verifica cinco roles y disponibilidad pública con 24
   lecturas a concurrencia 6, además de medir HTML y recursos de cada dashboard.
   El entorno Playwright debe estar en loopback con una BD de prueba.
5. Repetir en el mismo hardware/configuración con un conjunto sintético más
   grande y comparable; registrar versión, tamaño, caché, concurrencia y errores.

## Roadmap de aceptación (metas propuestas, no SLA)

- 02: EXPLAIN ANALYZE y comparación de p95 con conjuntos de 1k/10k/100k registros,
  cardinalidad realista por tenant, índices justificados y coste de escritura.
- 03: medir p50/p95/p99, payload y requests por navegación de cada rol. Paginación
  con orden estable, filtros de tenant y permisos; evitar cachear sesiones,
  disponibilidad, PII y datos financieros sin un diseño de invalidación seguro.
- 04: medir RSS, heap, CPU, event-loop lag y conexiones/espera; comparar
  resultados en el mismo perfil; evitar reducir coste de hash de contraseña.
- 05: logs estructurados sin PII, latencia/errores, trazas y disponibilidad;
  alertas con umbrales basados en evidencia. No contratar servicios.
- 06: perfiles de concurrencia progresiva de 5/20/50 usuarios virtuales en sandbox,
  fixture sintético separado y presupuesto de pruebas; no enviar pagos/avisos reales.
- 07: regresión completa, pruebas negativas de acceso multiempresa y seguridad,
  métricas finales comparables y revisión de riesgos restantes.

No se establece SLA hasta obtener distribución representativa, red remota,
volumen realista, capacidad de infraestructura e información de costes.

## Resultados locales registrados — 2026-12-22

Entorno: Linux x86_64; Node 24.24.0 (CI usa Node 22); pnpm 11.25.0
(lockfile congelado, versión declarada 12.21.0); Next.js 15.5.31;
PostgreSQL 16.16 temporal con conexión loopback. Se aplicaron 52 migraciones
y datos ficticios. Dos clusters locales independientes: SQL y HTTP sobre
semillas equivalentes; no se utilizaron datos ni variables reales.

### SQL: 20 lecturas secuenciales por caso, un calentamiento

Fixture: 2 tenants, 3 clientes y 6 citas del tenant de referencia,
6 eventos de dashboard en total. Caché caliente, sin tráfico comercial.
Tiempo de pared cliente SQL (ms), no latencia HTTP.

| Consulta | p50 | p95 | Máximo | Filas | JSON bytes | Execution Time EXPLAIN | Bloques hit/read |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| CRM propietario | 0.418 | 0.812 | 0.965 | 3 | 1362 | 0.015 ms | 2/0 |
| Tenants Staff | 0.200 | 0.357 | 0.443 | 2 | 1043 | 0.008 ms | 1/0 |
| Notificaciones propietario | 0.585 | 0.828 | 1.146 | 1 | 1061 | 0.134 ms | 15/0 |

Nodos superiores respectivos: Sort, Sort y Subquery Scan. Estos resultados
son un punto de referencia pequeño; no demuestran que se necesiten índices
nuevos ni que una exploración secuencial sea incorrecta. La primera tarea
de F03.06.02 será elevar cardinalidad y analizar planes completos.

### HTTP: build local, 24 lecturas por caso (4 lotes de 6)

Repetir con `PERF_LOCAL_CONFIRM=DISPOSABLE_LOCAL_DATABASE pnpm perf:baseline:http`
después de iniciar exclusivamente la aplicación local con la misma base ficticia.
El comando restringe APP_URL a 127.0.0.1 por HTTP, no sigue redirecciones ni
acepta rutas arbitrarias; no modifica datos ni muestra respuestas.

| Ruta | p50 | p95 | Máximo | Errores | Cuerpo máximo |
| --- | ---: | ---: | ---: | ---: | ---: |
| Health | 23.647 ms | 40.359 ms | 41.552 ms | 0/24 | 101 bytes |
| Disponibilidad pública | 51.929 ms | 81.082 ms | 83.105 ms | 0/24 | 1984 bytes |

Se verificaron las claves públicas de los slots. No se incluyen transferencia
de JS de navegador, latencia de internet, carga prolongada ni proveedores.
RSS del proceso Next al terminar: 330280 KiB (~322.5 MiB); CPU acumulada
reportada: 3 s. No son métricas de heap, funciones Vercel o fuga de memoria.
La prueba PostgreSQL de concurrencia F02.07 obtuvo 1 éxito y 11 conflictos
en 12 reservas simultáneas (222 ms), con rollback de CRM de perdedores.

### Build

Compilación completa: 92.673 s de tiempo de pared; 96 páginas estáticas.
First Load JS según resumen de Next.js (no transferencia medida en navegador):

| Ruta | First Load JS |
| --- | ---: |
| Propietario | 161 kB |
| Recepción | 160 kB |
| Staff | 155 kB |
| Cliente | 133 kB |
| Barbero | 127 kB |
| Reserva pública | 126 kB |
| Común | 103 kB |

ESLint y TypeScript aprobados; 9/9 pruebas focalizadas (2 de herramientas y
7 de integración de concurrencia/avisos). La E2E integrada de Chromium
se intentó: 2 pruebas bloqueadas antes de ejecución por falta del binario
/usr/lib/chromium/chromium. No afirmar aprobación visual ni métricas
autenticadas de navegador. El benchmark HTTP directo es un control
alternativo de los endpoints públicos, no sustituye E2E.

No se cambió el código de aplicación, SQL de migraciones, proveedores,
credenciales, producción o configuración de despliegue. El entorno temporal
y sus datos no forman parte del commit.

## Orden acordado después de F03.06

F03.07 protección de migraciones y despliegues; F03.08 blindaje de seguridad
y prevención de cuentas demo; F03.09 soporte y notificaciones en tiempo real;
F03.10 certificación PWA, Android, iOS y Safari; F03.11 certificación de
integraciones externas; F03.12 facturación electrónica CFDI 4.0; F03.13
certificación comercial integral. No iniciar un despliegue por completar
una subfase. El estado de migraciones de Supabase permanece sin verificar.

Regresión general posterior: Vitest 306 aprobadas, 0 fallidas y 1 omitida
(restauración real de backup requiere configuración dedicada); 72 archivos
aprobados de 73, duración 83.35 s. La repetición de concurrencia obtuvo 88 ms
para 12 reservas con el mismo resultado de integridad; la variabilidad
local refuerza que ninguna muestra aislada es un SLA.
