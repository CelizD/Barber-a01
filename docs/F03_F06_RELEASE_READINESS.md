# BARBERTHEUS — Auditoría integral F03–F06 y preparación de release

Fecha: 22 de diciembre de 2026 (Tijuana). Repositorio: `CelizD/Barber-a01`. Base: `74a51b04d67fbdd5dcfaea12d5160b6430cafbe5`. Esta entrega consolida los desarrollos locales F03.07.02–F06; no altera datos ni proveedores externos.

## Dictamen

**Candidato a revisión de release; NO-GO para producción real.** La aprobación del código y CI no sustituye las certificaciones de infraestructura y operación. La rama del candidato y el PR permiten evaluar el código sin promoverlo a main/producción. No ejecutar seeds, inyecciones sintéticas, restauraciones de laboratorio, ni pruebas de pagos en la base real.

| Área | Evidencia local precedente y criterio |
|---|---|
| F03 infraestructura | Auditor de catálogo, ACL efectivas/por defecto, RLS, roles sintéticos, TLS real local y respaldo cifrado. Ver actas F03.07.02. No certifica Supabase real. |
| F03 pagos y continuidad | Pruebas Stripe TEST con proveedor simulado, webhooks/idempotencia, observabilidad y recuperación; F03.07.03–05 y remediación. Sin cobros reales. |
| F03 integridad y concurrencia | FK compuestas 0056 y serialización de reserva; evidencia anterior de 3 350 solicitudes y carrera 1/23/0. La carga local no establece un SLA real. |
| F04 caja y canjes | Cotización, autorización, canjes transaccionales, aislamiento, reintentos y escáner. Durante esta auditoría se corrigió Permissions-Policy: cámara disponible sólo en el documento owner y navegación completa al login/logout/portal. Micrófono y geolocalización siguen denegados. Prueba de política Chromium sin reemplazarla; flujo de cámara simulado, hardware pendiente. |
| F05 campañas | Planes, segmentación, consentimiento, idempotencia, estado de proveedor simulado, cancelación y recuperación; migración 0057. |
| F06 analítica | Métricas, CSV seguro, conciliación, monedas, plan y permisos Staff/owner; migración 0058. No atribuye ingresos a campañas ni certifica estados contables externos. |
| Auditoría acumulada | Ver resultado final de esta ejecución al pie; las evidencias de cada fase son históricas y sus cantidades no se suman como si fueran pruebas nuevas. |

## Hallazgos y acciones

- La política global negaba cámara aun tras iniciar sesión; se restringe la excepción a `/dashboard/owner`. Login, alta y salida de sesión realizan navegación de documento porque una transición SPA no sustituye la política HTTP del documento inicial.
- El workflow ahora ejecuta también los controles Node del auditor de infraestructura y la integración de catálogo sobre una BD separada; roles anon/authenticated sintéticos sin privilegios elevados.
- La migración 0056 rechaza las referencias históricas entre barberías y la transacción revierte: no se deben reparar filas de producción automáticamente ni desactivar restricciones. Se validó migración 55→58 en fixture y replay de las 58 migraciones.
- Las conexiones disponibles de Supabase y Vercel no permitieron identificar los proyectos propios de BARBERTHEUS. El filtro Vercel por nombre y por repositorio no devolvió coincidencias; no se consultaron ni modificaron datos de otros proyectos. Identidades y entornos siguen pendientes.

## Secuencia segura de liberación (operador autorizado)

1. Confirmar proyectos, dominios, pertenencia y separación preview/producción; verificar permisos mínimos, inventario de cuentas demo sin revelar credenciales y exclusión de fixtures. Confirmar rotación, almacenamiento y aislamiento de secretos sin colocarlos en Git ni en logs.
2. Auditar metadatos y configuración estructural con `scripts/infra-audit-local.mjs` según su guía; para producción ejecutar sólo las consultas de lectura de `docs/SQL_F03_07_02_LOCAL_INFRA_AUDIT.sql` con rol autorizado. Revisar ACL por defecto, RLS, roles/bypass y ledger. Verificar TLS con CA y hostname real tanto para pooler como DIRECT_URL. No usar el modo --database local contra cloud.
3. Antes de cualquier DDL, obtener backup protegido y comprobar restauración en destino aislado, incluidos roles, extensiones, ACL y balances; acordar RTO/RPO, ventana, responsable y procedimiento de abortar. Mantener el despliegue anterior disponible. Validar migraciones y paridad del ledger en una copia autorizada, reconciliar referencias 0056. No aplicar sobre un esquema divergente; no usar seed ni SQL de creación total en la base existente.
4. Con CI remoto aprobado y preflight conforme, aplicar por migrador 0056, 0057 y 0058 en orden usando conexión directa con TLS, registrar resultados sin secretos, volver a comprobar 58 migraciones, integridad/ACL y conciliación financiera. No correr migradores concurrentes. Detenerse ante cualquier error; no forzar migración o restauración sobre una BD activa.
5. Desplegar preview con proveedores sandbox y flags sensibles apagados, validar TLS HTTP, cookies, RBAC/MFA, aislamiento, rutas nuevas, CSV, cámara física/múltiples dispositivos, notificaciones y tareas programadas; comprobar límites de plataforma y carga sustitutiva realista.
6. Verificar health, readiness, alertas y runbook en operación; realizar un corte controlado sólo después de autorización explícita, smoke de sólo lectura y evidencia. Ante degradación, pausar tareas y tráfico, volver a versión compatible si procede; restaurar DB exclusivamente mediante decisión del responsable y después de preservar transacciones nuevas. No activar cobros, reembolsos ni campañas reales hasta sus pilotos aprobados.

No se fijan presupuestos de SLA, RPO/RTO o volumen sin aprobación del propietario. La vulnerabilidad moderada transitiva de desarrollo, si continúa, se gestiona como riesgo documentado y se actualiza con pruebas sin forzar dependencias incompatibles.

## Resultado final de esta ejecución

Entorno: Node 22.24.0, pnpm 12.21.0 y PostgreSQL 16.16 (fixtures aislados, sandbox).
- ESLint inicialmente rechazó el enlace nativo necesario por Permissions-Policy; se agregó una excepción de una sola línea justificada. ESLint completo reejecutado: exit 0.
- Vitest: 85 archivos aprobados, tres omitidos por configuración; 388 pruebas aprobadas y cuatro optativas omitidas en la suite principal. Las optativas se ejecutaron separadamente: integridad core (3), respaldo/restore (1), Stripe simulado (1), Staff billing en schema 45, 48 y completo (3), todas aprobadas.
- Node auditor: 33/33; catálogo PostgreSQL con defectos controlados y retirada: 1/1. Migración 55→58 y replay: exit 0.
- Build Next 15.5.31: 96/96 páginas; TypeScript exit 0.
- Playwright Chromium: 27/27, sin reintentos; permiso de cámara comprobado en documento real antes/después de login/logout. Dispositivo físico no certificado.
- Continuidad focal: 14/14; simulacro detectó cron crítico, reconciliación, parada/recuperación PostgreSQL (HTTP 503→200), aplicación caída y denegación del endpoint Staff no autenticado.
- pnpm audit: cero altas/críticas; una moderada transitiva de dev (esbuild). Auditoría sólo de producción: ninguna vulnerabilidad conocida en el resultado obtenido.
- Escaneo de archivos cambiados: sin claves de producción detectadas por patrones; URLs de Supabase detectadas son fixtures falsos en tests. Sin .env, credenciales, dumps, archivos de backup, certificados ni clústeres en la entrega. Este control no reemplaza un escáner de secretos histórico.
- Prueba de carga standalone: exit 0. 3 350 solicitudes de carga normal, cero inválidas; 100 concurrentes p95 2,82 s, 1 500 solicitudes sostenidas a concurrencia 25 p95 665 ms. Carrera por el mismo turno: 1 aceptada, 23 conflictos, 0 errores de servidor; saturación deliberada y recuperación HTTP 503→200; 100/100 peticiones tras recuperación. No certifica SLA ni escala de producción.
