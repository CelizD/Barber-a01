# F05.01.11 — Resiliencia local ante contención de PostgreSQL en Wallet

24 de diciembre de 2026 (Tijuana). Continuación local de F05.01.10,
sobre la rama `local/f05-01-10-wallet-guard` y sus cambios aún no publicados.
Esta subdivisión es propuesta local: el roadmap original no define .11.
No autoriza edición de producción, GitHub, Google real ni nuevos cobros.

## Hallazgo

El circuito y límites distribuidos de .10 protegen el proveedor, pero las
transacciones de admisión, liberación de permisos y limpieza podían esperar
un bloqueo de tabla/fila SQL sin límite propio (p. ej. migración, transacción
larga o mantenimiento). Esto podía ocupar conexiones aun sin contactar a
Google. El timeout de conexión del pool no limita sentencias que ya adquirieron
una conexión.

## Corrección

- Usar un wrapper transaccional para reserva de cuota, admisión de transporte,
  conclusión de permiso y limpieza. `set_config(..., true)` es local a la
  transacción: lock_timeout de 1.500 ms y statement_timeout de 4.000 ms por
  sentencia. Son límites operativos locales, no garantías de latencia integral.
  No se modifica el pool compartido, la autenticación, Apple Wallet, POS o pagos.
- Mapear los SQLSTATE de contención, cancelación, deadlock y serialización a
  una excepción sanitizada. La ruta de emisión devuelve 503, Retry-After 5,
  Cache-Control no-store; no expone proveedor, SQL, identificadores ni token.
  Mantener 429 para límites de emisión y la autorización existente.
- No reintentar automáticamente transacciones; una confirmación perdida podría
  haber cobrado cuota. Rollback de una operación bloqueada conserva contadores.
  El contador antiabuso por cuenta, reservado antes de la protección de
  emisor, puede contar la solicitud fallida; no se cambia esa semántica.
  La conclusión bloqueada no simula éxito ni libera un permiso ajeno; el
  propietario puede concluirlo mientras siga vigente, o expira según .10.
  Cron conserva comportamiento de error cerrado (sin nuevas llamadas).
- No agregar migraciones ni cambiar 0067, umbrales de cuota, circuit breaker,
  cadencia, contratos de proveedor o política de limpieza.

## QA prevista

PostgreSQL desechable, roles Data API sintéticos y proveedor simulado.
Bloqueo real de fila de emisor con segunda conexión, reserva y admisión
rechazadas, conclusión bloqueada, otro emisor independiente, recuperación
y preservación de cuotas, permisos y circuitos. Bloqueo de la segunda tabla
de limpieza y rollback de ambos DELETE. Ruta de emisión autenticada bajo
contención: 503 sin URL/job ni llamadas a Google y emisión posterior correcta.

## Fronteras

Los límites no contienen toda la ruta: espera de pool, autorización,
contadores por cuenta, cola de sincronización y latencia de red siguen
sus propios controles. No son QoS ni medición de Google. Si PostgreSQL
está totalmente indisponible no se puede garantizar respuesta en 1,5 s.
No alterar otros módulos ni simular confirmación del proveedor.
Android físico, cuenta/clase Google QA, cuotas/capacidad real, R2 y producción
siguen NO-GO; pruebas de backup/restauración pendientes si no existen las
herramientas cliente PG17. Evidencia local: [validation.txt](evidence/F05_01_11/validation.txt).
