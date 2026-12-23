# F03.07.03 — Validación de pagos y suscripciones en TEST (local)

Base: CelizD/Barber-a01, commit 74a51b04d67fbdd5dcfaea12d5160b6430cafbe5 más F03.07.02 local. Fecha: 22 diciembre 2026 (Tijuana).

## Alcance y límites

- Se mantienen apagados los cobros reales y todas las banderas externas en las regresiones. Stripe Billing solo permite activación deliberada en un PostgreSQL local con nombre barber_billing_test_<sufijo>, usando una clave de prueba. La suite inyecta exclusivamente claves ficticias y sustituye fetch antes de cualquier operación del proveedor; no contacta Stripe.
- Fortalecimiento de la frontera TEST: solo NODE_ENV development/test, sin indicadores Vercel, y rechazo de reutilizar la clave de Stripe de pagos/Connect o SaaS manual, y de reutilizar secretos de firma de sus webhooks. La desigualdad de secretos **no prueba** que la cuenta Stripe sea independiente.
- Se bloquean redirecciones HTTP de cliente API, respuestas GET con identidad diferente, facturas de prueba cero incoherentes y reembolsos si el PaymentIntent o cargo no coincide en cliente, moneda, estado o importe. No se modifica el esquema, tarifas, reglas de suspensión, proveedores ni claves reales.
- La prueba nueva usa servicios, endpoint webhook, HMAC y consultas reales sobre PostgreSQL 16; el proveedor se simula. Verifica consentimiento durable antes de Checkout, cotización no manipulable, idempotencia, firma inválida, evento live/Connect ignorado, vinculación, factura cero, rechazo de portal inseguro, aislamiento de tenant, pago fallido, recuperación, concurrencia y replay, rollback por identidad incorrecta, reembolso único con conciliación y cancelación sin resurrección tardía.
- El CI localmente editado incluye una base nueva para ejecutar esta prueba opt-in; ninguna ejecución de Actions ni despliegue real se ha realizado.

## Reproducción local

Crear PostgreSQL 16 desechable, exclusivamente loopback, base nueva barber_billing_test_<sufijo>. Inyectar DATABASE_URL y DIRECT_URL locales, JWT_SECRET y ENCRYPTION_KEY sintéticas independientes; PAYMENTS_MODE=sandbox, NOTIFICATIONS_MODE=sandbox. No cargar secretos de producción. Ejecutar:

```sh
pnpm db:migrate
STRIPE_BILLING_DB_INTEGRATION=true STRIPE_BILLING_DB_CONFIRM=DISPOSABLE_LOCAL_DATABASE \
  pnpm exec vitest run tests/f03-07-03-stripe-postgres.integration.test.ts
pnpm exec vitest run tests/stripe-billing-policy.test.ts tests/stripe-billing-gates.test.ts tests/f02-12-stripe-simulation.test.ts
```

La prueba escribe registros sintéticos deliberadamente y requiere una BD nueva; destruir el laboratorio después de guardar evidencias no sensibles. Para la regresión general utilizar otra BD local migrada y sembrada de acuerdo con F03.07.01. No ejecutar contra túneles a entornos remotos.

## Matriz de aceptación externa (pendiente; NO-GO para producción)

1. Seleccionar un ambiente Stripe de pruebas dedicado a BARBERTHEUS SaaS Billing, independiente de Connect/pagos de las barberías y del procesador de facturas manual. Confirmar los identificadores de cuenta y ambiente en un canal autorizado; no publicar secretos. Usar claves de pruebas y firma de webhook propia, nunca claves live ni datos de tarjetas reales.
2. Validar API 2024-06-20 con la cuenta de pruebas, crear configuración Customer Portal (sin cambios de plan, con cancelación al fin del período y actualización del método de pago); validar sus ajustes externos de reintentos/notificaciones.
3. En una instalación de desarrollo y BD local exclusivamente ficticia, ejecutar Checkout con consentimiento explícito y comprobar los intervalos 1, 6 y 12 meses. Validar importe MXN exacto, factura inicial cero, vencimiento y pago de renovación, rechazo de pago y recuperación, cancelación al fin del período, reembolso y reentrega de webhooks.
4. Verificar webhooks con firma específica, dos propietarios/tenants, idempotencia y recursos de cuenta distintos, conciliación de factura/PaymentIntent y auditoría; registrar solo evidencia no sensible. Comprobar que los recursos de Connect no se consumen por Billing. Para el flujo de pagos de citas/Connect/Mercado Pago, usar cuentas sandbox separadas y el procedimiento B9/B10, sin arrancar cobros live.
5. Mantener las banderas desactivadas al terminar. No promover a producción sin evidencia de todo lo anterior, ni iniciar un despliegue por este documento.

Referencias oficiales: https://docs.stripe.com/keys ; https://docs.stripe.com/api/subscriptions?api-version=2024-06-20 ; guía histórica local F02.11.

## Evidencias y dictamen local

- PostgreSQL 16.16: 55 migraciones aplicadas en cada una de las tres bases locales (Billing, regresión y E2E). No se migró infraestructura externa.
- Pruebas focalizadas: 16/16 en cuatro archivos, incluyendo el nuevo flujo integral real PostgreSQL + proveedor simulado. Se añadió posteriormente un caso de identidad GET y se ejecutó la suite de simulación 8/8 (7 casos se solapan con los 16 anteriores). Total de casos focalizados distintos acreditados: 17.
- Regresión Vitest: 374 aprobadas, cero fallos, 2 omitidas por opt-in (Stripe PostgreSQL, aprobada separadamente en este bloque, y recuperación de respaldo, aprobada en F03.07.02; no reejecutada aquí).
- ESLint y TypeScript: salida 0. YAML de CI parseado localmente.
- Build Next.js 15.5.31: salida 0, 96/96 páginas estáticas. Sin conexión a proveedor.
- E2E Playwright: 19 casos aprobados al primer intento y 1 al reintento, salida 0. La prueba de sesión falló por navegación concurrente al disparar un evento online manual; se ajustó solo la sincronización de la prueba, conservando las verificaciones de revocación. Se repitió 3/3 sin reintentos en una cuarta base local nueva. Chromium alternativo local 158.0.8127.0; configuración temporal excluida. No se repitió toda la suite tras el ajuste exclusivo en la prueba; ESLint dirigido y TypeScript volvieron a aprobar.
- Los logs incluidos son resúmenes sin secretos, bases, tokens ni dumps.

**Dictamen:** implementación y pruebas locales de F03.07.03 aprobadas, sin autorización LIVE. La certificación externa de Stripe TEST (cuenta independiente) y otros proveedores sigue abierta; no declarar pagos/suscripciones reales certificados. No se ha publicado, fusionado ni desplegado nada. La siguiente actividad del roadmap es F03.07.04 — monitoreo y recuperación.
