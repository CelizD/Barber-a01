# BARBERTHEUS — F03.07.02: auditoría de infraestructura (local)

**Base revisada:** CelizD/Barber-a01 @ 74a51b04d67fbdd5dcfaea12d5160b6430cafbe5 (F03.07.01 integrada).

**Dictamen inicial (primera ejecución):** verificación offline parcial aprobada; **NO-GO para certificar producción**. La evidencia posterior y el acta local se encuentran en [F03_07_02_CIERRE_LOCAL.md](F03_07_02_CIERRE_LOCAL.md). Este paquete no modifica GitHub, Vercel, Supabase, usuarios, credenciales, pagos ni migraciones. No se descargaron datos de producción. No se verificó una cuenta real de ningún proveedor.

## Hallazgos de revisión inicial (históricos)

La verificación real de TLS local, pg_dump/pg_restore y permisos con PostgreSQL 16 se completó posteriormente; véase el acta de cierre.

| Control | Observación |
|---|---|
| Historial | El preflight F02.13 enumera 49 migraciones, mientras que el repositorio llegó a 0055. El nuevo auditor obtiene el manifiesto del directorio local y compara el conjunto completo, detectando faltantes, duplicados y entradas desconocidas. No reescribe el ledger. |
| RLS y permisos | 0044, 0054 y 0055 establecen protección del Data API sobre sus objetos respectivos; el servidor utiliza un rol confiable, por lo que RLS no sustituye la autorización por tenant en las APIs. La consulta nueva inspecciona todas las relaciones public, grants PUBLIC y efectivos anon/authenticated (incluidos por columna), secuencias, CREATE de esquema, roles elevados, SECURITY DEFINER y ACL por defecto explícitas. |
| TLS | El helper real devuelve rejectUnauthorized=true para Supabase por defecto, pero DATABASE_SSL=false desactiva esa protección. El auditor bloquea dicha configuración, parámetros ambiguos y conexiones directas por puerto 6543. La prueba no realiza handshake PostgreSQL ni verifica certificados remotos. |
| Secretos | El preflight original verifica longitud mínima, no igualdad entre secretos ni todos los destinos DIRECT_URL/preview. El auditor nuevo revisa separación básica de propósito y de ambientes; no imprime valores, ni garantiza entropía o detecta todos los secretos públicos. |
| Demo | La consulta cuenta candidatos por los seis correos de fixture de seed.ts y los dos slugs de demo, incluyendo activos. Un identificador coincidente no demuestra que una cuenta sea peligrosa. No consulta hashes/TOTP, no realiza login, desactivación o borrado. No prueba ausencia de otros fixtures. |
| Backup | Los metadatos recientes de COMPLETED con evidencia de archivo y restore son necesarios, no suficientes. Se probó cifrado/descifrado real de bytes sintéticos con el módulo existente, detección de alteración, clave errónea y no sobrescritura. No se ejecutó pg_dump/pg_restore ni se restauró PostgreSQL en esta fase. |
| Separación | Se prueban host/app URL, proyectos o identidades heurísticas de DB, secretos, sandbox, flags y variables de worker aisladas sobre snapshots ficticios. No se verificó el estado efectivo de las cuentas o deployments. |

## Aplicar en local

Descomprimir este ZIP sobre un **checkout limpio** de Barber-a01 en la base indicada. El ZIP de cierre contiene el auditor, pruebas y documentación actualizada; sustituye únicamente los archivos correspondientes a esta fase si ya se aplicó su versión preliminar. No publicar ni fusionar automáticamente.

Desde la raíz:

```bash
node --experimental-strip-types --test tests/infra-audit-local.test.mjs tests/infra-audit-existing-controls.test.mjs
```

Las pruebas usan Node >=22 con type stripping; en esta ejecución se utilizó Node 24.24.0. Los archivos TypeScript ya existentes se importan directamente desde el repositorio. No se instalan dependencias para estos tests. Las pruebas no contactan proveedores ni PostgreSQL.

### Revisión de snapshots declarados

```bash
node scripts/infra-audit-local.mjs --snapshots /ruta/privada/snapshots.json
```

El JSON debe tener objetos `production` y `preview`, con claves de entorno y valores string. No incluir archivos con secretos en Git ni ChatGPT; usar solo valores sintéticos para ensayos. Para un análisis real, tratar la copia como material sensible, restringir permisos y eliminarla según el procedimiento autorizado. El archivo no se carga automáticamente desde .env y no se envía a terceros. El CLI emite exclusivamente controles y estados PASS/BLOCK/REVIEW, sin URLs, correos ni valores secretos. PASS significa estructural; no es prueba de Vercel. La comparación de identidad de DB es heurística y puede no detectar alias u otros proxys. Revisar manualmente proyectos, regiones, credenciales, TLS y scopes con evidencias privadas.

### Auditoría PostgreSQL local pendiente

Requisitos: PostgreSQL 16, psql, pg_dump, pg_restore y dependencias del proyecto disponibles. Usar instancia local desechable sin túneles ni datos reales; crear una base nueva `barber_release_test_<sufijo>` o `barber_infra_test_<sufijo>`. Para pruebas representativas de Supabase, crear roles sintéticos anon/authenticated sin login, BYPASSRLS ni privilegios elevados en el clúster desechable antes de migrar; simular los grants por defecto de forma controlada y revisar su resultado. No ejecutar esos pasos sobre infraestructura real.

Usar el validador integral existente con `barber_release_test_<sufijo>` y `RELEASE_DB_CONFIRM=DISPOSABLE_EMPTY_DB`; exige base vacía, aplica todas las migraciones, prepara fixtures, ejecuta restauración y E2E. Consultar docs/F02_12_RELEASE_VALIDATION.md y docs/F02_08_DISASTER_RECOVERY.md. Después:

```bash
export NODE_ENV=test
export INFRA_AUDIT_CONFIRM=DISPOSABLE_LOCAL_DATABASE
export PAYMENTS_MODE=sandbox
export NOTIFICATIONS_MODE=sandbox
# DATABASE_URL: URI local explícita de la base desechable ya migrada (sin query ni fragmento).
node scripts/infra-audit-local.mjs --database
unset INFRA_AUDIT_CONFIRM
```

El auditor establece libpq en loopback numérico con variables filtradas, opciones de read-only y timeout. El SQL usa una transacción repetible estrictamente de solo lectura y finaliza con ROLLBACK. Verifica current_database(), versión 16 y read_only. Si el cliente carece de catálogos/tablas requeridos falla con código 1; si faltan ambos roles representativos, señala REVIEW. No ejecutar el SQL sin la guardia. El operador debe asegurar que no exista túnel remoto; loopback no demuestra ausencia de túneles. Los controles de RLS no incluyen otros esquemas ni todos los posibles caminos SET ROLE/reutilización de service_role. La consulta no sustituye pruebas de aislamiento de API.

Códigos del CLI: 0 sin BLOCK/REVIEW; 1 bloqueo/error; 2 revisión pendiente. Para backup la antigüedad propuesta es 24 h para copia y 7 días para restauración; no implica SLA. Una base con fixtures de demo y sin backup real debe emitir REVIEW/BLOCK, correctamente.

### Recuperación

Con la instancia desechable y las herramientas PostgreSQL 16 disponibles, el validador integral ejecuta tests/backup-recovery.integration.test.ts. Esta prueba genera un dump real y restaura en una BD nueva. Verificar también roles/grants (el restore usa --no-privileges), extensiones, reconciliación y almacenamiento independiente; las pruebas de cifrado de esta fase no los acreditan.

## Evidencia local (22 dic 2026)

- 30 casos del auditor (destinos inseguros, configuración, permisos clasificados a partir de catálogos simulados, manifest, backups y datos demo).
- 3 casos usando los módulos exactos db-ssl.ts y archive.ts de la base indicada: política TLS, modo de libpq y cifrado real de bytes sintéticos/detección de alteraciones.
- Total 33/33, 0 fallos. Se adjunta salida del ejecutor Node.
- No estaban disponibles psql, postgres, pg_dump, pg_restore ni Docker en el entorno de ejecución. Por tanto, la consulta de catálogo preparada no fue ejecutada contra PostgreSQL; no se verificó RLS real ni recuperación de una BD en esta fase. Tampoco se ejecutó CI remoto ni build completo.
- No se consultó ni modificó configuración real de Vercel o Supabase. Queda pendiente la ejecución en la instancia desechable, después una autorización específica para evidencias operativas de producción de solo lectura.

**Esta evidencia offline fue complementada en F03_07_02_CIERRE_LOCAL.md. No promover a producción sin certificación externa independiente.**
