# F05 — Evidencia de verificación local (22/12/2026)
 
Repositorio CelizD/Barber-a01, base 74a51b04d67fbdd5dcfaea12d5160b6430cafbe5 y cambios acumulados locales F03/F04. Sin commit/push/PR ni despliegue. Los cambios se validan contra bases PostgreSQL desechables, sin usar datos de producción.

## Herramientas y resultados
 
- PostgreSQL 16.16 local, roles de prueba anon/authenticated sin BYPASSRLS. Migraciones 0001–0057 en bases vacías y seeds demo.
- Node.js v22.24.0 y pnpm 12.21.0, igual a la configuración de CI. Instalación congelada aprobada, lockfile sin modificar.
- Auditoría pnpm con umbral high: exit 0, una advertencia moderada de esbuild transitivo en herramientas de desarrollo (drizzle-kit); ninguna alta/crítica. No se modificó el lockfile para ocultar la advertencia.
- Lint y TypeScript aprobados (exit 0); build Next.js aprobado (96/96 páginas generadas); Vitest: 85 archivos aprobados, 3 omitidos por guards de entorno; 387 pruebas aprobadas, 4 omitidas. Las rutas optativas se habilitaron separadamente en bases aisladas.
- Optativas: integridad core y seguridad (3), backup cifrado/restauración (1), Stripe TEST con proveedor simulado (1), esquema Staff hasta 0045 (1), hasta 0048 (1) y completo (1). Todas aprobadas (8 ejecuciones de prueba).
- Pruebas dirigidas de fidelización: 14/14 aprobadas en cuatro archivos, incluidas seis nuevas pruebas F05.
- La primera ejecución dirigida tuvo un fixture incompleto (faltaba expiryDays); se corrigió antes de la regresión final.
- Primera ejecución Chromium (Node 24/pnpm 11): 24/25 aprobadas; fallo en el selector de Canal por getByLabel, corregido a getByRole. Una ejecución focal posterior detectó un filtro de tarjeta que incluía incorrectamente el panel padre; el historial mostraba la campaña programada y la entrega pendiente. Se corrigió el selector relativo. Ambos fallos fueron de localización de elementos, no del resultado de la API. Nueva ejecución focal en base limpia: 1/1 aprobada, 20.4 s de prueba. No se trata la primera ejecución como verde.
 
- Ejecución final con Node 22/pnpm 12: Chromium 25/25 aprobadas (1.9 min), incluida F05 (11.5 s) en la misma ejecución de toda la suite. Sin reintentos ni fallos.
- Estado final de las tareas de CI reproducidas localmente: lint=0, regression=0, build=0, types=0, browser=0; instalación congelada y auditoría high=0, todas las optativas=0.
- Se usó Chromium local preinstalado /tmp/chromium como alternativa al paso de descarga del navegador de GitHub Actions. Sin ejecución remota del workflow.
 
## Cierre formal local
 
F05 cerrada para sandbox local, no para envíos reales. Próximo bloque documentado del proyecto: F06 — Analítica de fidelización, Staff y planes.
 
## Límites y pendientes de producción
 
- Sin correo o push real, sin Stripe real; respuestas de proveedor simuladas en pruebas y cron de campañas en modo sandbox.
- Pendientes: HTTPS y VAPID en dispositivos reales, configuración segura de Resend, consentimiento y opt-out en producción, verificación de observabilidad y ejecución real del scheduler; validar capacidad de cola con cinco entregas por ejecución cada 30 min antes de activar envíos.
- Las respuestas ambiguas no se reintentan automáticamente. Un envío ya en tránsito no se puede retirar.
- F04: la prueba de cámara usa interfaz simulada, no hardware; permanece la validación física pendiente.
- Sin autorización para activar producción ni subir a GitHub.
