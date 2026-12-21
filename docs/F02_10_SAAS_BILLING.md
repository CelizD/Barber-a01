# F02.10 — Ciclo de facturación SaaS BARBERTHEUS

## Activación y compatibilidad
Aplicar 0046, 0047 y 0048 en orden primero. No se activa automáticamente ningún contrato existente, ni se cambia el calendario de Vercel. No aplicar en producción hasta validar migraciones y pruebas en staging con datos ficticios. El cron /api/cron/saas-billing admite GET/POST, exige CRON_SECRET y SAAS_BILLING_ENABLED=true, se coordina mediante F02.09 y procesa hasta 50 cuentas por ejecución. Programar posteriormente mediante un disparador autorizado, supervisar fallos y backlog.

En Staff > Facturación, el operador con billing:write puede activar el ciclo individual tras verificar los períodos anteriores y las condiciones comerciales. Las cuentas activas con fecha ya vencida, impagos históricos abiertos o estado no apto requieren revisión previa. El modo administrado evita facturas libres o cambios de estado por el antiguo endpoint. Las extensiones de cortesía de cuentas administradas se bloquean hasta contar con un flujo de reajuste de ciclo. El cambio de plan conserva la política anterior de no prorratear; se bloquea mientras haya un ciclo impago y se mantienen las restricciones de voucher y plan versionado.

## Estados y fechas
- El registro existente concede la prueba gratuita configurada (por defecto siete días). Su vencimiento emite una primera factura tomando el importe contratado, incluidos descuentos y vouchers.
- Se crea una factura OPEN por suscripción/fecha de vencimiento dentro de una transacción. Los ciclos son fechas UTC de calendario (1/6/12 meses), ajustadas al último día del mes cuando corresponda.
- La suscripción pasa a PAST_DUE. Tras tres días completos de mora, una cuenta activa se suspende y sus sesiones se revocan. Solo la suspensión causada por este proceso se reactiva al conciliar; el bloqueo manual por Staff no se sobreescribe.
- La conciliación acredita el período registrado, no crea otro período desde la fecha del pago. Si se pagó tarde, el siguiente vencimiento sigue anclado al período de servicio facturado. Una factura de importe cero se liquida sin llamar a pasarela. Los descuentos del primer ciclo no se repiten; se usa el precio del plan versionado y el descuento comercial mensual/semestral/anual existente para próximos ciclos.
- No se elimina ningún dato de la barbería por impago.

## Conciliación
El operador coteja externamente referencia única, importe y moneda. El sistema compara los datos con la factura, registra un recibo único, paga la factura y actualiza la suscripción junto con la auditoría en una transacción. Repetir una conciliación idéntica es idempotente. Una referencia repetida para otra factura es rechazada. Las facturas legacy se concilian sin inventar un período de cobertura. El botón anterior ya no crea una factura pagada por defecto. Las facturas son comprobantes internos SaaS; no equivalen a un CFDI timbrado.

## Stripe TEST
Separado de Stripe Connect y los anticipos de cada barbería. Solo funciona fuera de NODE_ENV=production, con DATABASE_URL apuntando a localhost, SAAS_STRIPE_TEST_ENABLED=true, SAAS_STRIPE_TEST_SECRET_KEY=sk_test_..., y SAAS_STRIPE_TEST_WEBHOOK_SECRET propio. Usar exclusivamente una base de pruebas aislada. Staff puede crear un enlace de Checkout de prueba; el servidor obtiene importe/moneda de la factura, reserva la creación antes de contactar Stripe y utiliza una clave idempotente. El webhook /api/webhooks/saas-billing verifica firma y antigüedad, rechaza eventos Connect/live y vuelve a consultar la sesión pagada con la llave independiente. Solo acepta la sesión registrada, importe, moneda y ciclo coincidentes. El retorno al navegador no liquida la factura.
Una creación ambigua conserva CREATING y requiere reconciliación; no se genera otro enlace ni se permite una conciliación manual de ese ciclo mientras haya un Checkout reclamado. Revisar o expirar la sesión en Stripe antes de diseñar su recuperación; no modificar estos estados manualmente a ciegas.

No se implementó el débito automático de tarjetas (off-session), la autorización de método de pago persistente, reintentos de cobro, reembolsos SaaS ni CFDI. No se activaron credenciales, cuentas, métodos reales o servicios externos. La automatización es de emisión, vencimientos, suspensión y activación por pago conciliado. Una fase posterior de Stripe Billing deberá incluir consentimiento, webhook live, reconciliación de reembolsos, expiración y recuperación auditada de sesiones.

## Métricas
MRR estima ingresos recurrentes normalizando el precio efectivo según 1, 6 o 12 meses; excluye pruebas, vencidos, cancelados, vencimientos pasados y tenants suspendidos. Solo suma moneda base configurada, sin mezclar monedas ni convertir divisas. ARR = MRR × 12, no representa ingresos ya cobrados.

## Pruebas
Unitarias de política y precios, cron y horarios; integración SQL de dos workers concurrentes, emisión única, suspensión, discrepancia de importe y doble conciliación. Requiere PostgreSQL migrado y seed de pruebas. No ejecutar contra producción. Prueba Stripe test con credenciales propias y Stripe CLI pendiente. No se modifica Vercel ni se suben cambios.
