# F04.20 — Consolidación y QA local (2026-12-23)
**Estado: remediación local; NO-GO para publicación o piloto hasta superar los gates.**
Base: F04.19 (SHA-256 00ade12e84f430f9ef65183ecc29f57b7e14d07c24b6046f75044dca17f22e96).
PR #67: main 74a51b04d67fbdd5dcfaea12d5160b6430cafbe5; head 21f3e83744f0a30e3d7ee8219484169a3adbeba1. Su CI #139 es anterior a F04.
## Cambios
- Recuperados los 18 archivos del ultimo commit F02.08 y tres archivos de configuración; hashes Git verificados. Dos merges locales (worker y R2) sin conflicto. Los demás 18 archivos F04 modificados entre F04.01 y F04.19 y otros cuatro archivos de F04.20 coinciden con su base remota verificada antes de modificar. No es un clon completo ni se certificó el hash de todo el árbol remoto; publicar solo el delta revisado contra el HEAD real, no reemplazar todo el repo.
- Staff: conserva maintenance:write, las credenciales exclusivas de lectura, validación de exportaciones y recordatorios de cierre. Rechaza credenciales de descarga reutilizadas si están configuradas junto a trabajador.
- R2: valida lista y paginación; rechaza duplicados. Antes de borrar exige dos archivos COMPLETED coincidentes en metadatos, re-descargados y verificados SHA-256. Si no hay dos, no borra; con hash inválido falla cerrado. No borra archivos sin registro/metadata coincidente. Se mantiene finalización antes de retención y error de retención sin invalidar el respaldo completado.
- Stripe: fixture de simulación usa el secreto de prueba requerido; mantiene bloqueo en producción. Sin pagos reales.
- Registro: canje atómico condicionado a límites/expiración y al snapshot de plan, tipo y valores monetarios validados; si cambian, se revierte el registro.
- Nómina: el reporte del dueño muestra períodos pendientes consecutivos; el primer pago conserva el filtro y pagos posteriores continúan desde el último fin, con límite anterior exclusivo. POST requiere vista previa vigente de período e importe. Bloquea bajo lock de tenant y barbero, recalcula dentro de la transacción y bloquea cobros PENDING_LINK en el período. Auditoría y liquidación en la misma transacción. Reintentos viejos no generan nuevos pagos. Reporte del barbero conserva histórico. UI muestra período e importe, error, actualización y bloqueo de botones mientras procesa.
- Mantiene 0059, añade pruebas negativas para las ocho FK y SET NULL; test de nómina PostgreSQL cubre solicitudes simultáneas, consecutivas, pendientes, monto modificado, tenant cruzado. CI localmente modificado para ejecutar las nuevas suites. No ejecutado en GitHub.
## Evidencia local
- Node v24.24.0: 73 pruebas independientes (0 fallos, 0 omitidas), comando:
  node --experimental-strip-types --test tests/local/*.mjs scripts/validate-tenant-export.test.mjs tests/infra-audit-local.test.mjs tests/infra-audit-existing-controls.test.mjs
- 10 archivos TS modificados pasaron parseo independiente (Node stripTypeScriptTypes y vm.SourceTextModule); no es typecheck y no incluye JSX.
- Migraciones numeradas 0001–0059, sin huecos; no ejecutadas.
- Falló instalación offline con pnpm 11.25.0 (no exacta 12.21.0): ERR_PNPM_NO_OFFLINE_META. No se pudieron resolver dependencias desde la caché. No PostgreSQL ni Docker disponibles. Chromium presente, pero no hay build/Playwright funcional.
## Gates pendientes (no inventar resultados)
1. Instalar pnpm fijado, dependencias congeladas; lint, typecheck, Vitest completo, build y Playwright.
2. En PostgreSQL 17 desechable aplicar 0001–0059 y probar la actualización desde copia representativa de 0055. Ejecutar pruebas de aislamiento y nómina, concurrencia POS/agenda/registro. El CI existente usa PostgreSQL 16, no equivale a certificación 17.
3. Nómina: conciliación de liquidaciones históricas (no hay asociación venta-liquidación en el esquema anterior), pagos tardíos de períodos históricos, reembolsos posteriores y política de ajustes. No ajustar automáticamente dinero de barberos hasta definir y certificar esa política. Revisar períodos pendientes históricos y evitar confiar en fechas si datos históricos son inconsistentes.
4. R2 real privado: presupuesto de memoria/red al releer archivos grandes, restauración PostgreSQL 17, retención y permisos reales, jobs RUNNING obsoletos, simulacro y RPO/RTO. Sin pruebas de proveedor externo en esta sesión.
5. Stripe TEST real, Resend sandbox, Staff real, MFA, sesión única, recordatorios persistentes, navegador, UX y carga; consentimiento legal versionado requiere asesoría y decisión; piloto no ejecutado.
6. Publicación agrupada únicamente después de revisión del diff contra rama remota actual y QA. CI verde antes de integrar main; no migraciones productivas ni Stripe LIVE.
Ningún push, PR nuevo, despliegue, modificación Supabase/R2 o pago. F05 no iniciado.
