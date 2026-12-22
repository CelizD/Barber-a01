# F03.06.06 — Pruebas de carga, concurrencia y estrés

## Objetivo y protocolo

Validar el comportamiento de Barbertheus con el build Next.js standalone y PostgreSQL real,
sin redes externas, producción, Vercel, Supabase ni credenciales de proveedores.
Esta fase agrega un ejecutor y pruebas, **sin modificar los endpoints de negocio**.
No representa un SLA ni capacidad garantizada de producción.

- Ejecutar únicamente con una base recién sembrada y desechable `barber_perf_*_load`
  sobre loopback, con `PERF_LOCAL_CONFIRM=DISPOSABLE_LOCAL_DATABASE`.
- El ejecutor crea su propia instancia HTTP standalone en un puerto local aleatorio.
  Descarta variables externas y fuerza notificaciones/pagos sandbox; rechaza
  suscripciones push, dotenv del standalone y datos de una prueba anterior.
  Confirma la conexión de la instancia a la base indicada con `pg_stat_activity`.
- Clientes HTTP en el mismo host: concurrencia cerrada, sin pausa entre operaciones.
  Mezcla 70% disponibilidad, 20% CRM con sesión owner y 10% salud. Sesión Staff
  con MFA para medición de CPU/RSS/heap/pool al inicio y fin de cada etapa.
- 25 solicitudes de calentamiento no contabilizadas; niveles 10/25/50/100
  (100/250/500/1000 solicitudes) y lote corto sostenido 25 (1500 solicitudes).
  Máximo de 100 workers y 10000 operaciones por lote.
- Latencia medida del cliente incluyendo recepción y parseo JSON; percentiles
  empíricos, no los buckets del panel. Tasa de solicitudes = muestras/tiempo.
  CPU del proceso HTTP como porcentaje medio equivalente a un núcleo, puede exceder
  100%; RSS y heap son capturas entre lotes, **no máximos continuos**.
- Reservas por HTTP: 24 intentos con teléfonos sintéticos para un horario;
  2 reservas independientes, 10 peticiones inválidas para verificar throttling.
  Se prueba el límite real de 30, sin modificar la protección ni simular IPs.
  Se comprueba en SQL que existen solo 3 citas y 3 contactos, sin duplicados.
- Contención controlada: transacción con bloqueo exclusivo de `tenants` y
  timeout local de 12 s; 16 solicitudes de disponibilidad. Verifica los cinco
  clientes del pool bloqueados, sonda 503 por espera, liberación y recuperación.
  Se terminan únicamente conexiones inactivas etiquetadas de la instancia
  local creada por el ejecutor y se verifica reconexión. No se detiene una
  base externa ni se toca ninguna conexión ajena.
- Los errores de la etapa de fallo inducido se distinguen de errores inesperados
  en la carga normal. Los resultados contienen únicamente métricas agregadas.

## Ejecución

En una base nueva con 53 migraciones y las cinco seeds de desarrollo,
con las variables locales de prueba y el build local:

```bash
pnpm build
PERF_LOCAL_CONFIRM=DISPOSABLE_LOCAL_DATABASE pnpm perf:load:local
```

El comando solo arranca el servidor local y genera tráfico contra él. Debe usarse
con una base desechable nueva para cada repetición (contiene reservas, contactos,
sesiones, intentos de acceso y registros de prueba, no se limpia automáticamente).
El JSON de resultados va por stdout y el progreso por stderr (al capturar con
redirección, invocar directamente `node --import tsx scripts/performance-load.ts`).
El script devuelve código no cero si se incumple una aserción.

## Primera ejecución local

22 de diciembre de 2026, PostgreSQL 16.16, Node 24.24.0, Linux, pool 5.
La carga se ejecutó sin builds ni regresiones en paralelo.

| Concurrencia | Solicitudes | p50 ms | p95 ms | p99 ms | req/s | 5xx / transporte | RSS final MiB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 100 | 92.1 | 143.0 | 153.2 | 112.38 | 0 / 0 | 235.08 |
| 25 | 250 | 199.9 | 346.6 | 420.5 | 127.13 | 0 / 0 | 327.71 |
| 50 | 500 | 386.3 | 571.6 | 668.8 | 137.85 | 0 / 0 | 399.08 |
| 100 | 1000 | 757.3 | 1118.4 | 1348.1 | 139.68 | 0 / 0 | 503.33 |
| 25 (lote sostenido corto) | 1500 | 167.0 | 242.6 | 296.1 | 157.27 | 0 / 0 | 565.58 |

Total: 3350 solicitudes normales válidas (200). La última etapa duró 9.54 s.
A 100 concurrentes, p95 de disponibilidad 1197.3 ms, CRM 639.4 ms,
salud 336.7 ms. El rendimiento se estabiliza en aproximadamente 140 req/s
en la rampa; la disponibilidad es la operación más lenta. CPU HTTP media
107.67–120.58% de un núcleo, sin incluir PostgreSQL ni el generador de carga.
RSS inicial 201.08 MiB; heap al final de 100 concurrentes 265.71 MiB,
después del último lote 190.82 MiB. No implica una fuga de memoria ni se
certifica ausencia de fugas por la duración limitada.

- 24 intentos al mismo horario: 1 HTTP 201 y 23 HTTP 409; p95 224.0 ms.
  2 reservas adicionales HTTP 201. SQL confirma 3 citas, 3 contactos y una
  sola cita en el horario disputado.
- Límite público: 4 peticiones inválidas HTTP 400 restantes dentro del cupo
  y 6 HTTP 429 al superar el cupo; no se crearon reservas adicionales.
- Contención: las 5 conexiones quedaron bloqueadas; sonda devolvió 503 en
  aproximadamente 5 s; 5 peticiones de disponibilidad HTTP 200 y 11 HTTP 500
  por agotamiento del pool (esperado en el fallo inducido). Liberado el bloqueo,
  salud y disponibilidad HTTP 200 (10.86 ms combinados).
- Cinco conexiones inactivas terminadas: cinco fallos internos registrados
  de forma segura; salud recuperada en 16.33 ms; pool sin cola al cierre.

La primera ejecución está en `performance/F03_06_06_INITIAL_RUN.json`.
Su campo `forcedLockMs` incluía las operaciones de verificación posteriores;
en la versión definitiva se mide desde adquisición hasta liberación del bloqueo.

## Hallazgos y acciones

1. Priorizar latencia de disponibilidad y observar colas del pool; no aumentar
   conexiones de forma indiscriminada. Un pico de 100 concurrentes superó
   p95 de 1 s. El entorno comparte CPU/DB, no simula múltiples instancias Vercel.
2. La carga normal se recupera al volver a 25 concurrentes. Memoria RSS
   crece durante la rampa; ejecutar una prueba prolongada de horas antes de
   certificar ausencia de fugas y bajo volúmenes de datos de producción simulados.
3. Bajo bloqueo extremo, el timeout existente devuelve 500 para disponibilidad
   y 503 para salud. No se cambió la lógica de respuesta ni se aumenta el pool
   sin medir límites en infraestructura real. Los fallos son acotados y
   se recuperan; evaluar clasificación 503/retry-after en una mejora posterior.
4. No se simulan pagos reales, entrega real de notificaciones, redes externas,
   varias regiones o navegadores. No se midió el overhead aislado de la
   instrumentación F03.06.05 ni disponibilidad global. Las métricas son locales.
5. F03.06.07: auditoría de seguridad y QA final; incluir límites de pruebas,
   validación de aislamiento de tenants y permisos, dependencias y readiness.

| Subfase | Estado local |
| --- | --- |
| F03.06.01 Auditoría y métricas iniciales | Realizada |
| F03.06.02 PostgreSQL e índices | Realizada |
| F03.06.03 API, caché y paginación | Realizada |
| F03.06.04 CPU y memoria | Realizada |
| F03.06.05 Monitoreo | Realizada |
| F03.06.06 Carga, concurrencia y estrés | Ejecutada localmente |
| F03.06.07 Seguridad y QA final | Pendiente |

## Repetición definitiva y verificación general

Misma configuración, base desechable nueva clonada del fixture de build,
 sin otros procesos de build/regresión ejecutando. Reporte: `performance/F03_06_06_REPEAT_RUN.json`.

| Concurrencia | Solicitudes | p95 ms | req/s | Respuestas inválidas | RSS final MiB |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 100 | 241.7 | 100.89 | 0 | 229.35 |
| 25 | 250 | 344.1 | 117.07 | 0 | 328.60 |
| 50 | 500 | 512.4 | 163.84 | 0 | 410.60 |
| 100 | 1000 | 825.5 | 170.73 | 0 | 512.35 |
| 25 | 1500 | 272.7 | 159.77 | 0 | 574.47 |

- 3350 solicitudes normales válidas de nuevo. A 100 concurrentes, las dos
  ejecuciones dieron p95 de 825.5–1118.4 ms; tasa 139.68–170.73 req/s.
- Reservas y throttling: mismos resultados que la primera ejecución.
- Bloqueo de 5 conexiones durante 5813.5 ms: salud HTTP 503;
  disponibilidad 5 HTTP 200 y 11 HTTP 500.
  Salud y disponibilidad recuperadas en 13.24 ms combinados.
- Reconexión tras finalizar 5 conexiones inactivas: sonda HTTP 200
  en 8.52 ms. Lote posterior de 100 solicitudes, 0 inválidas,
  p95 102.9 ms.
- Regresión completa: 327 pruebas aprobadas, 0 fallidas, 1 omitida
  (restauración de backups), 80 archivos aprobados. 3 pruebas nuevas.
- TypeScript, ESLint y build de 96 páginas: aprobados. Sin despliegues.
