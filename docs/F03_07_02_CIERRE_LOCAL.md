# F03.07.02 — Acta de cierre técnico local

**Base:** `CelizD/Barber-a01@74a51b04d67fbdd5dcfaea12d5160b6430cafbe5` (F03.07.01). Fecha: 22 diciembre 2026 (Tijuana).
**Ámbito:** exclusivamente instancias locales desechables, datos sintéticos. Sin publicación, PR, merge, conexión a Supabase/Vercel o activación de proveedores.

## Instalación reproducible y controles
- PostgreSQL 16.16 compilado desde la distribución oficial; SHA-256 cotejado con el archivo de checksum oficial. Prefijo local de usuario `setup/pgsql16`, sin root, extensiones btree_gist y pgcrypto. Servidor y clientes pg_dump/pg_restore 16.16.
- Clúster de prueba con autenticación SCRAM, escucha solo IPv4 loopback, puerto 55432, sin socket Unix; clave/certificado de prueba y contraseña aleatoria no incluida en el entregable.
- TLS real: `psql` con `sslmode=verify-full` y CA local válida confirmó TLS 1.2/1.3; nombre de host distinto rechazado. No equivale a verificar el CA o conexión real de Supabase.
- Aplicadas las 55 migraciones sobre BD limpia; segunda ejecución omitió las 55 sin duplicados. Los cinco seeds locales autorizados completaron (sandbox).
- Consulta de catálogo real en transacción REPEATABLE READ READ ONLY. Cero tablas sin RLS, grants PUBLIC, grants efectivos anon/authenticated, roles elevados, CREATE de esquema, secuencias accesibles, SECURITY DEFINER expuestas ni ACL por defecto inseguras en la base estándar.
- Prueba de integración real: inyección controlada de tabla sin RLS, concesiones por columna/PUBLIC, secuencia, función SECURITY DEFINER y ACL por defecto; todos los controles correspondientes bloquearon. Eliminación de los defectos sintéticos y nueva confirmación en verde.
- Segunda instancia local independiente con grants predeterminados estilo Supabase ANTES de las migraciones: 55/55 migraciones; cero grants efectivos sobre tablas existentes, 8 concesiones predeterminadas detectadas como BLOCK. Tras revocarlas en esta instancia, el control volvió a PASS. **No demuestra que las concesiones predeterminadas reales estén revocadas; comprobar antes de nuevas migraciones de producción.**
- Inventario real de fixtures: 6 candidatos activos y 2 barberías demo, cantidades esperadas. No se inspeccionaron ni imprimieron hashes/TOTP, ni se borraron registros.
- Recuperación de respaldo: prueba de integración existente aprobada (creación de dump, cifrado, restauración aislada, metadato de recuperación y rechazo de destino no vacío). Adicionalmente el worker real respaldó y restauró la BD completa migrada: se confirmó integridad, 55 migraciones restauradas, conteos iguales: 2 barberías, 6 usuarios, 6 citas, 2 ventas. El restore descarta privilegios/owners para portabilidad; no certifica roles de producción ni RTO/RPO.
- Al terminar el auditor de la BD completa produjo 10 PASS, 0 BLOCK, 3 REVIEW deliberados: fixtures esperados, metadatos no equivalen por sí solos a archivos/recuperación y TLS del comando auditor local deshabilitado (handshake TLS se probó separadamente). Código de salida 2 correcto.
- Los snapshots de producción/preview se probaron exclusivamente con valores sintéticos; no se ha certificado la identidad de proyectos, secretos, acceso, backups, dominios ni TLS de la infraestructura real.

## Pruebas y evidencias
Se incluyen los archivos fuente del auditor e integración, las salidas sin secretos de pruebas y los manifiestos resumidos. El resultado del catálogo no incluye datos de clientes, URLs reales, valores de credenciales ni archivos de backup. No se incluyen clústeres, roles, certificados ni claves.

## Reproducción
En un checkout limpio de la base indicada, con PostgreSQL 16 y clientes del mismo major, crear un clúster dedicado local y una BD nueva con nombre `barber_release_test_<sufijo>`. No usar túneles ni datos reales. Crear roles sintéticos anon/authenticated sin login ni privilegios elevados. Configurar variables de fixture sandbox, migrar, sembrar y ejecutar:

```bash
node --experimental-strip-types --test tests/infra-audit-local.test.mjs tests/infra-audit-existing-controls.test.mjs
# Las siguientes variables son opt-in solo en una instalación descartable ya migrada y sembrada:
INFRA_AUDIT_CONFIRM=DISPOSABLE_LOCAL_DATABASE INFRA_AUDIT_INTEGRATION=true INFRA_AUDIT_WRITE_TEST_CONFIRM=DISPOSABLE_FIXTURE_ONLY \
  node --test tests/infra-audit-db.integration.test.mjs
INFRA_AUDIT_CONFIRM=DISPOSABLE_LOCAL_DATABASE node scripts/infra-audit-local.mjs --database
CI=true BACKUP_INTEGRATION_TEST=true RELEASE_DB_CONFIRM=DISPOSABLE_EMPTY_DB pnpm exec vitest run tests/backup-recovery.integration.test.ts
```

El test de integración escribe y retira defectos deliberados únicamente en una instancia aislada autorizada, no en producción. El SQL auditor es de solo lectura. Ver instrucciones ampliadas en docs/F03_07_02_INFRASTRUCTURE_AUDIT_LOCAL.md.

## Resultado de regresión
- Auditoría estática y controles existentes: 33/33 pruebas Node aprobadas.
- Auditoría de catálogo PostgreSQL real: 1/1 prueba de integración aprobada.
- Regresión Vitest: 372 aprobadas, 1 omitida por opt-in; esa prueba de backup/restore se ejecutó separadamente y aprobó. Ningún fallo en ambas ejecuciones.
- ESLint y TypeScript: salida 0. ESLint dirigido a la prueba nueva: salida 0.
- Dependencias: pnpm install --frozen-lockfile completado.

- Build de producción Next.js 15.5.31: salida 0; 96/96 páginas estáticas generadas.

- E2E Playwright: 20/20 aprobadas, salida 0. Chromium alternativo local 158.0.8127.0 porque la descarga del navegador oficial de Playwright estaba bloqueada; únicamente se usó una configuración temporal local no incluida en el entregable.

## Dictamen de cierre
**F03.07.02 CERRADA TÉCNICAMENTE EN LOCAL.** No hay bloqueos en las pruebas de infraestructura del laboratorio tras remediar el fixture de ACL por defecto. Las tres revisiones del auditor quedan explicadas y documentadas, no son certificación de producción. Queda pendiente la auditoría con evidencias reales de Vercel y Supabase (incluyendo identidad y separación de proyectos, metadatos de secretos, permisos predeterminados, cuentas demo reales, conexiones TLS y respaldos/recuperación). No se modifica el estado de ramas, PR ni CI remoto. No se autoriza producción con este documento.
