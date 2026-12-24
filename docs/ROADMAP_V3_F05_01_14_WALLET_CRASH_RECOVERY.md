# F05.01.14 — Recuperación de procesos abandonados y presupuesto de piloto Wallet

Alcance: local, PostgreSQL desechable, adaptador de Google simulado. Se conserva
el contrato de admisión, aislamiento multi-tenant y cron directo de F05.01.10–13.

## Hallazgo y corrección

Un worker que desaparecía con un lease PROCESSING podía agotar ocho intentos,
pero la recuperación reiniciaba el contador sin distinguir qué revisión había
sido reclamada. Caídas sucesivas de una misma revisión podían prolongar el
despacho indefinidamente. La migración 0068 agrega claimed_version (bigint
nullable, entre 0 y desired_version); el claim registra la revisión bajo el
mismo bloqueo SQL que reserva el trabajo.

- Al expirar un lease de una revisión conocida, se conservan sus intentos.
  Con ocho agotados, el worker adquiere el bloqueo del objeto pero no invoca
  al proveedor: libera el lease y deja FAILED, REMOTE_WRITE_UNCERTAIN y
  aplazamiento de 128 minutos. El tombstone permanece.
- Si llega una revisión más reciente antes del cierre, se conserva PENDING
  para esa obligación; si la revisión cambió antes del claim, dispone de su
  propia ventana acotada. No se pierde una revocación legítima.
- Los leases de la versión anterior no identifican la revisión despachada;
  quedan NULL y pueden tener un ciclo de recuperación acotado adicional
  (no se inventa historial). El límite es por revisión registrada, no una
  cuota perpetua del objeto ni de las intervenciones autorizadas.
- Se mantiene el fencing del lease, bloqueo por objeto, admisión tanto local
  como distribuida, y recuperación explícita de cron abandonado. El estado
  remoto puede ser incierto: no se promete exactamente una escritura externa.

## Migración y operación

Antes de una instalación futura autorizada: suspender dispatch y cron,
inventariar estados PROCESSING, aplicar 0068, verificar grants y restricción,
desplegar la versión nueva sin mezclar workers antiguos y nuevos y reanudar
de forma controlada. Un binario antiguo no registra claimed_version; no usar
un despliegue mixto para validar el nuevo límite. No eliminar la columna ni
reiniciar contadores como rollback automático. No se efectuó despliegue.

Una ejecución de cron RUNNING abandonada exige revisión del operador. El
script existente de recuperación solicita confirmación, valida expiración,
registra auditoría y rechaza repetir la misma recuperación. Es independiente
del lease del objeto. El requeue de fixtures no constituye un endpoint ni
un procedimiento automático nuevo en producción.

## Pruebas locales

- Migración completa desde cero y actualización desde 0067 con lease previo;
  se prueba que anon y authenticated no lean la columna, y que una versión
  superior a desired_version sea rechazada por PostgreSQL.
- Pruebas de revisión igual agotada, revocación posterior y legacy NULL.
- Cuatro procesos Node independientes por ola, diez olas de cambios reales
  del ledger para 12 tenants/membresías, proveedor simulado, verificación de
  saldos, versiones, unicidad por ola y ausencia de slots residuales.
- Ocho procesos terminados mediante SIGKILL después de notificar un despacho
  simulado, antes de confirmar; se avanza solo la expiración de leases y slots
  de fixtures, se comprueba el estado terminal y la ausencia de noveno
  despacho, y se prueba recuperación explícita.
- Proceso muerto dentro de withCronJob, claim RUNNING conservado, recuperación
  explícita del cron y reconciliación de una revocación nueva.
- Regresión de admisión, aislamiento y backpressure F05.01.10–13, suite
  general, Node, QA estático, build, dependencias y E2E local.

Reproducir las pruebas con base desechable loopback de nombre barber_perf_*,
semillas de CI y migraciones 1–68. No usar Google, DB compartida, credenciales
reales ni túnel. Comando dirigido, con opt-in:

```sh
WALLET_LOAD_QA=1 pnpm exec vitest run tests/google-wallet-local-capacity.test.ts tests/google-wallet-guard.test.ts tests/google-wallet-sync.test.ts tests/wallet-capacity-plan.test.ts --reporter=default --silent=false --disableConsoleIntercept
```

## Modelo local de capacidad (no precio ni SLA)

scripts/wallet-capacity-plan.ts calcula el presupuesto del cron directo:
48 invocaciones/día por hasta 3 trabajos = 144 obligaciones/día nominales,
con hasta 12 segundos de transporte y 7 solicitudes HTTP por obligación
(incluido OAuth). A pleno rendimiento teórico son 1.728 segundos de transporte
y hasta 1.008 solicitudes/día; no son telemetría ni cuotas de Google.
El modelo descuenta invocaciones perdidas y reserva margen configurable.

| Escenario | Invocaciones | Bruto | Techo con 25% de margen | Demanda diaria | Backlog inicial | Backlog tras un día |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Piloto hipotético | 48 | 144 | 108 | 88 | 40 | 20 |
| Degradación | 43 | 129 | 96 | 135 | 40 | 79 |

En el primer ejemplo se estima drenar el backlog en dos días si se mantienen
los supuestos: 60 revisiones rutinarias, 20 cambios y 8 reintentos/día. En el
segundo no existe capacidad de drenaje, por lo que no se recomienda aumentar
admisión. El 25% es una hipótesis de planificación, no un umbral validado
contra tráfico real. No se modifican cadencia, cuotas, planes ni costos.

La carga acelera el reloj de expiración de fixtures y no representa horas
reales de ejecución. La muerte del proceso es real; el proveedor es falso.
No se valida operación de Google, dispositivos físicos, redes entre hosts,
presupuesto comercial ni SLA. No se autoriza piloto real o producción.

Evidencia: [validation.txt](evidence/F05_01_14/validation.txt).

## Resultado y decisión

Regresión general: 490 aprobadas, 19 omitidas (7 opt-in probadas aparte,
12 condicionales preexistentes no ejecutadas). Primera dirigida: 57/57;
última dirigida de F05.01.14: 5/5. Node: 80/80. Navegador: 32/32;
migraciones: 68/68 y upgrade 0067–0068 verificado; build: 99 páginas;
lint, TypeScript, preflight, formato local y auditorías de dependencias
completa y producción aprobadas.

Las dos rondas de diez olas completaron 120 sincronizaciones cada una,
17,02 s y 18,26 s, con pico de tres transportes simultáneos. En dos pruebas
de ocho SIGKILLs no hubo noveno despacho de la misma revisión; cada una
registró un fallo terminal y permitió recuperación explícita del fixture.
El cron abandonado rechazó ejecución antes de revisión, recuperación sin
confirmación y repetición de recuperación; se auditó una intervención y se
reconcilió una revocación nueva.

**GO local; NO-GO para operación comercial o Google real** hasta verificar
los prerrequisitos autorizados. Se conserva la rama local y no se publica.
