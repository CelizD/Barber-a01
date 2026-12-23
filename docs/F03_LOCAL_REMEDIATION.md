# F03 — Remediación local previa a F04

22 de diciembre de 2026. Base: CelizD/Barber-a01
`74a51b04d67fbdd5dcfaea12d5160b6430cafbe5` y paquete local F03.07.02–F03.07.05.

## Motivación y alcance

La repetición de carga final de F03.07.05, que terminó después del acta original,
detectó un resultado no conforme: 1 reserva HTTP 201 y 23 HTTP 500 en 24
solicitudes que disputaban el mismo horario. PostgreSQL registró interbloqueos
en la comprobación de la restricción de exclusión de citas. No hubo citas
duplicadas, pero el control de conflictos no fue fiable. La primera ejecución
había pasado. No se descarta la repetición fallida.

El auditor anterior también demostró que una conexión SQL privilegiada podía
vincular una venta a una sucursal de otro tenant. Se prioriza remediación local
antes de abrir un nuevo bloque funcional; no se asigna un número F04 no aprobado.

## Correcciones

- `createPublicBooking`: antes de crear cliente, canjear cupón o insertar cita,
  adquiere un advisory lock transaccional con namespace dedicado y hash de tenant
  más barbero. Consulta de intervalo bajo el lock para los tres estados activos,
  con límites semiabiertos. Si ocupado devuelve conflicto (409); el lock se
  libera automáticamente al terminar la transacción. Una colisión de hash sólo
  serializaría dos claves distintas; no autoriza otro tenant. La exclusión
  PostgreSQL sigue activa para otros escritores. No se captura un deadlock
  arbitrario como si fuera una ocupación.
- Migración 0056: 11 FKs compuestas de tenant y recurso en cinco tablas con
  sucursal (barberos, citas, ventas, cierres de caja y cola walk-in); además cita
  -> barbero/cliente/servicio y venta -> cita/barbero/cliente. Conserva las
  acciones de borrado originales; SET NULL sólo en columna nullable, nunca
  tenant_id. Las FKs individuales permanecen por compatibilidad ORM.
  PostgreSQL 16 es el esquema objetivo; el SQL versionado es fuente de verdad
  para las FKs compuestas con SET NULL parcial (no usar drizzle push para
  sincronización destructiva).
- La migración valida datos existentes y falla en transacción si hay
  inconsistencias o no se adquiere lock de catálogo en 10 s. No reasigna ni
  elimina registros de producción automáticamente.
- Pruebas negativas para las 11 relaciones, borrado de sucursal conservando
  tenant, 24 solicitudes concurrentes y ausencia de clientes huérfanos.
  Se actualizó el test F03.07.05: la modificación cruzada ahora debe fallar
  con SQLSTATE 23503; el auditor conserva su prueba de discrepancia monetaria.
- Se preparó una etapa futura de CI para las pruebas de integridad opt-in
  utilizando una base descartable. No se ejecutó GitHub Actions.

## Evidencias

`docs/evidence/F03_LOCAL_REMEDIATION/` contiene resultados sanitizados.
Fixture con 56 migraciones, semillas sintéticas y PostgreSQL 16.16
en loopback. Los intentos fallidos de preparar las pruebas se documentan:
el primer fixture intentó exceder el límite de sucursales del plan y
la primera reproducción de actualización no tenía el ledger de migraciones
creado. Ambos defectos del harness fueron corregidos sin relajar los controles.

- Pruebas focales finales: 8/8.
- Catálogo/ACL/RLS F03.07.02: 1/1.
- Actualización real 55→56: dato cruzado histórico de prueba rechazado,
  rollback total y dato preservado; tras corregir exclusivamente el fixture,
  actualización aceptada.
- Auditor de integridad de seed: cero diferencias en los controles existentes.


## Resultado final

- Build Next.js 15.5.31 exitoso, 96/96 páginas; TypeScript y lint de los archivos finales aprobados.
- Regresión final: 381 aprobadas, 0 fallos, 4 opt-in omitidas; todas las opt-in
  se ejecutaron aparte (integridad 2 casos incluida en las 8 focales,
  backup 1 caso, Stripe simulado 17 focales). El primer ensayo de regresión
  detectó dos fixtures antiguos que intentaban crear recursos cruzados;
  se actualizaron para exigir FK 23503, conservar datos y verificar
  autorización de la API sin deshabilitar restricciones. Segunda regresión verde.
- Chromium: 21/21, sin reintentos.
- Dos ejecuciones HTTP completas independientes: 3,350 solicitudes normales
  por ejecución, 0 inválidas/5xx/transporte, hasta 100 concurrentes.
  En cada una, carrera de 24 solicitudes misma franja: 1 HTTP 201,
  23 HTTP 409, cero HTTP 500, una sola cita y un solo cliente de esa carrera.
  Dos reservas independientes también aprobadas. El límite de abuso respondió
  400/429 como previsto. La saturación artificial de la piscina de conexiones
  produjo 503 en salud y errores esperados en las peticiones bloqueadas,
  posterior salud 200 y 100/100 solicitudes recuperadas.
- 0 mensajes PostgreSQL de deadlock detectado en los registros de laboratorio
  de esta remediación. Las métricas corresponden a estos fixtures y recursos,
  no a un SLA ni una prueba de todos los posibles intercambios de locks.

## Dictamen

Remediación local aprobada para las relaciones centrales y la carrera de
creación de reservas probadas. No se amplía el alcance a todos los enlaces
polimórficos financieros, identidades de usuarios, reprogramaciones concurrentes
ni otras rutas privilegiadas. Antes de producción quedan: revisar integridad
histórica y todas las referencias restantes, ejecutar preflight y ensayo de
migración de staging autorizado, verificar permisos/TLS reales, alertas,
backups externos, Stripe TEST externo, aviso moderado de herramienta de
desarrollo y CI remoto. No hay cambios en GitHub, main, Vercel ni Supabase.
No se comienza F04 con numeración inventada; el repositorio ya incluye documentación
F04 de escáner y canjes, y se debe confirmar el siguiente alcance funcional.
