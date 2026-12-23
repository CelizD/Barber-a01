# F06 — Evidencia de verificación local (22 de diciembre de 2026)

Repositorio CelizD/Barber-a01, base 74a51b04d67fbdd5dcfaea12d5160b6430cafbe5 y superposición acumulada de fases F03–F05. Trabajo en local sobre bases PostgreSQL desechables, con cambios de F06 limitados a analítica, exportaciones, control de acceso, documentación y pruebas. No se sube a GitHub ni se despliega.

## Implementación y criterios
 
- 0058 conserva el ACL de la función SQL de analítica (sin EXECUTE para PUBLIC, anon ni authenticated) y no altera el ledger financiero, ventas, canjes ni datos históricos.
- Captura neta, retención, frecuencia, descuentos e ingresos de canjes: miembros al momento de la operación, reembolsos confirmados al corte, compras totalmente reembolsadas excluidas de frecuencia. Discrepancias de moneda, reembolsos anteriores a captura o superiores a captura excluidos y señalados.
- Puntos ganados, usados, revertidos y caducados por eventos del ledger. Aceptaciones de proveedor no equivalen a entregas. No se atribuye ingreso a campañas ni utilidad.
- Cuenta global por moneda, snapshot de solo lectura REPEATABLE READ, tabla de 50 filas y filtros; totales globales no dependen de página. Importes globales serializados con precisión decimal y formato de centavos sin float.
- CSV con BOM, métricas derivadas y etiquetas protegidas contra fórmulas. Sin datos personales del cliente. Permisos, vigencia del plan y acceso asistido, origen y registro de acceso Staff.

## Ejecuciones verificadas
 
- Node v22.24.0, pnpm 12.21.0, PostgreSQL 16.16, entorno de CI local. Lockfile idéntico a F05, reutiliza instalación congelada ya aprobada.
- Migraciones 0001–0058 aplicadas en bases vacías y seeds de prueba.
- Pruebas analítica/planes: 5/5 en dos archivos. Casos de ventas previas a afiliación, periodos 30/90, reembolsos parciales/completos/fuera de corte/moneda errónea/anteriores a captura/excesivos, canjes, puntos y caducidad, aislamiento de moneda y tenant, paginación con 52 barberías, planes cancelados/vencidos/trial vencido/suspendido, ACL y CSV.
- Autorización Staff/acceso asistido: 12/12; nueva comprobación de bloqueo de CSV owner y reporte Staff desde sesión asistida real.
- Optativas: integridad core y seguridad (3), respaldo cifrado/restauración (1), Stripe TEST simulado (1), Staff billing hasta 0045, 0048 y completo (1 cada una). Ocho pruebas aprobadas.
- Auditoría pnpm umbral alto: exit 0, cero vulnerabilidades altas/críticas, una moderada transitiva de esbuild (drizzle-kit/dev) ya documentada en F05.
- ESLint exit 0. Regresión completa Vitest: 85 archivos aprobados y 3 omitidos por configuración; 388 pruebas aprobadas y 4 omitidas en esta ejecución. Las pruebas optativas se ejercitan separadamente según el CI.

- Compilación Next.js y TypeScript: exit 0, generación 96/96 páginas.
- Chromium 26/26, sin reintentos ni fallos (1.8 min). F06: 4.3 s, Owner/Staff, MFA, CSV y auditoría, filtros privados y parámetros inválidos, restricciones por plan, bloqueo por origen, AUDITOR solo lectura y SUPPORT denegado. Las regresiones F04/F05 y las demás suites de navegador también pasaron.
- Estado final local: lint=0, regression=0, build=0, types=0, browser=0; optativas=0; audit high=0. Se usó Chromium local preinstalado; no se ejecutó GitHub Actions remotamente.

## Cierre formal local

F06 cerrada para sandbox local. No se autoriza producción ni se publican commits/PR/despliegues. No hay una F07 específica documentada en el repositorio inspeccionado; antes de declarar producción debe verificarse el alcance de los pendientes de operación.

## Pendientes de producción
 
- Validar escala con datos autorizados y objetivos de latencia/carga reales; la página de 50 limita el detalle, no el cálculo global. No se afirman SLA de producción.
- Aplicar 0058 después de 0057 antes de desplegar las rutas; revisar discrepancias detectadas con el operador contable, sin reparar automáticamente el journal.
- Las cifras de verificación/autorización son estado actual, y las ventanas son 30/90 días móviles, no periodos contables.
- Mantener controles de producción pendientes F03–F05 (TLS, respaldo, restauración, pagos/webhooks, scheduler/capacidad, validación física de cámara y canales reales) sin habilitar envíos ni pagos reales.
