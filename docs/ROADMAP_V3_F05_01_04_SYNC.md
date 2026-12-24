# Roadmap V3 F05.01.04 — Sincronización local de puntos y estado de Google Wallet

Fecha: 24 de diciembre de 2026, Tijuana. Base `main` local y remota: `2a6d205b8b6b7b850d421251f99f697cad091e5f`; [CI #158](https://github.com/CelizD/Barber-a01/actions/runs/51502761728) aprobado para esa base, no para el trabajo local. F05.01.01–F05.01.03 se preservan, incluyendo [emisión](ROADMAP_V3_F05_01_03_ISSUANCE.md). No se encontró AGENTS.md. El roadmap publicado define F05.01 a alto nivel; se concreta F05.01.04 como sincronización local de saldo y elegibilidad, sin certificar dispositivos, revocación integral ni proveedor externo.

## Hallazgos reproducidos

| ID | Problema | Evidencia anterior a la corrección |
| --- | --- | --- |
| W06 | Vencimiento de puntos o fin de derecho esperado sólo en la revisión diaria | El nuevo caso comprueba el siguiente intento contra el vencimiento del lote: false donde debía ser true. |
| W07 | El worker no considera el entitlement Wallet y una modificación de plan no invalida la revisión remota | Al asignar un plan sin Wallet, la fila conservaba SYNCED en lugar de PENDING. |
| W08 | Una modificación del miembro durante envío puede no incrementar la revisión (sin movimiento en el ledger o eliminación de tarjeta) | Se añade verificación del snapshot después de I/O y caso de desactivación de usuario durante creación. |

En la primera ejecución con 64 migraciones: 16 anteriores aprobadas, 2 nuevas fallidas (W06/W07). Los mecanismos existentes de movimientos, recuperación de leases y deduplicación se reutilizan.

## Cambios

- `src/modules/loyalty/google-wallet.ts`: leer saldo disponible con `loyalty_available_balance` y elegibilidad real con `loyalty_feature_enabled` y la vista de miembros verificados. Si el miembro no es elegible, el objeto deseado es INACTIVE con saldo cero, QR INACTIVE y sin nombre de negocio. Esto sólo cambia el pase, no el ledger. Si vuelve a ser elegible, se actualiza el mismo ID.
- Usar la fecha más temprana entre revisión periódica, vencimiento futuro de lote, fin de periodo de suscripción y fin de trial; se mantiene la verificación temprana de efectos remotos inciertos. El proceso usa hora del servidor PostgreSQL y no genera movimientos contables para simular una caducidad.
- Leer una segunda vez el estado después de una escritura confirmada; si cambió sin revisión de trigger, incrementar la revisión y dejar pendiente. Seguir usando el lease y advisory lock existentes; ningún bloqueo de fila durante I/O. La verificación de entrega de F05.01.03 se conserva.
- Nueva migración local `0065_google_wallet_entitlement_sync.sql`: índice parcial por tenant para tarjetas con obligación vigente, triggers de reencolado ante cambio de estado/plan/nombre del tenant, flags Wallet del plan efectivo, ciclo/estado/fechas de suscripción y programa activo. Cambios irrelevantes no reencolan; los cambios se revierten con la transacción. No alteran migraciones históricas, precios ni movimientos; no se reescriben filas históricas. Los límites de intentos y tamaño del lote permanecen. Un cambio real inicia una obligación nueva, como el trigger de puntos existente.
- Funciones SQL sin acceso PUBLIC/anon/authenticated; tabla y RLS originales intactas. Confirmar roles del servidor real y coste de DDL antes de cualquier aplicación autorizada. No ejecutar en Supabase productivo.

## Pruebas de aceptación

Reutilizando `tests/google-wallet-sync.test.ts`, PostgreSQL real desechable y el doble estricto de fetch (sólo OAuth/Wallet sintéticos, ninguna salida real):

1. Dos tenants con tarjetas separadas; bono idempotente (50), canje idempotente (30), reversión sintética (23), crédito con vencimiento (32), vencimiento por reloj y posterior registro idempotente de EXPIRE (23). No cambia otro tenant ni se crea otro objeto al actualizar.
2. Quitar/restaurar derecho de plan, suscripción, programa y suspender/reactivar tenant; verificar saldo cero y QR inactivo, restauración del saldo contable original y mismo ID, deadline de periodo y ausencia de churn por flag no Wallet.
3. Desactivar al usuario en la ventana de escritura: la confirmación no cierra la obligación; siguiente ejecución concilia INACTIVE/0 sin duplicar el objeto.
4. Rollback de cambio de tenant restaura revisión; roles anon/authenticated no acceden a cola ni funciones nuevas.

## Límites operativos y certificación pendiente

- No se promete sincronización instantánea del dispositivo: la fecha de intento es el instante desde el que la cola puede ser procesada, no garantía de ejecución. El cron sigue sujeto al flag desactivado por defecto, con máximo de 3 obligaciones por ejecución, backoff y verificación diaria. La configuración versionada de Vercel define la ruta directa cada 30 minutos: teóricamente 144 obligaciones/día si las 48 invocaciones corren y cada una procesa 3, sin contar la ruta compartida de recordatorios; no equivale a capacidad acreditada, no hay garantías de disponibilidad ni se cambia la configuración. Aun bajo simulación, las tarjetas ya entregadas antes de un cambio se reconcilian de forma eventual. No se cambia la cadencia, no se activa Vercel ni se crea otro scheduler.
- La migración no adelanta en masa las revisiones históricas ni dispara llamadas; sus nuevas fechas se calculan al siguiente procesamiento. Antes de un lanzamiento, evaluar volumen, capacidad, tiempos y estrategia acotada de reencolado.
- Las modificaciones de identidad sin cambio de tarjeta se detectan si ocurren durante la escritura y en el ciclo periódico; la eliminación de tarjeta conserva su trigger previo. No se garantiza revocación inmediata de cualquier cambio de identidad ni de enlaces emitidos antes de la modificación. Revisión de revocación integral y pruebas de teléfonos reales quedan fuera de esta fase.
- No hay métricas de Google real, presupuesto de proveedor ni disponibilidad Android comprobados. NO-GO para activación y producción. No publicar, no avanzar automáticamente a F05.01.05.

## Evidencias

Ver [validation.txt](evidence/F05_01_04/validation.txt).

## Decisión

**F05.01.04 cerrada en su alcance local.** 20/20 Google Wallet, 457 Vitest aprobadas,
12 condicionales aprobadas aparte, 80/80 pruebas Node, 65/65 migraciones nuevas desde
cero y prueba de actualización incremental 0064→0065, 29/29 Playwright sin reintentos,
lint, typecheck, build, instalación congelada y auditoría alta/crítica aprobados.
Permanece una vulnerabilidad moderada de desarrollo preexistente. NO-GO para proveedor
real, certificación de revocación integral y producción. No iniciar F05.01.05 hasta
instrucción expresa.
