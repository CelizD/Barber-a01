# F05.01.12 — Auditoría de rendimiento y resiliencia de Google Wallet bajo carga simulada

24 de diciembre de 2026 (Tijuana). Continuación local de F05.01.10 y .11,
sin alterar los cambios acumulados ni publicar en GitHub. La numeración es
una subdivisión local del roadmap. No autoriza producción ni Google Wallet real.

## Alcance y diferencias frente a F05.01.08

La prueba de capacidad de .08 ejercitaba la mecánica de cola sin la admisión
introducida en .10. Ahora se ejercitan la reserva transaccional de cuota y
la ruta real de procesamiento con guard, permisos, generaciones y circuito.
Se agregan dos pruebas opt-in, sin cambiar código de producción, migraciones,
cuotas, cadencia ni contratos de API. PostgreSQL 17.12 ejecuta transacciones
reales; el proveedor es un doble local con 20 ms de espera artificial.

### Matriz de aceptación

| Escenario                                                    | Resultado exigido por ejecución                                                                                           |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| 400 reservas, 8 tenants sintéticos, concurrencias 1 / 8 / 32 | Por nivel: 240 admitidas, 160 denegadas, 0 inesperadas; contador emisor y suma tenant coherentes, ningún tenant supera 60 |
| 600 obligaciones, 120 vencidas y 480 no vencidas             | No tocar 480; completar las 120 vencidas en estado INACTIVE/0, versiones consistentes                                     |
| 429 simulado y 24 workers posteriores                        | 1 intento inicial fallido, circuito abierto, 0 llamadas adicionales e intentos no consumidos                              |
| Recuperación half-open y 7 competidores                      | Sólo una solicitud de prueba llega al proveedor; los 7 competidores se difieren                                           |
| 3 fallos 503 simulados y otros 24 workers                    | Segunda apertura; 0 llamadas adicionales ni reintentos durante apertura                                                   |
| Recuperación posterior, 8 workers/lotes de hasta 3           | 120 éxitos únicos, 124 llamadas simuladas totales, máximo 3 transportes concurrentes, 0 permisos residuales               |

Los casos incluyen una concurrencia configurada superior al pool de prueba
(máximo 15 conexiones por proceso), contención por fila del emisor y control
de concurrencia; no instrumentan por separado la espera del pool. El test
mide las operaciones de reserva, no el endpoint HTTP completo; los 8 workers
son tareas concurrentes de un proceso, no 8 instancias desplegadas. Se mide
la latencia de lotes (mezcla de éxito y aplazamiento), no latencia de red real.
El fixture de revocación no sustituye una carga representativa de cuentas
activas. El reloj del sistema no se cambia: se adelanta el vencimiento de
circuito/backoff de registros sintéticos, por lo que la duración no incluye
las esperas reales de cooldown. Ninguna credencial ni dato real es necesario.

## Cómo reproducir

1. Preparar PostgreSQL desechable en loopback, nombre `barber_perf_*`, aplicar
   las 67 migraciones y sembrar fixtures base, fases 2–4 y membresías con
   configuración sandbox. No usar una base compartida ni de producción.
2. Definir `DATABASE_URL` local, `DEMO_SEED_CONFIRM=DISPOSABLE_LOCAL_DATABASE`
   y los secretos/configuración sintéticos de test. Las pruebas de carga
   voluntarias validan el destino con `localPerformanceDatabase` antes de
   crear fixtures; se limpian en `finally` y no contactan a Google.
3. Ejecutar en serie, sin otros benchmarks simultáneos:

   ```sh
   WALLET_LOAD_QA=1 pnpm exec vitest run tests/google-wallet-guard.test.ts tests/google-wallet-sync.test.ts -t F05.01.12 --reporter=default --silent=false --disableConsoleIntercept
   ```

4. Repetir tres veces y conservar únicamente los agregados
   `[wallet-admission-load]` y `[wallet-queue-load]`. La regresión habitual
   `pnpm test` no activa la carga opt-in. No hay umbral de latencia absoluto
   en el test: depende del equipo/entorno y el criterio duro es la integridad.

## Hallazgos operativos y límites

- La reserva serializa mutaciones por emisor a propósito para mantener límites
  atómicos. La latencia bajo contención y espera de pool requiere seguimiento;
  no se debe eliminar el bloqueo para elevar throughput. El pool en producción
  es de 5 por proceso frente a 15 en test; no extrapolar las tasas locales.
- La duración de la recuperación simulada no es el SLA: el cron directo
  versionado es de 30 minutos y hasta 3 obligaciones por invocación (144/día
  nominales, antes de interrupciones/reintentos, según .08). Ejecutar workers
  continuamente durante la prueba no cambia ese presupuesto. No se aprueba
  aumentar tráfico, frecuencia o costes sin medir el entorno real autorizado.
- Las ventanas de cuota son fijas de 15 minutos. Protegen los contadores, no
  constituyen una tasa móvil de Google. No se debe declarar capacidad de
  proveedor con reservas locales; existe backpressure por transporte.
- Las pruebas previas .10/.11 incluyen permisos Data API, aislamiento de
  emisor, expiración y fencing, rollback y 503 sanitizado bajo bloqueos SQL.
  La regresión los conserva. El ensayo nuevo no hace pentest externo ni
  certifica latencia del endpoint autenticado bajo carga, múltiples instancias,
  desconexión física de red, saturación de otros módulos o duración real
  de leases y cooldowns.

## Evidencia

[Registro de validación](evidence/F05_01_12/validation.txt). Las mediciones
son agregadas y sirven para comparación local, no para compromisos comerciales.
La capacidad sostenida, Google QA y Android físico permanecen NO-GO.

## Resultados medidos (tres repeticiones instrumentadas)

| Concurrencia de reservas | p95 por operación (ms) | Operaciones/s totales |
| -----------------------: | ---------------------: | --------------------: |
|                        1 |              2,78–4,11 |         398,58–514,00 |
|                        8 |            14,43–23,15 |         626,09–702,67 |
|                       32 |           64,84–101,99 |         626,93–698,56 |

Cada nivel completa 400 solicitudes (240 admitidas y 160 denegadas).
La tasa incluye rechazos; no equivale a pases emitidos/s. De 8 a 32
se observa un plateau de throughput y aumento de latencia: no aumentar
concurrencia de forma ciega. No se cambia el límite distribuido.

En cada repetición de cola: 120 obligaciones completadas, 480 no procesadas,
124 llamadas simuladas (4 fallos deliberados), 70 aplazamientos por
saturación en 14 rondas, 48 aplazamientos mientras el circuito estaba
abierto más 7 durante la prueba half-open. Pico confirmado de 3 transportes,
0 permisos residuales y 0 sincronizaciones exitosas duplicadas. Vaciado
tras recuperación: 4,28–4,68 s; escenario completo: 4,87–5,39 s más el
setup, sin cooldown/backoff real. p95 de lote: 349,55–360,99 ms (112
muestras por repetición de vaciado, mezclan éxito y aplazamiento).

## Decisión de cierre

**F05.01.12 aprobada dentro del alcance local simulado.** Seis ejecuciones
(12/12 pruebas opt-in), 483 pruebas habituales aprobadas (14 omitidas, de
las que 2 son opt-in), 80/80 pruebas Node, 67/67 migraciones, lint, TypeScript,
formato de archivos nuevos, build y preflight aprobados. Auditorías de
dependencias: producción sin vulnerabilidades conocidas y ninguna alta o
crítica; una moderada preexistente de desarrollo (esbuild, GHSA-67mh-4wv8-2f99)
permanece para actualización compatible de herramientas. No se detectó
una violación de integridad que obligara a modificar el runtime en .12.
Se conserva el NO-GO para capacidad sostenida real, piloto Google/Android
y producción; no publicar ni iniciar otra fase sin autorización.
