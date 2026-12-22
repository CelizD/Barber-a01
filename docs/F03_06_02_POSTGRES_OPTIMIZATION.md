# F03.06.02 — Optimización de consultas PostgreSQL e índices

Base local: F03.06.01 (434b398), sobre main 74ecfe3. Fecha: 2026-12-22.
Alcance exclusivamente local. No ejecutar migraciones ni pruebas contra
Supabase, no cambiar Vercel, flags, pagos, RLS o proveedores.

## Cambios aprobados por evidencia

1. Disponibilidad: utilizar la expresión `tstzrange(starts_at,ends_at,'[)')`
   con intersección `&&` y el predicado literal de estados activos.
   PostgreSQL reutiliza el índice GiST de la restricción
   `appointments_no_overlap_active`, sin crear un índice redundante.
   Antes el plan usaba el índice por barber_id y filtraba intervalos en el heap.
   Se conserva tenant_id, barber_id, estados PENDING/CONFIRMED/IN_PROGRESS,
   ventanas locales con DST, exclusión de cita en reprogramación y límites
   semiabiertos. La restricción de no solapamiento no cambia.
2. CRM: migración 0053, B-tree no único
   `clients_tenant_visits_created_idx(tenant_id, visits_count DESC, created_at DESC)`.
   Coincide exactamente con GET /api/clients (limit 200); el prefijo también
   beneficia las listas propietario/recepción. No cambia el contrato de API,
   permisos, datos devueltos ni reglas de acceso. Schema Drizzle sincronizado.
3. No se incluye el cambio experimental de notificaciones de CTE materializado
   a ventana analítica: resultados no consistentes, coste de escaneo aún
   proporcional al historial. No se añaden índices especulativos a Staff.

## Prueba de escala reproducible

Sobre una base desechable PostgreSQL 16 con esquema **hasta 0052** (sin el
índice 0053), usar URI explícita loopback, nombre `barber_perf_*` y
`PERF_LOCAL_CONFIRM=DISPOSABLE_LOCAL_DATABASE pnpm perf:postgres:scale`.
No usar túneles, bases reales, proxies, ni semillas reales. No necesita seeds:
crea dos tenants ficticios separados, barbero, cliente, servicio y usuario
sintético por tenant, todo dentro de una transacción que finaliza en ROLLBACK.
El script inserta cumulativamente 1k/10k/100k clientes y citas (cada cita
genera un evento con el trigger existente), 80% de cada volumen corresponde
al tenant objetivo; 1 de cada 7 citas está activa. Genera recibos de lectura
para aproximadamente dos tercios de los eventos del objetivo.
El benchmark rechaza un esquema que ya tenga el índice 0053 para no falsear
el antes. ANALYZE previo, calentamiento de una consulta y 10 lecturas
secuenciales por caso, planes EXPLAIN ANALYZE BUFFERS. p95 nearest-rank
con 10 muestras equivale al máximo; no es un percentil poblacional estable.
Se compara identidad de citas resultantes y JSON de avisos para las variantes.
El candidato CRM se construye y elimina en cada escala dentro de la transacción.
No imprime filas, identificadores ni credenciales.

## Medición local del 22/12/2026

PostgreSQL 16.16, Node 24.24.0, consultas parametrizadas, cache caliente,
concurrencia 1. Segunda ronda comparativa en cluster desechable reutilizado
tras ROLLBACK del primer experimento; páginas muertas/caché y carga del
host pueden influir. No son tiempos de Vercel ni HTTP.

| Registros globales | Agenda antes p95 ms | Agenda rango p95 ms | CRM API antes p95 ms | CRM índice p95 ms |
|---:|---:|---:|---:|---:|
| 1,000 | 0.532 | 0.704 | 6.124 | 2.070 |
| 10,000 | 1.469 | 1.394 | 7.285 | 2.249 |
| 100,000 | 12.129 | 1.007 | 22.095 | 1.662 |

En 100k: agenda 91.7% menor p95 y 3,183 → 4 bloques compartidos tocados;
el plan pasa de filtrado amplio por barbero a un escaneo GiST condicionado
por solapamiento. CRM API 92.5% menor p95 y 3,353 → 9 bloques; se elimina
el Sort de la consulta limitada usando el nuevo índice. El índice ocupa
4,988,928 bytes (~4.76 MiB) con 100k clientes sintéticos; a 1k/10k ocupó
73,728/516,096 bytes. Tiene coste de almacenamiento y mantenimiento en INSERT
y actualizaciones de visitas/fecha; no se midió throughput de escritura
sostenido aún, que deberá medirse en F03.06.06.

La lista completa del CRM con 80k clientes siguió siendo costosa:
p95 497.649 → 467.840 ms, mediana 347.956 → 269.205 ms.
El índice no reemplaza la paginación. F03.06.03 resolverá carga inicial de
módulos, paginación estable y búsquedas completas sin truncamiento silencioso.
No se optimiza aquí la lista completa de Staff porque no se midió su
cardinalidad; priorizarla en el diseño de paginación de F03.06.03.

Notificaciones: alternativa window versus CTE, mediana en 100k:
primera ronda 97.953 → 115.208 ms; segunda ronda 150.619 → 142.048 ms,
con más bloques (4,736 → 6,728) en la segunda. No se justifica cambiar
la consulta ni sus garantías de conteo exacto/recibos persistentes.

## Migración y regresiones

- Upgrade local 52→53 aplicado correctamente; segunda ejecución omitió 0053
  por el ledger. No se cambian tablas ni datos, RLS ni restricciones.
- 13/13 pruebas focalizadas aprobadas: agenda entre días, límites exactos,
  citas canceladas/completadas, exclusión de cita, aislamiento de tenant,
  índice válido/prefijo correcto y RLS, disponibilidad de barberos
  independientes, concurrencia 12 reservas (1 éxito/11 conflictos), y
  notificaciones de diversos roles. TypeScript y ESLint focalizado aprobados.
- La migración usa CREATE INDEX transaccional no concurrente porque el
  migrador envuelve cada archivo en BEGIN/COMMIT. **Puede bloquear escrituras
  en clients** mientras se construye. Revisar tamaño, ventana de mantenimiento,
  locks, backup verificado y esquema real antes de autorizar producción;
  si el volumen lo requiere, diseñar rollout concurrente controlado separado.
  No aplicar 0053 a Supabase sin aprobación y sin resolver primero 0050–0052.
- El rollback de aplicación puede conservar el índice (es aditivo). No
  revertir cambios de esquema de seguridad previos. Pruebas E2E de navegador
  siguen sin certificar en este entorno (binario Chromium ausente en F03.06.01).

### Certificación local de regresión

Base nueva PostgreSQL 16.16: migraciones 0001–0053 y semillas ficticias
aplicadas. Regresión completa: 308 pruebas aprobadas, 0 fallidas, 1 omitida
(restauración real de respaldos requiere entorno dedicado); 73/74 archivos.
Build Next.js exitoso, 96 páginas estáticas, ESLint/TypeScript aprobados.
Pruebas y build ejecutados sobre dos bases locales independientes para no
mezclar escrituras de fixtures con generación estática. Ningún push o despliegue.
