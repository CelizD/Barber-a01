# F05.01.16 — Ensayo aislado de despliegue, restore y rollback de Wallet

## Hallazgos de integridad y seguridad

- Una copia de base de datos puede parecer internamente consistente pero
  carecer de revocaciones y movimientos del ledger ocurridos después del
  snapshot. La revisión local previa a la restauración no prueba lo que
  Google recibió después. Reemitir desde la copia podría reactivar un objeto
  revocado o modificar su saldo a un valor anterior.
- El restore existente usa `pg_restore --no-owner --no-privileges` de forma
  intencional, para no importar roles ni grants externos. Sin embargo, al
  recrearse rutinas se pierden las revocaciones explícitas del origen y
  puede aparecer EXECUTE de PUBLIC por defecto.
- El antiguo requisito de destino vacío solo contaba relaciones. Un destino
  con funciones, tipos o namespaces propios podía parecer vacío; tampoco
  rechazaba un cliente ya conectado.
- El nombre de DB y una variable de configuración no son por sí solos una
  prueba durable de procedencia del snapshot.

## Controles implementados

Migración 0070 instala un singleton server-only de cuarentena, RLS y revocación
de permisos PUBLIC/anon/authenticated. Una instalación/actualización normal
empieza sin bloqueo. No hay endpoint de desbloqueo. Borrar la fila se rechaza;
si falta o no es accesible, el binario nuevo falla cerrado. Una fila bloqueada
no puede volver a false mediante UPDATE ni perder su fecha de restauración.
El propietario/administrador sigue siendo una frontera de confianza: un
superusuario puede alterar DDL y ajustes. No se promete protección contra un
administrador hostil.

La restauración, exclusivamente para `barber_restore_*` loopback, autentica
archivo/manifiesto, rechaza URLs con parámetros o fragmentos, exige una
confirmación explícita y adquiere lock advisory sin esperar indefinidamente.
Comprueba relaciones, rutinas, tipos, namespaces, extensiones y clientes
conectados. Antes de interpretar el archive a SQL, restringe CONNECT/USAGE
de PUBLIC/anon/authenticated y pone **default_transaction_read_only=on**
en el destino. Solo la sesión dedicada de administración y el proceso
pg_restore reciben un override explícito; no el servidor de aplicación.
Se conserva el restore transaccional con --exit-on-error.

Después de restaurar, el worker sella el destino en una transacción:
- crea/actualiza la marca de cuarentena sin inventar filas del ledger de
  migraciones (también en archivos anteriores a 0070);
- conserva marcas previas y revoca los permisos por defecto sobre schema,
  tablas, secuencias y rutinas de public;
- registra evidencia local de aislamiento, cuarentena y restauración física,
  nunca una declaración de servicio Wallet preparado.

La aplicación nueva consulta el guard antes de registrar una tarjeta,
reservar cuota de emisión o ejecutar el worker, y revalida al entregar la
referencia. El nombre barber_restore_*, la marca, una sesión read-only,
o una migración ausente impiden despachar, sin petición a Google. El diagnóstico
offline y el panel Staff exponen solo un indicador agregado CRITICAL de
cuarentena. Un rol autorizado aún puede consultar la evidencia local; no usar
este clon para servir el portal ni intentar mutaciones ordinarias.

El diagnóstico de piloto ahora admite barber_perf_* y barber_restore_*
solo con confirmación desechable, loopback exacto y flags de transporte/cron
desactivados. Cuarentena implica NO_GO aunque la cola parezca sana.

## Ensayo físico y compatibilidad

Se requieren PostgreSQL, pg_dump y pg_restore 17 compatibles, Node y pnpm,
una instancia exclusivamente loopback, base barber_perf_* creada solo para
prueba con usuario que puede crear bases sintéticas, confirmación
DISPOSABLE_LOCAL_DATABASE y variables sandbox. No usar un túnel a producción.

```sh
WALLET_RESTORE_QA=1 pnpm exec vitest run tests/wallet-restore.integration.test.ts
```

La prueba crea origen 0069 exacto y una tarjeta confirmada con 31 puntos,
un tombstone PROCESSING con ocho intentos y un cron RUNNING; verifica que
el binario nuevo sobre 0069 se niega a emitir y procesar. Genera respaldo
cifrado real; instala 0070 en origen, conserva estado no bloqueado y genera
otro respaldo real. Después registra una revocación y reversión de 11 puntos
en origen (saldo 20); destruye solo el origen sintético y retira sus URLs
del worker de restauración. Rechaza archivo con byte alterado, destino con
rutina preexistente, cliente conectado y destino restaurado no vacío.
Restaura ambos snapshots sin origen; confirma saldo histórico 31 y obligación
activa anterior a revocación con revisión/lease/tombstone y cron preservados.
Confirma que roles anon/authenticated no tengan CONNECT, USAGE, SELECT,
ni EXECUTE en la rutina de revocación y que un claim SQL del binario previo
sea rechazado por la sesión read-only (25006).
El restore 0069 conserva exactamente 69 entradas de migración; upgrade a
0070 añade la entrada únicamente al correr el migrador. La restauración
0070 conserva 70 entradas y el marker se bloquea incluso si estaba false
cuando se tomó el backup. Renombra copia 0069 restaurada a barber_perf_*,
aplica una excepción RW exclusivamente a la sesión de prueba, migra y
comprueba cuarentena durable, impide borrar/liberar marker y ejecuta un
proceso nuevo con código de emisión/registro/cron/guard y proveedor falso:
cero llamadas y cola idéntica antes/después. No activa un binario viejo
sobre un clon con override RW.

La prueba histórica de backup de F02.08/F04.21 también se ejecuta con
pg_dump/pg_restore reales sobre fixture mínimo previo a Wallet. El marker
se instala incluso allí sin inventar evidencia de migración o elegibilidad.

## Recuperación de incidente / rollback — runbook de decisión

1. Detener emisión y cron, confirmar que workers antiguos terminaron y
   bloquear nuevas escrituras. Preservar copia actual, logs, auditoría,
   tombstones, claims y evidencia externa independiente; no sobrescribir.
2. Restaurar únicamente en DB aislada vacía con usuario dedicado. Verificar
   read-only por defecto y cuarentena. Una restauración fallida tras aislar
   puede dejar el destino restringido; no reutilizarlo como DB operativa.
3. Comparar migraciones, ledger, pertenencia, saldos, revisiones, tombstones,
   cron y efectos externos por identificadores deterministas contra un
   registro independiente autorizado. Una fecha de backup no reconstruye
   revocaciones posteriores: un snapshot internamente consistente puede
   mostrar objeto ACTIVE mientras el proveedor debe conservarlo INACTIVE.
   El ensayo evidencia exactamente esta divergencia. Sin fuente de verdad
   independiente, mantener NO_GO y no reconciliar inventando historia.
4. Un rollback de binario no equivale a rollback de efectos externos.
   Mantener 0070 y data intacta; no mezclar versiones que no comparten el
   guard. El comportamiento previo del claim se comprobó bajo read-only;
   no se ejecutó un deploy real del binario anterior. No apuntar el binario
   antiguo a una copia RW ni suponer que consulta la nueva marca.
5. No hay comando de liberación automática ni ruta pública para hacerlo.
   La reapertura real requiere incidente y reconciliación aprobados, certeza
   de la fuente autoritativa, control de acceso/restauración y prueba externa.
   El clon de ensayo se conserva aislado o se descarta; jamás se convierte
   en base de servicio. La copia vieja puede contener sesiones o claves:
   no exponerla en red, ni servirla aun con Wallet bloqueado.

## Límites y decisión

Se prueba recuperación física local de PostgreSQL 17, no RPO/RTO contractual,
R2 real, Supabase, clave/objeto Google real, dispositivo Android, PITR/WAL
remoto, failover multihost o restauración de producción. Las revocaciones
posteriores al backup permanecen desconocidas si no hay otra fuente
autorizada; no se reaplican automáticamente. La prueba del rollback SQL
no certifica un despliegue completo de binario anterior.
La cuarentena y permisos son medidas de defensa en profundidad, no
sustituyen aislamiento de red, identidades dedicadas ni control de superuser.

Evidencia local: [validation.txt](evidence/F05_01_16/validation.txt).

### Resultado de QA local (2026-12-24)

- Regresión general: 501 aprobadas, 20 omitidas; 0 fallidas.
- Regresión dirigida Wallet/backup: 90/90 aprobadas, incluida recuperación
  física de snapshots 0069/0070. Backup histórico real adicional: 1/1.
- Auditoría de catálogo local: 1/1, incluye inyección y limpieza de defectos.
- Suite Node: 80/80; Playwright Chromium: 32/32; build Next.js 99/99 páginas.
- Lint, tipado, formato, diff y preflight sintético aprobados; auditoría de
  dependencias completa y de producción sin vulnerabilidades conocidas.
- Aprobado para revisión local; NO_GO para operar con un clon restaurado.
  Sin publicación ni certificación de producción/proveedor.

Auditoría de lanzamiento posterior: [F05.01.17](ROADMAP_V3_F05_01_17_WALLET_RELEASE_READINESS.md).
