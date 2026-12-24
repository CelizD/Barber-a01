# Roadmap V3 F05.01.08 — Capacidad, prioridad y control de consumo de Google Wallet

Fecha: 24 de diciembre de 2026, Tijuana. HEAD local y remoto main
`2a6d205b8b6b7b850d421251f99f697cad091e5f`, [CI #158](https://github.com/CelizD/Barber-a01/actions/runs/51502761728)
aprobado para el commit base, no para estos cambios locales. No AGENTS.md aplicable.
Se preservan las siete subfases locales previas, incluidas sus migraciones 0065/0066,
sin publicar. Como Roadmap V3 especifica F05.01 a alto nivel, el alcance local
de F05.01.08 aborda la capacidad y consumo pendientes de
[F05.01.06](ROADMAP_V3_F05_01_06_RELIABILITY.md) y
[F05.01.07](ROADMAP_V3_F05_01_07_ANDROID_QA.md).

## Hallazgos y correcciones

- Antes de la corrección, una revisión rutinaria vencida dos horas ocupaba el
  tercer cupo del lote en lugar de la nueva obligación de una tarjeta registrada.
  Se reproduce con una revocación, una revisión antigua y una revisión ordinaria.
- Después de HTTP 429 el worker continuaba reclamando obligaciones del mismo lote,
  consumiendo sus intentos aun cuando el transporte estaba limitado. Reproducido
  contra el protocolo simulado, sin red externa.
- Orden de reclamación, dentro de las obligaciones elegibles y de la clase/emisor
  correctos: (0) revocaciones de tarjeta desvinculada no confirmadas o con revisión
  nueva; (1) cualquier obligación vencida al menos 24 h; (2) obligaciones pendientes,
  revisiones no confirmadas y leases recuperables; (3) revisiones rutinarias. Dentro
  de cada prioridad: fecha de intento e ID. La promoción de antigüedad evita que
  las revisiones recientes siempre adelanten a las antiguas; no garantiza ausencia
  de inanición ante una saturación sostenida de revocaciones. Una suspensión de
  entitlement que conserva la tarjeta usa prioridad de trabajo pendiente, no la
  reserva de revocación irreversible. La selección por ID, leases, SKIP LOCKED,
  verificación del estado real y confirmación por revisión se mantienen.
- HTTP 429 detiene sólo el lote actual después de registrar el resultado durable
  de la obligación intentada (incluido FAILED si corresponde). Las no reclamadas
  conservan fecha/estado/intentos. El siguiente lote mantiene el backoff de la
  obligación intentada. No se declara circuit breaker distribuido, cuota global
  ni compatibilidad con Retry-After; son pendientes de política de tráfico real.
  Un 429 puede afectar a una cuenta, objeto o proveedor; por prudencia se limita
  el lote, no se bloquean indiscriminadamente todas las emisiones de la plataforma.
- No se cambia el límite de tres obligaciones, cadencia, configuración, esquema,
  contabilidad, precios ni flags. Se reutiliza la cola, el proveedor simulado,
  el pool y la observabilidad Staff existentes.

## Ensayo reproducible local

En PostgreSQL desechable, con migraciones y fixtures existentes, ejecutar
`pnpm exec vitest run tests/google-wallet-sync.test.ts`. No usar DATABASE_URL
productiva. Pruebas F05.01.08: prioridad y aislamiento por clase, exclusión de
FAILED/futuras, límite de lote aunque el llamador pida 99, respuesta 429 y
preservación de intentos, recuperación de las dos obligaciones no reclamadas.
Carga: 1,000 tombstones sintéticos (150 vencidos de revocación y 850 confirmados
no vencidos); dos workers simultáneos, 25 rondas, 50 lotes de hasta tres; verificar
150 IDs distintos, INACTIVE/0, todas las filas consistentes, las 850 no tocadas y
un lote final vacío. El doble en memoria no prueba HTTP real, cuotas, red,
pool remoto ni cron desplegado. Las latencias son de lote SQL + código local
sin retraso externo; tamaño de muestra 50 por corrida, p99 empírico corresponde
al máximo de esa muestra pequeña, sin interpretación de SLA.
Los conteos y tiempos son agregados, sin IDs, credenciales ni payloads.

## Presupuesto de capacidad (cálculo, no certificación)

Cadencia versionada 30 minutos, 48 invocaciones/día directas, tres trabajos
máximo = 144 obligaciones/día nominales si todas se ejecutan y tienen éxito.
No sumar los recordatorios a la capacidad garantizada; comparten coordinación y
podrían coincidir. Emisión bajo demanda, reintentos y verificaciones inmediatas
tienen consumo adicional. Tiempos máximos nominales de transporte: 12 s/objeto
y 36 s/lote (más SQL, cola de pool y demás trabajo). Hasta seis solicitudes REST
por objeto en la rama PATCH/POST/GET de recuperación; OAuth se reutiliza dentro
de la instancia mientras es válido, máximo una obtención por objeto/llamada.
No son cuotas de Google ni consumo efectivo de Vercel.

| Escenario de obligaciones que requieren revisión diaria | Capacidad nominal restante para cambios/reintentos |
|---|---:|
| 50 | 94 |
| 100 | 44 |
| 144 | 0 |
| 150 | -6 |
| 1,000 | -856 |

No se elimina ni reduce automáticamente la revisión de tombstones confirmados:
es parte de la reconciliación ante efectos remotos inciertos. La tasa de
llegadas estable debe ser menor que la de servicio efectiva; la promoción
de prioridad no crea capacidad. Repetir la medición con distribución de
obligaciones activas y revocadas representativa, expiración natural, 429/5xx,
tiempo de conexión y pool de instancia real QA, competencia de otros cron,
coste de almacenamiento/consultas/egreso e invocaciones. Antes del piloto,
validar capacidad sostenida, proveedor Demo, cadencia soportada por el plan
gratuito, límites documentados y autorización de cualquier gasto. Sin cambiar
plan Supabase ni configurar Vercel/Google. No usar 144 como promesa comercial.

## Operación

- Observar en Staff > Monitoreo y Churn > Continuidad operativa: vencidas,
  retrasadas >45 min, FAILED, leases expirados y revocaciones pendientes/fallidas.
  Prioridad de incidente según F05.01.06; una revocación FAILED es crítica.
- Ante 429 repetido, no aumentar cron ni resetear intentos; pausar escalada
  de carga QA, revisar cuotas/límites sólo con autorización, identificar
  obligaciones pendientes con herramientas restringidas y recuperar según el
  runbook existente. No desactivar reconciliaciones como solución permanente.
- Ante backlog sostenido, no incorporar más barberías piloto ni habilitar Wallet
  real hasta aprobar presupuesto y capacidad. Definir margen y límites de
  admisión medidos en QA antes de acordar un SLO. Un fallo de producción no se
  declara resuelto por una simulación.

## Evidencia

[Registro de validación](evidence/F05_01_08/validation.txt). Las pruebas reales
A01–A10 de F05.01.07 permanecen pendientes; no se publicará, no se iniciará
F05.01.09 automáticamente ni se tocará producción.

## Decisión de cierre local

**F05.01.08 cerrada en su alcance local.** 33/33 Google Wallet, 470 Vitest,
12 condicionales aprobadas en etapas separadas, 80/80 Node, 66/66 migraciones,
32/32 Playwright sin reintentos, lint/typecheck/build, preflight configurado
sintético, instalación congelada y auditoría alta/crítica aprobados. Ensayo
de 1,000 registros y 150 revocaciones pendientes: 150 procesadas sin duplicados
ni tocar las 850 futuras. Permanece una vulnerabilidad moderada preexistente.
NO-GO para capacidad sostenida real, Google Wallet real, dispositivos físicos
o producción. No se inicia F05.01.09.
