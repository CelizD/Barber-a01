# F04.17 — Piloto controlado (preparación local)

Estado: preparado documentalmente; piloto no ejecutado. F04.16 permanece NO-GO.

## Entorno y participantes
Propuesta: dos barberías, un propietario, un recepcionista y dos barberos por negocio; siete días de evaluación. Primero usar los tenants sintéticos `vorantheus-club` y `obsidian-cuts`. No usar clientes reales, credenciales de producción ni enviar comunicaciones reales. Los responsables y fechas se confirmarán antes del piloto.

## Preparación
1. Instalar dependencias según package.json y disponer de PostgreSQL 17 dedicado y desechable, sin túneles remotos.
2. Aplicar las migraciones 0001–0059 y aprobar los controles de F04.16.
3. Configurar DATABASE_URL local explícita, DEMO_SEED_CONFIRM=DISPOSABLE_LOCAL_DATABASE, NOTIFICATIONS_MODE=sandbox, PAYMENTS_MODE=sandbox; no ejecutar en Vercel ni NODE_ENV=production.
4. Ejecutar `pnpm db:seed`; opcionalmente `pnpm exec tsx scripts/seed-f04-e2e.ts` en una base recién sembrada. No reutilizar datos de producción. No publicar credenciales de fixtures.
5. Registrar evidencia anonimizada por caso, versión, rol y tenant.

## Criterios propuestos
- 100% de casos críticos aprobados, cero incidentes críticos o altos abiertos.
- Cero accesos cruzados entre tenants, cobros duplicados o diferencias de caja inexplicadas.
- Restauración verificada en entorno aislado y conciliación financiera correcta.
- Al menos 90% de casos no críticos aprobados y satisfacción media de 4/5 (objetivos propuestos, no resultados).
- No activar Stripe live, no enviar correos reales, no invitar clientes antes de autorización y certificación.

## Incidentes y métricas
Registrar caso, rol, tenant ficticio, pasos, resultado esperado/observado, severidad, evidencia sin secretos, responsable, estado y retest. P0: fuga de datos, pérdida de datos, cobro duplicado; detener piloto. P1: flujo esencial bloqueado; corregir antes de avanzar. P2/P3: defectos menores o mejoras. Medir citas exitosas/intentos, cierres conciliados/total, errores por flujo y satisfacción por rol. No inventar resultados. F04.18 requiere incidencias reales o reproducibles; F04.19 requiere aprobación explícita y gates de F04.16.
