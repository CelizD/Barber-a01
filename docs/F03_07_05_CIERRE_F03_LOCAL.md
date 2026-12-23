# F03.07.05 — Auditoría integral y acta de F03 (laboratorio local)

Fecha: 22 de diciembre de 2026. Repositorio CelizD/Barber-a01, base
`74a51b04d67fbdd5dcfaea12d5160b6430cafbe5` más los cambios locales
F03.07.02–F03.07.05. No es una auditoría de los recursos remotos: no se
publica código, no se despliega, no se activa Stripe ni se procesa dinero real.

## Criterios y trazabilidad

| Bloque | Evidencia |
| --- | --- |
| F03.01–F03.05 | Documentación y regresión: soporte, interfaz, sesiones, cuentas y notificaciones. |
| F03.06.01–07 | Baseline, índices, caché, CPU/memoria, observabilidad, carga y QA: documentación F03.06. |
| F03.07.01 | Seed local con confirmación explícita y guardas de entorno; base original. |
| F03.07.02 | Catálogo PostgreSQL 16.16, ACL/RLS, TLS verificado, respaldo/restauración y demos: acta/evidencias locales. |
| F03.07.03 | Stripe TEST simulado con proveedor falso e integración PostgreSQL: no certifica cuenta externa. |
| F03.07.04 | Continuidad: sonda independiente, monitor Staff, cron/payment/backup; ejercicio de interrupciones. |
| F03.07.05 | Consolidación y reejecución local: evidencia separada por control y estado. |

## Integridad de datos

Nuevo auditor `scripts/f03-07-05-integrity.ts`: consulta agregada de solo
lectura con timeout y validación estricta de base de laboratorio. No exporta
identificadores, tokens, PII ni importes individuales. Ejecutar contra una
base de seed desechable y loopback:

```bash
F03_INTEGRITY_CONFIRM=DISPOSABLE_LOCAL_DATABASE node --import tsx scripts/f03-07-05-integrity.ts
F03_INTEGRITY_CONFIRM=DISPOSABLE_LOCAL_DATABASE F03_INTEGRITY_INTEGRATION=true pnpm exec vitest run tests/f03-07-05-integrity.test.ts
```

11 controles agregados sin diferencias en el seed. Se revisaron seis citas,
dos ventas y sus subtotales/total sin cupones. Las ventas demo históricas no
contienen efectivo recibido/cambio, líneas de producto, recibos, vínculos
con proveedores o movimientos del libro financiero; cero filas en un control
no es una certificación de ese flujo. Para éstos usar las pruebas de
negocio, reconciliación y pagos, no inferir que el seed cubre todo.

Se inyectaron deliberadamente dos anomalías en una transacción de fixture y
se revirtió: incremento de un centavo y referencia a una sucursal de otra
barbería. El auditor detectó ambas. **Hallazgo de defensa en profundidad:**
la identidad SQL privilegiada pudo escribir la referencia de otra barbería
porque la FK de sucursal referencia el ID, no el par (tenant_id, id). No
equivale a demostrar acceso por un cliente HTTP ni por anon/authenticated;
los controles de aplicación y ACL deben continuar. Requerir diseño, datos
históricos verificados y migración de FKs compuestas/controles equivalentes
antes de aprobar producción. El auditor local no modifica datos ni
auto-repara inconsistencias; el único cambio artificial fue revertido.

Nueva prueba Chromium del panel de continuidad: anónimo 401, dueño 403,
Staff sin MFA no obtiene 200, MFA válido y panel visible, Cache-Control
private/no-store, señales agregadas sin IDs y sin excepciones JS.

## Resultados de ejecución

Los resultados y sus condiciones se registran en `docs/evidence/F03_07_05/`.
Las pruebas de fallo son específicas de bases aisladas. PostgreSQL 16.16,
55 migraciones, credenciales sintéticas efímeras y loopback. No se trasladan
bases, secretos o respaldos con datos en el paquete final.

- Regresión Vitest iniciada sobre F03.07.04: 380 aprobadas, cero fallos, dos opt-in omitidas. Los dos casos nuevos F03.07.05 se verificaron aparte, incluyendo PostgreSQL real. Stripe TEST simulado: 17 casos focales aprobados (incluye pruebas de regresión), backup/restore cifrado: 1 integración aprobada. Catalogo real ACL/RLS: 1 aprobado.
- ESLint completo, TypeScript completo y revisión estática final de nuevos archivos: salida 0. Auditoría de dependencias de producción actual: 0 avisos reportados de cualquier severidad; no certifica ausencia de fallos desconocidos. Auditoría de todas las dependencias: 0 altas/críticas, 1 moderada en esbuild, asociada al servidor de desarrollo. No exponer dev-server a redes no confiables; actualizar/remediar la dependencia de desarrollo cuando exista una ruta compatible.
- Playwright Chromium: 21/21, sin reintentos, incluyendo panel nuevo, cinco roles, reserva pública, caja/efectivo, sesiones, notificaciones, soporte y autorización. Ejecutado sobre el build previo F03.07.04, sin cambios en runtime de aplicación en F03.07.05.
- Carga real: 3350 peticiones normales (100, 250, 500, 1000, 1500), sin errores 5xx, transporte ni respuestas inválidas; carga recuperada 100/100. P95 de 569, 904, 1386, 3148 y 898 ms respectivamente, con 10, 25, 50, 100 y 25 workers. Se ejecutó mientras otras pruebas ocupaban el mismo host: no es SLA.
- Carrera de reservas: 1 HTTP 201, 23 HTTP 409, dos reservas independientes 201, limitador 400/429 como previsto, tres citas y tres clientes, sólo una cita en la franja disputada. Saturación artificial: cinco conexiones bloqueadas, salud 503, 11 respuestas 500 esperadas en las peticiones contendidas, al liberar el lock salud y disponibilidad 200. Reanudación verificada y carga posterior 100/100.
- Recompilación final Next.js 15.5.31: salida 0, 96/96 páginas estáticas, lint y tipos integrados.
- Staff facturación: tres variantes SQL (45+50–52, 48+50–52 y 49+50–52), 1/1 en cada etapa; esquema incompleto falla cerrado.
- Continuidad: cron obsoleto detectado CRITICAL, reconciliación ABANDONED sin reejecución, PostgreSQL detenido 503 y reiniciado 200, app detenida detectada con base UP. No se afirma estado verde cuando faltan registros de cron/respaldos.

## Pendientes vinculantes de producción (NO-GO)

1. Verificar en Supabase real los grants efectivos, RLS, usuarios, TLS
   verify-full, secretos, cuentas demo y permisos de ejecución; revisar
   independencia y rotación de entornos.
2. Remediar el hallazgo de FK compuesta o control equivalente; verificar
   todas las referencias multi-tenant y las rutas de escritura privilegiadas
   con datos históricos y pruebas negativas.
3. Certificar Stripe TEST con una cuenta independiente, claves exclusivamente
   test, eventos realmente entregados, reconciliación integral y pruebas de
   repetición. Mantener LIVE y dinero real deshabilitados.
4. Verificar Vercel/Supabase reales: env vars, TLS, separación preview/prod,
   políticas de acceso, rutas, logs, trazas y calendario de cron. Confirmar
   cuotas, configuración y tiempos de ejecución.
5. Configurar guardia y monitor externo (disponibilidad, errores críticos,
   colas, pagos/webhooks, cron y backups), escalamiento y prueba de entrega
   de alertas. No se enviaron alertas reales.
6. Respaldos externos cifrados, restauración independiente autorizada y
   RPO/RTO medidos; comprobar capacidad, observabilidad y recuperación de
   producción con datos anonimizados.
7. CI remoto y revisión humana de cambios: publicar únicamente bajo
   autorización posterior, corregir fallos antes de fusionar. No se
   ejecutó GitHub Actions en esta fase.

El cierre de laboratorio no implica aprobación de producción ni de
contabilidad, conciliación bancaria o cumplimiento fiscal real.


## Dictamen de cierre

F03.07.05: auditoría de laboratorio concluida, con cierre formal de F03
**exclusivamente local y condicionado** al listado NO-GO de producción.
Las pruebas operativas, funcionales y financieras sintéticas resultaron
aprobadas; el aislamiento por aplicación/ACL fue ejercitado, pero la
integridad referencial privilegiada no está completamente certificada.
No se considera un cierre de seguridad de producción ni se autoriza el paso
a proveedores reales. Revisar la migración de FKs y la evidencia externa
antes de solicitar un release. No hay cambios en GitHub, main, Vercel
ni Supabase.

### Addendum posterior

La repetición final de carga detectó interbloqueos de exclusión en las reservas
(1 HTTP 201 y 23 HTTP 500). No duplicó la cita, pero invalidó ese criterio de
rendimiento. La remediación posterior y su evidencia se documentan en
[F03_LOCAL_REMEDIATION.md](F03_LOCAL_REMEDIATION.md); la migración 0056 reemplaza
el hallazgo de referencias centrales únicamente dentro del alcance probado.
El acta original permanece como evidencia histórica, no como prueba de la
segunda ejecución ni certificado de producción.
