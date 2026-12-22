# F03.06.04 — Reducción del consumo de CPU y memoria

Fecha: 2026-12-22. Base local F03.06.03, commit 6735986 (main 74ecfe3).
No se despliega ni se conecta a Supabase/Vercel ni a proveedores reales.

## Cambios aceptados

1. **Menos consultas para validar sesiones.** El camino normal de getSession
   obtiene registro, lista de revocaciones, identidad actual y estado del
   tenant en una consulta con JOINs sobre claves existentes. Permanece la
   comprobación de expiración absoluta, JTI, rol, correo, tenant, estado,
   MFA Staff, sesión de soporte, prueba de dispositivo y auditoría. No se
   cachean sesiones ni permisos. El padre de una sesión de soporte valida
   su revocación en el mismo SELECT; se conservan permisos Staff y
   expiración. El SELECT representa un único snapshot de PostgreSQL.
   Sigue existiendo una comprobación adicional de permisos para empleados
   y escritura de última actividad cuando corresponde.
2. **Portafolio bajo demanda.** Se elimina la consulta del portafolio y la
   prop de todas sus imágenes en el SSR de agenda propietario; recepción
   tampoco recibe esa prop. El panel solicita la API autenticada cuando se
   abre, con no-store, comprobación de scope, cancelación al desmontar,
   estado de carga y reintento. Mantiene filtros y operaciones de publicar,
   destacar y borrar. Imágenes no visibles usan loading=lazy y decoding=async.
   Al salir del módulo se desmonta el componente y sus referencias quedan
   disponibles para GC. El endpoint no cambia su filtro de barbería o rol.
3. **Menos sondeos duplicados.** Focus y visibilitychange pueden ocurrir
   juntos; un sondeo autenticado que ya está en curso no se aborta/reinicia
   por el segundo evento. Se mantienen intervalo de sondeo, actualización
   manual, rechazo 401/403, reinicio al reconectar y control de scope.

## Resultados reproducibles

### PostgreSQL y datos de galería

`PERF_LOCAL_CONFIRM=DISPOSABLE_LOCAL_DATABASE pnpm perf:runtime:db`
en PostgreSQL 16.16 local, BD desechable de loopback con 53 migraciones.
Fixture transaccional con rollback; una cuenta, una sesión, 30 imágenes
sintéticas de aproximadamente 100 KB de texto cada una; datos no publicados.

| Indicador | Antes | Después |
| --- | ---: | ---: |
| Consultas SQL por sesión ordinaria vigente, sin escritura de actividad | 3 | 1 |
| p50 local (50 muestras por variante) | 0.887 ms | 0.455 ms |
| p95 local | 1.234 ms | 0.983 ms |
| Fotos consultadas al abrir agenda | 30 | 0 |
| JSON de filas de fotos en carga inicial | 3,010,161 B | 0 B |

La reducción de 66.7% se refiere exclusivamente a round trips de la
validación normal de sesión, no a todas las queries del dashboard.
El tamaño es JSON representativo de las filas de la galería, no payload
HTTP/RSC comprimido ni medición de heap: evita una lectura y serialización
pesada en el camino caliente; la galería conserva su coste al abrirla.
La prueba funcional de getSession verifica un SELECT real mediante el pool
y confirma denegación de un JTI revocado incluso cuando su registro sigue activo.

### Perfil de scrypt: candidato rechazado

`pnpm perf:password:runtime` compara dos procesos Node independientes
con 12 verificaciones de una fixture; mismo scrypt N=16384, r=8, p=1,
64 bytes, mismo formato. No usa credenciales reales ni datos de aplicación.
Se probó scrypt async con dos jobs y con uno; luego se reprodujo con el
script serial independiente. Se registra tiempo real, CPU agregado y RSS
máximo del proceso. La demora del primer timer (programado a 10 ms) mide
respuesta del event loop; el monitor de histogramas no registra bien el
bloqueo síncrono donde se pierden todos los ticks, no usar su p95 para
afirmar que no hubo bloqueo.

| Indicador (ejecución serial final) | Síncrono actual | Async candidato |
| --- | ---: | ---: |
| Tiempo de 12 KDF | 528.21 ms | 626.79 ms |
| CPU agregado | 516.694 ms | 587.386 ms |
| RSS máximo | 83.21 MiB | 131.59 MiB |
| Primer timer (objetivo 10 ms) | 528.36 ms | 10.63 ms |

La alternativa async mejora el event loop pero aumentó CPU y RSS en
este entorno. Se descartó para esta fase: no se modifica hash, formato,
coste, dummy hash, mecanismos de recuperación, autenticación ni MFA.
Una prueba exploratoria de worker dedicado sugiere menor RSS que la
cola libuv, pero requiere comparar bajo el mismo runtime y certificar
el ciclo de vida en Vercel; no se incorporó al código. F03.06.06 deberá
verificar logins concurrentes, I/O y espera del pool antes de elegir una
estrategia de aislamiento de KDF. No reducir el coste criptográfico.

## Límites y próximos pasos

- No se modifican límites del pool (5 conexiones en producción por proceso,
  15 fuera de producción), timeouts, variables ni infraestructura: una
  reducción arbitraria puede aumentar la cola, y un aumento puede saturar
  PostgreSQL. Medir RSS/CPU, pool waitingCount y concurrencia real de funciones
  en F03.06.05–06. No es un SLA ni un ahorro de facturación confirmado.
- No se modifica el máximo de 120 fotos en galería ni su almacenamiento;
  sus mutaciones conservan el contrato de lista completa. El coste de
  otras lecturas iniciales del propietario/Staff no fue eliminado aquí.
- Pendiente validación visual y carga end-to-end en navegador. Trabajar
  exclusivamente con PostgreSQL de prueba y proveedores sandbox.
- Siguiente F03.06.05: errores, latencia, disponibilidad y métricas sin PII.

## Orden

| Subfase | Estado local |
| --- | --- |
| F03.06.01 Auditoría y métricas iniciales | Realizada |
| F03.06.02 PostgreSQL e índices | Realizada |
| F03.06.03 API, caché y paginación | Realizada |
| F03.06.04 CPU y memoria | Implementada |
| F03.06.05 Monitoreo | Siguiente |
| F03.06.06 Carga, concurrencia y estrés | Pendiente |
| F03.06.07 Seguridad y QA final | Pendiente |

## Regresión definitiva

- PostgreSQL 16.16, nueva base UTF-8 desechable, 53 migraciones y seeds ficticios.
- ESLint y TypeScript aprobados.
- Vitest definitivo: 316 pruebas aprobadas, cero fallidas, una omitida
  (restauración de backups requiere entorno dedicado); 76 archivos aprobados.
- El test de sesión verifica una consulta mediante spy del pool, además del
  rechazo de revocación independiente. La galería valida scope, no-store,
  aislamiento de owner/barber y rechazo a recepción/no autenticado.
- Chromium no está disponible (wrapper instalado, binario ausente); no se
  certifica validación visual.
