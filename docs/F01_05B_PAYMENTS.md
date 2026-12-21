# F01.05B1 — Autenticidad de pagos y vinculación de checkout POS

- Prerrequisito: PR #46 y migración 0017; ejecutar 0018 primero en staging con el migrador. 0018 es aditiva y conserva todas las ventas.
- Mercado Pago Checkout Pro: configurar el tópico payment, la URL HTTPS /api/webhooks/payments, MERCADOPAGO_WEBHOOK_SECRET (firma secreta oficial) y MERCADOPAGO_ACCESS_TOKEN. Retirar integraciones antiguas que usaban x-webhook-secret; no actualizar producción hasta verificar configuración.
- Se valida HMAC del identificador de recurso, timestamp y request id conforme a la guía oficial; el cuerpo entrante nunca autoriza un cobro. El backend consulta /v1/payments/{id} con credenciales de servidor. Debe ser un pago real aprobado, sin reembolso, con referencia e importe válidos. Para ventas POS se consulta también /merchant_orders/{id} y se compara la preferencia almacenada. Reintentos deduplicados por payment id; un proveedor no disponible devuelve 503.
- Para ventas nuevas se registra el proveedor, id externo, moneda e importe en pos_payment_links en la misma transacción local. Los enlaces históricos no se pueden vincular retrospectivamente con seguridad. Se mantienen las liquidaciones verificadas de enlaces históricos, pero no se permiten cancelaciones automáticas de ellos.
- Anticipos y facturas requieren importe exacto. Un evento atrasado no reactiva citas canceladas o facturas anuladas; conciliarlos manualmente con el proveedor. No hay reembolsos automáticos.
- Esta versión cubre pagos completos de una sola transacción; no habilitar pagos divididos de Checkout Pro hasta implementar conciliación de órdenes comerciales con múltiples pagos.
- RLS de la tabla nueva, sin políticas públicas; comprobar que el rol PostgreSQL real del backend es propietario o BYPASSRLS.
- Pendiente B2: expire Stripe Checkout confirmado por API, bloqueo de pagos asíncronos o cobrados, reversión de inventario y canjes, auditoría, controles para citas y Mercado Pago, RLS del resto de tablas. No ejecutar cancelaciones o reembolsos en producción en este PR.

Fuentes de protocolo:
- https://www.mercadopago.com.mx/developers/es/docs/checkout-pro/payment-notifications
- https://www.mercadopago.com.mx/developers/es/reference/online-payments/checkout-pro-preferences/merchant-orders/get-merchant-order/get
