# F02.11 — Stripe Billing y conciliación avanzada (piloto TEST)

## Límites del piloto
Se implementa Stripe Billing mediante Checkout mode=subscription, autorización del propietario, prueba restante y periodos comerciales recurrentes de 1/6/12 meses. No se crea ningún contrato en producción ni se cobra dinero real. El proveedor solo funciona fuera de production, con flag explícito, llave sk_test_ y DATABASE_URL localhost sin parámetros, hacia una base llamada barber_billing_test_<sufijo>. No usar datos personales reales. REST está fijado en 2024-06-20; validar esta versión contra el proveedor.

Admite contratos TRIALING sin vouchers ni facturas históricas, sin gestión F02.10, en MXN, con un mínimo de 49 horas restantes y precio efectivo coincidente con el plan versionado. No acorta la prueba ni migra contratos activos. La reserva durable CREATING antes del request, la clave idempotente y el trigger de exclusión bidireccional evitan que Stripe Billing y F02.10 facturen el mismo contrato.

## Configuración aislada pendiente de ejecución
1. Crear PostgreSQL local vacío barber_billing_test_<sufijo>, aplicar migraciones 0046–0049 en orden y seed ficticio.
2. Cuenta Stripe TEST independiente de Connect. Configurar SAAS_STRIPE_BILLING_TEST_ENABLED=true, SAAS_STRIPE_BILLING_TEST_KEY=sk_test_..., SAAS_STRIPE_BILLING_WEBHOOK_SECRET y SAAS_STRIPE_BILLING_RETURN_URL local.
3. Configurar Customer Portal TEST con actualización de método de pago, historial de facturas, cancelación al final del período, actualización de planes deshabilitada y login público deshabilitado. Guardar el ID bpc_... en SAAS_STRIPE_BILLING_PORTAL_CONFIG. El servidor verifica estas opciones.
4. Configurar las políticas de Smart Retries y correos de Stripe Billing en la cuenta TEST. La aplicación no reintenta cobros directamente; Stripe es la única autoridad de cobro. No se ha modificado ningún ajuste externo.
5. Configurar /api/webhooks/stripe-billing, con secreto específico: checkout.session.completed, invoice.paid, invoice.payment_failed, customer.subscription.updated, customer.subscription.deleted, charge.refunded, refund.created, refund.updated. Probar mediante Stripe CLI y tarjetas ficticias.
6. Propietario: Mi plan y consumo > Facturación de mi suscripción. Confirma precio y periodicidad, abre Checkout y después puede administrar tarjeta y cancelar en el portal. El retorno del navegador no activa el ciclo pagado.
7. Disparar manualmente cron GET/POST /api/cron/stripe-billing-notices con CRON_SECRET en local para registrar un aviso único por próximos tres días. Las fallas de pago y cancelaciones generan avisos en el panel. No se programó Vercel ni se envían correos locales.

## Conciliación y recuperación
Cada evento tiene ID único y se aplica junto con factura y auditoría dentro de una transacción. Se consultan objetos en Stripe y se cotejan ID, cliente, importe, moneda, periodicidad, cobertura, consentimiento y PaymentIntent. La factura de prueba de importe cero no extiende cobertura pagada. Una fecha anterior no reduce un período pagado; un pago histórico no reactiva un contrato cancelado. Los eventos antes de vincular Checkout devuelven error para reentrega. Staff puede recuperar eventos mediante su ID evt_... consultándolos directamente con Stripe TEST.
El registro CREATING no se reintenta automáticamente. Ante una creación, devolución o confirmación ambigua, revisar registros del proveedor; no generar otro Checkout ni repetir reembolsos. Los contratos piloto se excluyen de conciliación manual F02.10 y cambios de plan/cortesía por endpoints antiguos.

Staff solicita un reembolso íntegro TEST para una factura pagada tras cotejar el cobro. La reserva durable y clave idempotente impiden solicitudes repetidas. Eventos de reembolso verifican el charge y reflejan monto reembolsado; se genera aviso de revisión sin revocar el período. Reembolsos parciales iniciados externamente se reflejan mediante eventos. No se emiten notas de crédito ni se modifica acceso automáticamente por reembolso.

No se suspende un tenant piloto por fallas de Stripe o cancelación: se refleja el estado de suscripción y se conserva acceso para actualizar la tarjeta. La política definitiva de suspensión, y recuperación para propietarios suspendidos, requiere validación antes del live. Las suspensiones manuales siguen independientes.

## Datos fiscales
El propietario puede guardar RFC, razón social, código postal, régimen fiscal y uso CFDI del receptor SaaS, separados del emisor de la barbería. Se valida formato básico, no contra SAT o catálogos oficiales; no se calculan impuestos, no se genera XML ni se timbra CFDI. Falta integración con PAC, validación fiscal, impuestos y notas de crédito.

## Validación
Unitarias de aislamiento TEST, dominio exacto, periodos, importe/moneda y pago verificado, más regresión F02.08–F02.10. Prueba PostgreSQL de exclusión en ambos órdenes de inserción. Pendiente: PostgreSQL local migrado, Stripe CLI, Checkout, vencimiento de prueba, pago rechazado, recuperación en portal, pago duplicado, cancelación al cierre y reembolso con replay. Validar los ajustes externos antes de habilitar cobros reales.
