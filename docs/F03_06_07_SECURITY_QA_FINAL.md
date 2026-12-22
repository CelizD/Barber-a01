# F03.06.07 — Auditoría de seguridad y QA final

**Alcance:** revisión y pruebas defensivas exclusivamente locales sobre PostgreSQL
16 y datos sintéticos. Sin push, PR, despliegues, migraciones de producción ni
acceso a servicios/sistemas reales. No es un pentest independiente, una
certificación de seguridad o un dictamen de infraestructura.

## Hallazgos corregidos

| Hallazgo | Riesgo | Corrección |
| --- | --- | --- |
| Candado Staff habilitado con credenciales incompletas | El control adicional se desactivaba silenciosamente; login/MFA continuaban siendo obligatorios | Flag explícito separado de disponibilidad de credenciales; middleware y API retornan 503 sin secretos; salud sigue disponible. Preflight de ambiente advierte sobre flag/credenciales. |
| Límites de body aplicados después de `request.text()` | Petición grande se materializaba antes de validar y podía agotar memoria; límites por caracteres no por bytes | Lectura UTF-8 acotada por bytes con streams, valida el Content-Length si existe, 413 al exceder, cancela lectura, 400 ante UTF-8/longitud inválidos. |
| `public._migrations` fuera del inventario de protección RLS | Los roles anon/authenticated heredaban permisos con default grants estilo Supabase, pudiendo consultar o modificar el historial | 0054 habilita RLS y revoca acceso directo de PUBLIC y ambos roles si existen; el migrador cualifica el nombre y protege el ledger incluso antes de consultar registros. No reescribe registros ni usa FORCE RLS. |
| Horarios de apertura creados por DDL en tiempo de ejecución | `tenant_opening_hours` heredaba grants de Data API y carecía de RLS después del primer uso | 0055 crea/protege la tabla, preserva datos existentes y elimina la creación en runtime; consultas cualificadas. |

Los límites mantienen el límite previo de 256 KiB para webhook de pagos,
1,000,000 bytes para Stripe Billing, 4 KiB para cotización/compra de productos,
y agregan 1,000,000 bytes para webhook SaaS antiguo y 8 KiB para el gate.
No se reconstruye JSON antes de verificar la firma Stripe. Un proxy o runtime
puede almacenar datos previamente; estos límites acotan la lectura de la
aplicación, no sustituyen límites de tamaño/tiempo en el borde. Otros
endpoints JSON necesitan revisión de presupuestos específicos, en especial
aquellos que admiten imágenes. No se modificaron reglas de cobro, descuentos,
sesiones, comportamiento normal de login ni las defensas de reservas.
Los horarios deben actualizarse después de aplicar 0055; se conserva el
fallback de lectura previo si falta la tabla, pero no se crea desde la API.

La migración 0054 es compatible con una instalación creada por
`scripts/db-migrate.ts` (la tabla debe existir antes de aplicarla). Si en
staging/producción se ejecutaron SQL manualmente y no existe ese ledger,
verificar la historia real antes de aplicar migraciones; no insertar registros
de migraciones supuestos. No se ha verificado todavía la instalación remota.

## Verificación local de PostgreSQL

- Primera base vacía: roles sintéticos anon/authenticated sin privilegios
  elevados, default grants de tablas y secuencias. Con 53 migraciones,
  detectada exposición de `_migrations`; el resto del inventario no mostró
  acceso de esos roles. Vista `loyalty_verified_members` sin grants.
- Actualización local desde 53 a 54 migraciones aprobada.
- Otra base desechable inicial: 54 migraciones desde cero y segunda ejecución
  idempotente. La primera regresión detectó una tabla adicional creada durante
  el uso real de la aplicación, `tenant_opening_hours`, y falló correctamente.
- Se añadió 0055 y se verificó que conserva un horario de prueba existente.
  La ejecución definitiva parte de otra base nueva y contiene 55 migraciones.
- Inventario inicial tras 0054: 105 relaciones (104 tablas, 1 vista).
  La auditoría tras uso real mostró por qué era necesario comprobar también
  la regresión, no solo la base recién creada. El inventario definitivo se
  registra en los resultados al final.
- En el inventario tras 0054, las 104 tablas iniciales tenían RLS; 0 relaciones con grants efectivos
  SELECT/INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER a anon/authenticated,
  0 grants a PUBLIC; consulta real SET LOCAL ROLE a la tabla ledger devuelve 42501.
- No se encontraron funciones SECURITY DEFINER en public en el esquema local
  revisado. El servidor usa rol confiable; esto no demuestra RLS por tenant
  para el propio servidor, y no reemplaza los tests de scope en la API.
- SQL y permisos de la instalación real quedan fuera de esta autorización.

## Seguridad de aplicación

Se revisó middleware de host/CSRF, candado Staff, restricciones de sesión/MFA,
firmas Stripe/Mercado Pago, protección de cron, control de pagos TEST,
transacciones de negocio e inventario de migraciones. La cobertura de
regresión existente incluye aislamiento de tenants, sesiones revocadas,
impersonación solo lectura, tokens de dispositivo, MFA y códigos de
recuperación concurrentes, permisos de Staff/owner/barber/recepción/cliente,
idempotencia de webhooks, contrato de pagos, conciliación y autoridad única
de facturación. Los tests F03.06.05–06 cubren redacción de logs, monitoreo,
carga y reservas concurrentes. Se conserva la distinción entre fallos
inducidos del pool y respuestas de servicio en condiciones normales.

Se añadieron 8 pruebas específicas: límites bytes/streams,
UTF-8/firma intacta, cancelación y longitud, rechazo de webhook/cotización,
gate incompleto y modo deshabilitado, persistencia de horarios e inventario y acceso real a la DB.

## Dependencias y secretos

Inventario local con `pnpm list --prod --depth Infinity --json`: 127 pares
únicos de nombre/versión reportados (incluye directos y transitivos
instalados). 11 directas:

| Paquete | Versión resuelta |
| --- | --- |
| drizzle-orm | 0.44.7 |
| jose | 6.3.1 |
| lucide-react | 0.511.0 |
| next | 15.5.31 |
| otpauth | 9.6.0 |
| pg | 8.23.1 |
| qrcode | 1.5.4 |
| react | 19.3.1 |
| react-dom | 19.3.1 |
| web-push | 4.0.0 |
| zod | 3.25.76 |

No se contactó ningún registry/advisory feed por restricción local;
**no se certifica ausencia de CVE**. No se actualizaron dependencias ni
lockfile. En CI/staging autorizado realizar auditoría actualizada de
dependencias directas/transitivas, incluyendo dependencias de desarrollo,
y resolver hallazgos con pruebas antes de integrar. Revisión local de
archivos versionados: solo `.env.example` entre los patrones de archivos de
credenciales revisados; búsqueda limitada de formatos de claves Stripe live,
GitHub token, Resend y PEM sin coincidencias. No es un escáner integral,
no inspeccionó secretos reales ni todo el historial.

## Criterio de cierre y pendientes

**Auditoría local F03.06.07 ejecutada. NO-GO para habilitar producción sin
las verificaciones externas y de infraestructura pendientes.**

- Ejecutar auditoría de dependencias actualizada y revisar secretos con
  herramientas adecuadas; no es posible con la restricción actual.
- Ejecutar Playwright E2E visual cuando Chromium real esté instalado (el
  lanzador existe, binario ausente en este entorno).
- Ensayar restauración de backup real con `pg_dump` y `pg_restore` en
  bases desechables (binarios ausentes). No confundir tests de archivo con
  restauración integral; mantener la prueba omitida explícitamente.
- Revisar preflight de producción por separado, validar hosts/cookies/TLS,
  proxy que limpia encabezados, permisos de la base real, credenciales
  Staff, flags TEST y workers. Realizar staging con autorización previa.
- Pruebas extendidas de memoria y disponibilidad multiinstancia/externa
  pendientes; F03.06.06 encontró p95 825.5–1118.4 ms a 100 concurrentes
  y respuestas 500 controladas durante saturación inducida.
- No activar cobros reales o aplicar 0054/0055 sin autorización expresa.

### Orden de trabajo F03.06

| Subfase | Estado local |
| --- | --- |
| F03.06.01 Auditoría y métricas iniciales | Realizada |
| F03.06.02 PostgreSQL e índices | Realizada |
| F03.06.03 API, caché y paginación | Realizada |
| F03.06.04 CPU y memoria | Realizada |
| F03.06.05 Monitoreo y observabilidad | Realizada |
| F03.06.06 Carga, concurrencia y estrés | Realizada local |
| F03.06.07 Seguridad y QA final | Auditoría local y pruebas; pendientes explícitos de certificación externa |

## Resultado definitivo — 22 de diciembre de 2026

- PostgreSQL 16.16, 55 migraciones verificadas desde cero y repetidas sin
  duplicados; actualización de la base con 54 migraciones conservó el horario
  existente. Inventario **después de la suite completa**: 106 relaciones,
  105 tablas RLS, 1 vista sin grants, 0 relaciones desprotegidas en el
  escenario de roles anon/authenticated con default grants sintéticos.
- ESLint y TypeScript: aprobados. Build standalone: 96 páginas generadas.
- Vitest: 335 aprobadas, 0 fallidas, 1 omitida (restauración real de backups);
  81 archivos aprobados. 8 pruebas nuevas. La primera regresión (333
  aprobadas, 1 fallida, 1 omitida) identificó correctamente la tabla de
  horarios creada en runtime; se solucionó con 0055 y se repitió todo.
- HTTP local sobre el build final: salud 200, Staff con MFA 200,
  disponibilidad inválida 400, acceso anónimo Staff/CRM 401,
  origen ajeno 403, quote y webhook chunked sobredimensionados 413;
  webhooks de facturación TEST deshabilitados 503.
- En instancia local separada con flag Staff=true y credencial faltante:
  login, gate, dashboard y API protegidos 503; salud 200; petición a API
  Staff en otro host 403. Comprobaciones de cabeceras no-store,
  nosniff, X-Frame-Options y Referrer-Policy aprobadas.
- Reproducción: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`,
  `PERF_LOCAL_CONFIRM=DISPOSABLE_LOCAL_DATABASE pnpm obs:smoke:local` y
  `PERF_LOCAL_CONFIRM=DISPOSABLE_LOCAL_DATABASE pnpm security:smoke:local`
  con el build y base aislados. Para la variante `--misconfigured-gate`,
  iniciar otra instancia solo en loopback con
  STAFF_APP_HOST=staff.fixture.invalid, STAFF_GATE_ENABLED=true,
  STAFF_BASIC_USER=fixture y STAFF_BASIC_PASS vacío.
- Estado de las 7 subfases F03.06: trabajo local realizado; no aprobación
  de producción ni publicación. Los pendientes de seguridad externa,
  browser, backup y preparación de producción no se consideran aprobados.

### Remediación de dependencias previa a la publicación (22 de diciembre de 2026)

La auditoría ejecutada posteriormente con acceso al registro reportó cuatro
avisos altos y dos críticos. Se actualizó Drizzle ORM a 0.45.4, Zod a 4.6.7,
Vitest a 4.1.12 y la dependencia PostCSS de Next mediante un override acotado.
Se ajustó el valor por defecto de paginación de fidelización al tipo de salida
numérico requerido por Zod 4, preservando el comportamiento anterior.

- `pnpm audit --prod --audit-level high --json`: 0 vulnerabilidades de
  cualquier severidad reportadas en dependencias de producción.
- `pnpm audit --audit-level high --json`: 0 altas, 0 críticas; permanece un
  aviso moderado en esbuild transitivo de drizzle-kit (herramienta de
  desarrollo). No usar su servidor de desarrollo expuesto a redes no confiables.
- El CI incorpora la auditoría de avisos altos/críticos como control repetible.
- No se modificaron las migraciones ni la configuración de Stripe real.

Los resultados corresponden al feed de avisos consultado y no certifican
la ausencia de vulnerabilidades desconocidas ni la seguridad de producción.

Regresión local con las dependencias actualizadas: 335 pruebas aprobadas,
1 omitida (restore de backup); 55 migraciones aplicadas en una base nueva,
TypeScript y ESLint aprobados. El restore y E2E se vuelven a verificar en CI.
