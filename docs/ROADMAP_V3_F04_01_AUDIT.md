# Roadmap V3 / F04.01 — Auditoría local de preparación del piloto

Fecha: 2026-12-23. Alcance: inventario estático de la copia local recuperada de `Barber-a01-F02-08-final-local.zip` (SHA-256 `29ffce3c3e760db8f933055171a64c4dafb0050741e069586f56102ae4ef0f17`). No se presume equivalencia byte a byte con GitHub. El prefijo Roadmap V3 distingue estas fases de los documentos F04–F06 históricos de fidelización.

| Roadmap | Evidencia existente | Pendiente / criterio de salida |
|---|---|---|
| F04.02 | tests/f03-core-tenant-references.test.ts; migración 0056; tests/tenant-permissions.test.ts | Revisar cobertura de referencias y permisos; pruebas negativas de aislamiento y RLS en laboratorio. |
| F04.03 | src/modules/backup; .github/workflows/backup-r2.yml; docs/F02_08_LOCAL_QA_2026-12-23.md | Validar guardas, retención, cifrado, descarga Staff y ejecución programada real bajo autorización separada. |
| F04.04 | scripts/db-backup.ts; tests/backup-recovery.integration.test.ts | Restauración aislada y medición RPO/RTO; nunca restaurar producción en esta fase local. |
| F04.05 | src/modules/billing; tests/f02-12-stripe-simulation.test.ts | Certificar ciclo de vida, idempotencia y separación de ingresos; proveedor real TEST sólo con autorización. |
| F04.06 | src/app/api/public/signup; tests/commercial-plans.test.ts | Registro completo, límites y alta de tenant sin acceso cruzado. |
| F04.07 | src/app/api/auth/password; tests/f03-05-notifications.test.ts | Recuperación, entrega y reintentos; pruebas de proveedor externo pendientes. |
| F04.08 | src/modules/booking; tests/booking-integration.test.ts | Reservas concurrentes, cancelaciones, disponibilidad y zonas horarias. |
| F04.09 | src/modules/pos; tests/pos-cash-register.test.ts | Conciliación, cierres, cambio, reembolsos y recordatorios. |
| F04.10 | src/modules/payroll; src/app/api/payroll | Revisar cálculo, devoluciones, periodos, permisos y liquidaciones. |
| F04.11 | src/app/api/auth/sessions; tests/f03-03-session-security.test.ts | MFA, revocación, sesión única y autorización negativa. |
| F04.12–19 | tests/e2e; scripts/release-validation.ts; scripts/continuity-local.ts | UX, legal, soporte, monitoreo, certificación y piloto. Piloto real no autorizado todavía. |

## Hallazgos y límites
- La copia contiene migraciones numeradas hasta 0058; no implica que se hayan aplicado a Supabase. Verificar historial real en una etapa autorizada.
- Existen módulos de marketing, fidelización, membresías, inventario, nómina y waitlist; reutilizar antes de construir duplicados. Google Wallet puede avanzar en paralelo sin bloquear el piloto.
- Documentación F03.07.05 registra 380 pruebas Vitest y 21 Playwright previas, no reejecutadas aquí. F02.08 registra pruebas parciales y pendientes externos. No trasladar estos resultados como certificación del estado actual.
- Node 22.16.0 disponible; pnpm y node_modules ausentes; DNS del registro npm falla. No se ejecutó suite, build, lint ni typecheck. Auditoría estática concluida con bloqueo de certificación dinámica.
- PR #67 observado abierto; main 74a51b04d67fbdd5dcfaea12d5160b6430cafbe5; head del PR 21f3e83744f0a30e3d7ee8219484169a3adbeba1. No se modificó remoto.
- NO-GO comercial hasta cerrar pruebas críticas, recuperación, pagos, seguridad, soporte y piloto. Mantener Stripe LIVE deshabilitado. No publicar ni ejecutar migraciones de producción.

Siguiente: F04.02, auditoría y remediación de aislamiento multiempresa en copia local; no marcar como certificada si faltan dependencias o pruebas.
