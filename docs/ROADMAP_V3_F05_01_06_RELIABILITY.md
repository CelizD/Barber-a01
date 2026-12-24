# Roadmap V3 F05.01.06 — Resiliencia, reintentos y recuperación de Google Wallet

Fecha: 24 de diciembre de 2026, Tijuana. Base local/remota `main`:
`2a6d205b8b6b7b850d421251f99f697cad091e5f`, [CI #158](https://github.com/CelizD/Barber-a01/actions/runs/51502761728) aprobado para el commit base. Se conservan F05.01.01–05 y sus evidencias. No AGENTS.md aplicable. El Roadmap V3 define F05.01 a alto nivel; se define esta subfase como el pendiente local de confiabilidad y recuperación posterior a [F05.01.05](ROADMAP_V3_F05_01_05_REVOCATION.md), no como certificación real de Android.

## Hallazgos reproducidos

- Un resultado remoto exitoso con una revisión concurrente pendiente retornaba
  `synced:1` aunque la obligación seguía PENDING.
- Cuando el transporte había empezado pero fallaba la confirmación de base de datos,
  el código de recuperación reiniciaba intentos a cero y el siguiente intento era
  inmediato. La prueba de rollback inducido observó attempts=0 en vez de 1.
- El cron clasificaba los reintentos sin fallos terminales como SUCCEEDED.
- El límite de cinco segundos era por solicitud, no por secuencia OAuth/PATCH/POST/
  GET, con posibilidad de superar el presupuesto de la invocación.
- Staff conocía las ejecuciones del cron pero no los estados de la cola Wallet.

## Cambios

1. Contabilizar como sincronizada únicamente una confirmación cuyo estado durable
   es SYNCED. Una revisión nueva pendiente se contabiliza como retried.
2. En recuperación de una escritura de efecto incierto, conservar intentos consumidos
   y aplicar backoff exponencial acotado (1, 2, 4, 8, 16, 32, 64 y 128 minutos en
   intentos 1–8 para la misma revisión); FAILED al octavo. No eliminar la obligación
   ni relajar reglas de revocación. Una revisión nueva legítima conserva su propio
   presupuesto, y una concesión de otro worker no se rompe. La incertidumbre
   invalida la revisión para que no se entregue un enlace anterior.
3. Deadline común de transporte de 12 segundos por sincronización, más el límite
   de cinco segundos por solicitud. Si vence no se inicia otro contacto. La señal
   abarca OAuth, escritura, lectura y cuerpos mediante fetch. No se cambia la
   cadencia ni el máximo de tres obligaciones por ejecución.
4. El coordinador existente reconoce un resultado explícitamente degradado. El
   cron Wallet lo devuelve si existen revisiones/reintentos por conciliar; el
   registro durable usa DEGRADED, y una ejecución posterior exitosa SUCCEEDED.
   Las rutas directas y de recordatorios conservan coordinación, autorización y flags.
5. Staff > Monitoreo y Churn > Continuidad operativa reutiliza la consulta existente
   para agregar seis conteos globales y señales: trabajos vencidos, retrasados
   más de 45 minutos desde su fecha de intento, FAILED, leases expirados, revocaciones
   pendientes y fallidas. Una revocación FAILED genera CRITICAL; otros fallos,
   retrasos o leases expirados WARNING. Los umbrales son operativos locales, no SLA.
   Los conteos incluyen todos los emisores/clases y revisiones históricas que deben
   reconciliarse; una revisión diaria vencida puede aparecer en el conteo. No son
   disponibilidad real de Google; valor UNKNOWN. No hay IDs, balances, errores
   individuales, PII, tokens o credenciales en esa evidencia. Permanece la política
   Staff infrastructure:read/MFA y respuesta private,no-store.
6. No se crea otro módulo, cron, proveedor, tabla ni migración: se reutilizan
   0032, 0065, 0066 y observabilidad F04.15. Sin cambios de precios o ledger.

## Procedimiento de recuperación

- Ante NETWORK/429/5xx, observar backoff, cola y último cron. No lanzar repetidamente
  el cron ni resetear intentos para ocultar errores.
- Ante FAILED/permiso inválido, pausar disparadores si procede y verificar que
  no hay worker ni operación remota en vuelo. Revisar causa, configuración del
  emisor/clase y evidencia remota **sólo en cuenta QA autorizada**. Mantener
  tombstones y no re-vincular tarjetas antiguas. Si el emisor/clase no coincide
  con los actuales, se necesita reconciliación separada; no cambiar las columnas
  para simular éxito.
- Reencolado manual: operador DB autorizado, estado FAILED, sin lease, un ID exacto
  y revisión esperada, razón de fallo inspeccionada, cambio auditado con autorización
  y registro operativo del incidente. Revalidar las condiciones dentro de la misma
  transacción y abortar si la fila no coincide. No hay endpoint público ni botón
  Staff de escritura; no se autoriza SQL de producción. La prueba desechable
  ejecutó el UPDATE condicionado por ID, estado, lease, revisión y categoría
  REMOTE_WRITE_UNCERTAIN; rechazó revisión anterior y repetición y reconcilió
  INACTIVE/0 manteniendo metadata. No se modifica el esquema ni se añade
  una vía de recuperación automática de fallos permanentes.
- Si la base está caída durante la confirmación y durante la propia recuperación,
  puede quedar un lease pendiente; se recuperará conforme al mecanismo existente,
  con nueva revisión eventual y alertas. No afirmar exactly-once remoto ni que
  un timeout garantiza que Google no realizó una escritura. El límite de ocho
  es por ciclo/revisión del mecanismo normal, no un límite vitalicio de llamadas:
  cambios legítimos, reemisión/verificador, recuperación de lease o acción del
  operador pueden crear otro ciclo.
- Con tres obligaciones por ejecución, presupuesto nominal de transporte hasta
  36 s (sin sumar SQL, CPU y otras tareas del cron compuesto). Cadencia versionada
  cada 30 minutos: 48 invocaciones/día y máximo nominal de 144 obligaciones/día
  desde ruta directa, suponiendo todas ejecutadas y tres elegibles por vez.
  No equivale a throughput/presupuesto acreditado; tombstones y revisiones diarias
  compiten por capacidad. Medir latencia, backlog, consultas, pool, scheduler
  compartido y costes antes de autorizar. La agregación usa una consulta de sólo
  lectura con timeout de cliente existente y un barrido adicional de la cola;
  medir su costo con volumen real QA. No activar Vercel ni tocar Supabase.

## Validación específica

- PostgreSQL desechable, clave RSA sintética y transporte simulado.
- 26/28 antes de corrección; dos regresiones nuevas fallidas (contador y retry).
- 30/30 Wallet después de correcciones: ocho confirmaciones perdidas simuladas con
  rollback real, estado terminal, alerta agregada sin identificadores, recuperación
  optimista con la misma revocación, deadline común sin llamadas nuevas, cron real
  autenticado con 429 simulado DEGRADED y recovery SUCCEEDED.
- Playwright amplía el caso Staff existente para exigir evidencia Wallet y permiso
  correcto. Los resultados integrales se registran en
  [validation.txt](evidence/F05_01_06/validation.txt).

NO-GO para Google real, Android físico, rotación de emisor/clase, SLA, certificación
de volumen y producción; no publicar ni pasar a F05.01.07 automáticamente.

## Decisión

**F05.01.06 cerrada en su alcance local.** 30/30 Wallet, 467 Vitest aprobadas,
12 condicionales aprobadas por separado, 80/80 Node, 66/66 migraciones,
30/30 Playwright sin reintentos, ensayo de 500 obligaciones sintéticas,
lint, typecheck, build, instalación congelada y auditoría alta/crítica aprobados.
Permanece una vulnerabilidad moderada preexistente. No publicación ni activación
de proveedor real, no inicio de F05.01.07.
