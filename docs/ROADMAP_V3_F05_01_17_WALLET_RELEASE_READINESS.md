# F05.01.17 — Auditoría de preparación de lanzamiento Google Wallet

## Alcance y decisión
Auditoría local acumulada de F05.01.10–16: transporte OAuth/PATCH/POST,
estado canónico, referencia de guardado, identidad y permisos multi-tenant,
ledger y revocación, admisión/leases/circuito, recuperación de procesos,
restauración, configuración, cron y señales. No se activa producción,
no se modifica una configuración desplegada ni se usa una credencial real.
No hay nuevas migraciones ni autorización automática.

## Hallazgos y remediación

1. El cron diario de recordatorios invocaba el worker Google aunque la
   agenda de lealtad estuviera en pausa. Se aplica el flag tanto en la
   rama diaria antes de reclamar el job como dentro de runGoogleWalletSync.
   Esto no deshabilita los recordatorios diarios ordinarios ni cambia
   la política independiente de emisión on-demand. Mantener ambos flags
   de transporte y programación apagados durante recuperación.
2. La ruta dedicada devolvía HTTP 200/ok:true para fallos o degradación
   del worker y lease de cron viejo. Ahora retorna 503/ok:false para esas
   condiciones; la evidencia de cron persistida sigue siendo FAILED,
   DEGRADED o RUNNING según corresponda. Pausa explícita y contención
   normal siguen siendo respuestas de skip; no son prueba de ejecución.
3. El piloto F05.01.15 mide integridad de la cola local, no salud de
   lanzamiento. Un LOCAL_READY podía coexistir con circuito abierto,
   saturación de admisión, slots activos, cron sin evidencia o permisos
   de Data API inseguros. Nueva evaluación separada F05.01.17.
4. El cuadro de revocaciones no trataba como incompleta una confirmación
   con fecha futura o error registrado; se alinea con el criterio del
   diagnóstico offline. Una fecha de cron inválida se alerta, no se
   interpreta como saludable.
5. Los diagnósticos locales aceptaban URLs sin identidad/puerto explícitos,
   permitiendo defaults de libpq. Ahora exigen usuario, contraseña,
   puerto, loopback numérico, nombre desechable y ningún parámetro,
   fragmento ni caracteres de control. La auditoría de lanzamiento
   además exige entorno no desplegado, sandbox, pausa explícita y
   confirmación QA; no acepta un override para habilitar transporte.
   Los límites de longitud issuer/class ahora coinciden con el auditor.
6. El preflight genérico de entorno de producción no comprobaba los flags
   Wallet ni una credencial de firma expuesta en NEXT_PUBLIC. Se añadió
   revisión de los tres flags, configuración estructural y variable de
   firma pública, sin mostrar los valores. Flags activos siguen BLOCK
   hasta revisión de lanzamiento independiente.

7. La prueba Vitest `tests/tenant-export-validation.test.mjs` no estaba
   incluida en el patrón de la suite y su fixture de venta omitía productId.
   Se agregó la referencia al producto existente y la inclusión explícita
   del archivo. El validador de tenant export permanece intacto.

## Diagnóstico de preparación local
El CLI `pnpm wallet:launch:local` ejecuta una transacción PostgreSQL
REPEATABLE READ READ ONLY, con statement timeout; toma la misma instantánea
para catálogo de acceso y el diagnóstico de integridad previo.
Valida el manifiesto de todas las migraciones locales, RLS de tablas public,
ACL públicas/directas/heredadas (incluidas columnas), roles anon/authenticated,
privilegios elevados, CREATE de schema, secuencias, SECURITY DEFINER,
rutinas Wallet y default ACL. Verifica circuito actual del issuer, límites
de admisión, transportes activos, cron SUCCEEDED con inicio y fin coherentes
dentro de 45 min, ausencia de claims RUNNING y todos los bloqueadores de
F05.01.15/16. Es deliberadamente conservador: bloquea defectos globales
de acceso, no solo del módulo Wallet. No modifica ninguna fila.
Las evidencias SQL son agregadas; no se imprimen credenciales, valores de
saldo personales, filas, identificadores de cliente, tenant o proveedor.

- Preparar exclusivamente una base desechable barber_perf_* o barber_restore_*
  en loopback numérico con un puerto explícito, roles anon/authenticated y
  las 70 migraciones. Un túnel hacia producción no es una base desechable.
- Proveer configuración de credenciales **sintéticas** (RSA PKCS#8 >=2048,
  correo de servicio, issuer/clase coherentes, origen HTTPS sintético y
  CRON_SECRET >=32 caracteres), sin escribir secretos en docs o logs.
- Ejecutar con DEMO_SEED_CONFIRM=DISPOSABLE_LOCAL_DATABASE,
  GOOGLE_WALLET_QA_CONFIRM=ISOLATED_QA_ONLY, PAYMENTS_MODE=sandbox,
  NOTIFICATIONS_MODE=sandbox, LOYALTY_WALLET_ENABLED=false,
  GOOGLE_WALLET_SYNC_MODE=disabled, LOYALTY_SCHEDULES_ENABLED=false.
- Exit 0: LOCAL_READY local exclusivamente; exit 2: NO_GO local por
  evidencia insuficiente o bloqueadores/config inválida; exit 1: fallo
  del diagnóstico o guardia. En todos los resultados válidos el estado
  de producción es NO_GO, providerContacted=false y productionAuthorized=false.
- Un cron o una confirmación sintéticos son prueba del software local;
  no acreditan que el proveedor real haya recibido operaciones.

## Matriz previa a autorización

| Control | Evidencia requerida para lanzamiento real |
|---|---|
| Configuración y despliegue | Revisar entorno desplegado (ambos hosts), flags, URL, TLS, secretos y credenciales separadas |
| Google | Emisor publicado, clase autorizada, permisos de cuenta de servicio y Google Wallet API habilitada |
| Cliente | Flujo real guardar/reemitir/revocar en Android autorizado, saldo, código y estado verificados |
| Identidad | Aislamiento de tenant, revocaciones, errores ambiguos, sesión/CSRF y alcance sin discrepancias |
| Cron/observabilidad | Registro real del scheduler, cadencia, fallo/recuperación, alertas recibidas y escalamiento |
| Continuidad | Backup de producción autorizado, evidencia de restore aislado, reconciliación externa y plan de rollback |
| Capacidad | Carga y límites del proveedor, volumen piloto acotado y responsable de incidentes |
| Operación | GO expreso del responsable y revisión de los anteriores; no modificar flags antes |

Si falla un requisito, mantener NO_GO. No tratar restauraciones en cuarentena
como servicio operativo; no borrar obligaciones o rehacer historial para
forzar un indicador verde. El local auditor no consulta plataformas ni
certifica producción; es una herramienta de evidencia y no un gate
automático de deploy.

Evidencia sanitizada: [validation.txt](evidence/F05_01_17/validation.txt).

## Resultado final (2026-12-24)
Regresión general 512 aprobadas, 21 omitidas/opt-in, 0 fallidas. Dirigida
116/116; recuperación legacy adicional 1/1; recuperación completa y
almacenamiento HTTP local 2/2; monitoreo 2/2; integridad 6/6; catálogo 1/1;
Node 80/80; Chromium 32/32 en repetición final. Build 99/99 páginas,
70 migraciones, lint, tipado, preflight, formato del conjunto TS y
auditorías de dependencias aprobados. Una primera ejecución E2E carecía
de secreto sintético de cron y se repitió con fixture nuevo y campañas
sandbox, sin habilitar transporte Google. No sumar suites solapadas.
Sin cambios publicados. **GO revisión local / NO_GO producción.**
