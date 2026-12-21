# F02.13 — Preparación controlada de producción

Fecha de revisión: 21 de diciembre de 2026 (Tijuana). Dictamen: **NO-GO para cambios en datos, cobros SaaS o lanzamiento comercial hasta completar las verificaciones privadas.** El despliegue público existente está accesible. No se cambió configuración de Vercel, Supabase o Stripe ni se ejecutaron migraciones o cargos externos.

## Evidencia

| Control                                                | Resultado observado                                                                                                  |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| GitHub main `7aa1163df118b9d0997a580e9d277bde0237a25b` | CI #117 aprobado; estado Vercel success para el commit                                                               |
| `https://barber.vorantheus.com/api/health`             | HTTP 200, status OK, db connected                                                                                    |
| `https://staff-barber.vorantheus.com/api/health`       | HTTP 200, status OK, db connected                                                                                    |
| SaaS `/login`, `/registro`                             | HTTP 200; login visible, registro no mostraba bloqueo temporal del catálogo                                          |
| Staff `/api/admin/backups` sin sesión                  | HTTP 401, acceso no autorizado rechazado                                                                             |
| URL histórica `barbetheus.vercel.app`                  | Respuesta DEPLOYMENT_NOT_FOUND; utilizar dominios oficiales                                                          |
| Consulta SQL de preflight                              | PostgreSQL 16.16 local: 49 APPLIED en base completa; cuatro PENDING (0046–0049) en base de prueba migrada hasta 0045 |
| Ledger, backup, variables reales, Stripe TEST externo  | Pendientes de acceso autorizado; no inferir su estado a partir del health                                            |

La respuesta HTTP no prueba flujos autenticados, MFA, aislamiento real de producción, integridad de la base o funcionamiento de Stripe. La evidencia local anterior se conserva en F02_12_01_LOCAL_CERTIFICATION.md. El dashboard privado de Vercel requiere inicio de sesión.

## 1. Supabase: diagnóstico de solo lectura

1. Confirmar el proyecto correcto y su versión PostgreSQL con el titular de la cuenta.
2. Ejecutar en SQL Editor `SQL_F02_13_PRODUCTION_PREFLIGHT.sql`. Solo usa catálogos y el ledger de nombres de migración, en transacción READ ONLY. No requiere copiar datos de clientes ni contraseñas. Si falta `public._migrations`, detener y reconciliar esquema e historial; no completar el ledger manualmente.
3. Guardar resultados de APPLIED/PENDING/UNKNOWN_LEDGER_ENTRY, RLS, permisos de roles públicos y triggers. Si el último archivo aplicado fuera 0045, serían cuatro migraciones pendientes; no asumirlo sin consulta. No aplicar una lista de migraciones en bloque ni cambiar RLS para que pase el diagnóstico.
4. Revisar discrepancias de esquema y permisos; preparar plan específico, con aprobación independiente, para migraciones faltantes en orden. Probar primero en una copia restaurada aislada y verificar el ledger tras ejecutar el migrador del repositorio. No ejecutar seeds en producción.

## 2. Respaldo antes de cualquier actualización

- En Supabase, verificar disponibilidad, estado, fecha, retención y mecanismo de recuperación del backup gestionado/PITR según el plan. Registrar evidencia sin datos personales. No asumir que está disponible.
- Obtener una copia consistente previa al cambio, según el método documentado para el servicio y la versión de PostgreSQL. Si se usa un dump lógico independiente, usar cliente compatible (preferentemente misma versión mayor), conexión TLS validada, cifrado y almacenamiento de acceso restringido; verificar checksum y restaurar en una base separada. No volcar secretos a logs ni guardar dumps en Git.
- Si existen archivos de Supabase Storage, el backup de BD no contiene los objetos; planificar su copia y verificación independiente. Verificar también otros activos externos y configuración necesaria para recuperación.
- No habilitar el worker de F02.08 para esta primera copia: depende de que la migración 0046 ya exista. Consultar F02_08_DISASTER_RECOVERY.md. No activar flags antes de verificar que la restauración funciona y aprobar el entorno separado del worker.
- Registrar fecha UTC, ID o checksum de copia, versión de PostgreSQL, destino de recuperación aislado y resultado de comprobaciones de tablas y datos. No restaurar sobre producción sin autorización específica. Ante incidentes, detener escrituras del componente afectado y evaluar rollback con la copia verificada.

## 3. Vercel: auditoría de variables sin imprimir valores

Revisar configuración Production del proyecto y las superficies SaaS y Staff; comprobar que el deployment seleccionado corresponde al commit esperado. `pnpm audit:production-env` analiza únicamente las variables del proceso que lo ejecuta; no descarga ni verifica por sí mismo las variables privadas de Vercel. Ejecutarlo solo en contexto seguro con una copia de entorno autorizada (no commitear ni enviar `.env`). Código de salida 1 para faltantes/bloqueos, 2 para revisiones pendientes y 0 si pasan las comprobaciones estructurales. El código 0 no certifica producción ni conectividad. Las variables sensibles jamás aparecen en el reporte.

- Verificar `DATABASE_URL`, TLS y CA cuando se necesite, `JWT_SECRET`, `ENCRYPTION_KEY`, `CRON_SECRET`, `APP_URL`, `STAFF_APP_HOST`, `SAAS_APP_HOST`, cookies seguras y dominio autorizado. Confirmar otras superficies y sus variables si están configuradas. No rotar claves existentes sin plan de recuperación de sesiones/datos cifrados.
- Mantener `SAAS_BILLING_ENABLED=false`, `SAAS_STRIPE_TEST_ENABLED=false`, `SAAS_STRIPE_BILLING_TEST_ENABLED=false`, `BACKUP_REQUESTS_ENABLED=false`, `BACKUP_WORKER_ENABLED=false` durante este preflight. Los flags de backup se habilitarían solo con aprobación y configuración separada.
- No colocar secretos del piloto TEST SaaS ni del worker de backup en el entorno web de producción. No confundirlos con los pagos de citas de las barberías: no modificar ni activar su proveedor actual.
- Revisar cron, logs, alertas, MFA, módulos de pagos vigentes y variables de integración según `.env.example`. Confirmar manualmente la configuración real; no compartir valores secretos. Una futura modificación de entorno requiere redeploy controlado y repetición de smoke tests.

## 4. Stripe TEST (local)

El piloto SaaS F02.11 requiere `NODE_ENV !== production`, bandera explícita, clave TEST y una base local dedicada `barber_billing_test_<sufijo>`. Mantenerlo deshabilitado en producción. Seguir F02_11_STRIPE_BILLING_TEST.md con una cuenta TEST independiente, Stripe CLI y datos ficticios. Validar Checkout, renovación, rechazo, reintento, portal, cancelación, reembolso, replay y conciliación. No enviar cargos reales ni tocar Stripe Connect de las barberías. La simulación local aprobada no equivale a integración Stripe TEST externa. Pendiente de configuración segura de credenciales.

## 5. Despliegue y criterios GO/NO-GO

Antes de autorizar actualización de producción: ledger y esquema conciliados, reserva restaurable, variables verificadas, prueba de migración en copia aislada, plan de rollback y aprobación. Después de cualquier cambio autorizado: confirmar health y CI del commit, login por dominio, MFA Staff, dashboard propietario/recepción/barbero, agenda, POS, acceso Staff y aislamiento usando cuentas de prueba autorizadas. Revisar logs por errores y comportamiento de pagos existente sin crear cargos ni contratos reales. Mantener facturación SaaS deshabilitada hasta autorización específica y certificación TEST. Un health HTTP 200 aislado no es criterio de aprobación comercial.
