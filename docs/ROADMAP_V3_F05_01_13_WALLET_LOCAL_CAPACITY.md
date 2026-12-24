# F05.01.13 — Contención, aislamiento local y capacidad multiproceso de Google Wallet

24 de diciembre de 2026, Tijuana. Continuación local de .10–.12, sin
modificar el remoto ni autorizar Google real o despliegue.

## Hallazgos y correcciones

1. **Contención antes del pool.** El bloqueo distribuido por emisor protege
   la atomicidad, pero una ráfaga por el mismo emisor podía tomar múltiples
   conexiones simplemente para esperar esa fila. Nuevo `WalletGuardGate`:
   hasta dos transacciones guard por runtime, una por clave de emisor, espera
   local máxima de 2 s, lista de espera limitada a 256 más tres plazas de
   finalización. Prioriza finalizar permisos ya despachados, omite claves
   ocupadas para servir otros emisores. No toma conexiones mientras espera.
   Libera el cupo en `finally`; exceso/caducidad da la excepción sanitizada
   existente (503, Retry-After 5 en emisión). No reintenta automáticamente.
2. **Protección de transporte local.** `WalletWorkerGate` rechaza antes de
   reclamar trabajo o adquirir la concesión distribuida. En producción,
   máximo dos invocaciones de lotes por runtime, de las que sólo una puede
   ser emisión; una plaza queda disponible para reconciliación. En test,
   tres invocaciones mantienen la regresión del guard distribuido. Se usa
   un único estado global por runtime, sin añadir un pool ni aumentar sus
   máximos. El exceso se difiere con `TRANSPORT_BUSY` (sin consumir intento).
   La protección distribuida, los leases, cuotas, circuitos y bloqueos por
   objeto siguen siendo autoritativos. Finalizar un permiso sigue pasando
   por PostgreSQL; si no se puede concluir, vence según el mecanismo existente.
3. **Dependencia de desarrollo.** Override estrictamente dirigido a
   `@esbuild-kit/core-utils>esbuild`, 0.25.12, versión que ya estaba usada
   por otras dependencias en el lockfile. Se elimina esbuild 0.18.20 y sus
   binarios. No se actualizan indiscriminadamente Drizzle, Next ni paquetes
   de runtime. Verificar instalación congelada, CLI real `drizzle-kit export`,
   migraciones, pruebas y auditoría completa de dependencias (incluido dev).

## Garantías y límites

En producción el pool compartido sigue siendo de cinco conexiones por
proceso, y la protección de estas dos rutas de trabajo limita teóricamente
los guard a dos y los lotes a dos; no es una reserva física de una conexión
para el resto de la app: autenticación, registro/revocación y demás servicios
pueden usar el mismo pool. El timeout de espera local no limita el tiempo
integral de HTTP, adquisición del pool ni toda una transacción. Una instancia
independiente puede competir por la misma fila, por eso se conserva lock_timeout,
statement_timeout, cuotas y permisos distribuidos. No se amplía el número de
conexiones, el límite de transporte de tres por emisor, la cadencia del cron,
ni el número de reintentos. El límite de lotes local reduce la concurrencia
máxima de un solo proceso a propósito; no es una optimización de throughput.

No se impone un tope destructivo al backlog: las revocaciones y cambios de
saldo son obligaciones durables que no deben descartarse. La capacidad
sostenida del cron (144 obligaciones/día nominales con cadencia de .08) no
cambia. Ante crecimiento sostenido, no ampliar el piloto; observar vencidas,
retrasadas, FAILED y revocaciones pendientes, y medir la tasa de llegada
versus capacidad efectiva en QA autorizada. No confundir backpressure con
capacidad de servicio real.

## QA reproducible

Aplicar las 67 migraciones y sembrar una base desechable loopback
`barber_perf_*`, con `DEMO_SEED_CONFIRM=DISPOSABLE_LOCAL_DATABASE` y
configuración sandbox. No usar DB compartida/remota, credenciales reales o
un túnel. Ejecutar:

```sh
WALLET_LOAD_QA=1 pnpm exec vitest run tests/google-wallet-local-capacity.test.ts tests/google-wallet-guard.test.ts tests/google-wallet-sync.test.ts --reporter=default --silent=false --disableConsoleIntercept
```

- Pruebas unitarias de orden, aislamiento por clave, espera acotada, saturación,
  prioridad, fallo y liberación idempotente; bloqueo SQL real con 32 solicitudes
  por el mismo emisor, otro emisor independiente y SELECT sin cola de pool.
- Cuatro procesos Node independientes (NODE_ENV=production, pool máximo 5)
  comparten el mismo PostgreSQL y emisor; 400 reservas por corrida, ocho tenants,
  240 admitidas, 160 denegadas, ningún contador excede límite.
- Cuatro procesos independientes procesan 12 membresías activas de 12 tenants,
  dos olas de movimientos reales del ledger, 12 éxitos únicos por ola (24 en
  total), saldo esperado 5→8 y versiones consistentes, sin permisos residuales.
  Proveedor simulado 20 ms; intervalos de reloj del mismo host, no HTTP de Google.
- Las pruebas .12 siguen exigiendo cero despachos/attempts durante apertura;
  ahora una solicitud puede ser diferida localmente como TRANSPORT_BUSY sin
  llegar a la admisión distribuida. Al menos una observa CIRCUIT_OPEN en cada
  ráfaga y durante half-open. No se relaja la comprobación de integridad.
- Prueba de regresión general, Node, preflight, lint, TypeScript, auditoría de
  dependencias, build y E2E dirigido (sin tráfico real de Google).

Evidencia: [validation.txt](evidence/F05_01_13/validation.txt). La simulación
multiproceso es local a un host, no despliegues separados, ni prueba sostenida
de horas/días, ni Android físico, ni certificación de proveedor o de SLA.

## Resultados locales

Tres ensayos multiproceso (incluida la primera corrida dirigida con una
expectativa .12 que luego se adaptó a la nueva semántica de aplazamiento):
1.200 reservas, 720 admitidas, 480 denegadas correctamente, 0 inesperadas.
En la repetición final dirigida y su segunda corrida instrumentada (800
reservas), la duración total por lote de cuatro procesos fue 1,63–1,92 s,
incluyendo inicialización. Para cada una de las dos rondas finales:
12+12 sincronizaciones activas, saldo correcto 5→8, sin duplicados ni slots
residuales, pico de 2–3 transportes simultáneos, 1,63–2,19 s por ola con
arranque y polling. El ensayo de contención de 32 solicitudes confirmó
0 esperas en la cola del pool, con otro emisor y SELECT todavía operativos.

La corrida .12 bajo la nueva compuerta conserva 1.200 reservas, 120 éxitos
únicos de cola, 480 futuras sin procesar, 124 llamadas simuladas (4 fallos
intencionales), pico de 3 y recuperación del circuito. El rendimiento de
admisión local de .13 no mejoró frente a .12; priorizamos aislamiento y
uso acotado del pool en lugar de maximizar throughput de un único emisor.
Las mediciones se hicieron con otros checks activos y no permiten una
comparación controlada de latencia ni garantía de servicio real.

Regresión general: 486 aprobadas, 16 omitidas (4 opt-in probadas aparte y
12 condicionales preexistentes). Dirigida: 53/53, segunda corrida .13: 3/3;
Node 80/80; 67/67 migraciones; build 99/99 páginas, lint, TypeScript, formato
local, preflight, instalación congelada y Drizzle export aprobados; auditoría
completa y producción sin vulnerabilidades conocidas. La vulnerabilidad
moderada dev de .12 quedó corregida. No se certifica Android físico ni
Google real, ni se aumenta la capacidad comercial o la cadencia de cron.

E2E: 4/4 dirigidos y 32/32 suite completa final, con variables de CI
sintéticas y base nueva; primera ampliación 31/32 por falta de CRON_SECRET
local, corregido en la repetición sin cambiar código de campañas. Prueba de
soporte incluye escáner simulado y SLA. No se repiten los condicionales
preexistentes de backup/restauración.

**Decisión:** F05.01.13 aprobada en alcance local. Mantener NO-GO para
capacidad sostenida real, producción, Google QA y Android físico sin
verificación específica autorizada. No publicar ni iniciar otra fase sin
permiso.
