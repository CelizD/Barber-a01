# Roadmap V3 F05.01 — Consolidación de trabajo local (.01–.09)

24 de diciembre de 2026 (Tijuana). Base verificada: main
`2a6d205b8b6b7b850d421251f99f697cad091e5f`, CI #158.
Se autoriza publicar el trabajo acumulado en GitHub mediante rama/PR,
no su activación ni despliegue. El roadmap general define F05.01 a alto
nivel; las subdivisiones siguientes se definieron para ordenar el trabajo local.

| Subfase | Documentación | Estado |
|---|---|---|
| .01 Auditoría | [Auditoría](ROADMAP_V3_F05_01_01_AUDIT.md) | Cerrada local |
| .02 Configuración | [Preflight](ROADMAP_V3_F05_01_02_PREFLIGHT.md) | Cerrada local |
| .03 Emisión | [Emisión](ROADMAP_V3_F05_01_03_ISSUANCE.md) | Cerrada local |
| .04 Sincronización | [Sincronización](ROADMAP_V3_F05_01_04_SYNC.md) | Cerrada local |
| .05 Revocación | [Revocación](ROADMAP_V3_F05_01_05_REVOCATION.md) | Cerrada local |
| .06 Fiabilidad | [Fiabilidad](ROADMAP_V3_F05_01_06_RELIABILITY.md) | Cerrada local |
| .07 Preparación móvil | [QA Android](ROADMAP_V3_F05_01_07_ANDROID_QA.md) | Cerrada local |
| .08 Capacidad | [Capacidad](ROADMAP_V3_F05_01_08_CAPACITY.md) | Cerrada local |
| .09 Seguridad de emisión | [Seguridad](ROADMAP_V3_F05_01_09_ISSUANCE_SECURITY.md) | Cerrada local |

Evidencia integral local más reciente: [F05.01.09](evidence/F05_01_09/validation.txt).
472 Vitest, 35 Wallet incluidas, 12 condicionales verificadas en etapas aisladas,
80 Node, 66 migraciones y 32 Playwright sin reintentos. Lint, typecheck, build,
preflight sintético, auditoría alta/crítica y frozen lockfile aprobados.
Una vulnerabilidad moderada preexistente queda registrada. La integración en
GitHub necesita su propio CI en verde; no se equipara al ensayo local.

## Bloqueos preservados

- Migraciones nuevas 0065/0066 verificadas en laboratorio, no aplicadas a Supabase.
- Google Wallet Demo real y ensayos A01–A10 con Android físico, pendientes.
- Capacidad sostenida y cuotas/consumo reales pendientes (incluido plan gratuito).
- Transporte Wallet y cron de fidelización desactivados por defecto. NO-GO real.
- Bloqueos de despliegue de main y de la rama de trabajo en vercel.json.
- Bloqueo de backup R2 intacto; Stripe LIVE no autorizado.
- No se cambian precios, cuentas ni configuración productiva; no se inicia .10.
