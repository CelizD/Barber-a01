# F01.05B6 — Autorización y ejecución controlada de devoluciones

**Local únicamente.** Requiere migración `0022_refund_execution_controls.sql` registrada después de 0021 antes de publicar el código. El servicio de conciliación de pagos usa la nueva tabla incluso cuando la ejecución monetaria está deshabilitada. Respaldar y validar el rol propietario de backend/RLS. No activar en producción hasta probar los proveedores en sus entornos de prueba con credenciales autorizadas.

## Configuración
- `REFUND_EXECUTION_ENABLED=false` por defecto, además de `PAYMENTS_MODE=live` requerido para ejecutar. Sin ambas condiciones no sale ningún POST de reembolso.
- Solo MXN y pagos existentes vinculados y liquidados (Stripe Sessions y preferencias de Mercado Pago). Conserva configuración existente de proveedor; no extiende cuentas Connect ni devuelve comisiones/transferencias separadas.
- MFA financiero para dueños: inicio con sesión registrada y contraseña actual; QR de un solo proceso, confirmación de TOTP en esa sesión dentro de 10 minutos; no se vuelve a mostrar la clave activada. Cada envío exige contraseña y código TOTP de la ventana vigente; no permite reutilizar una ventana ya consumida, ni recuperación por código para esta operación. Cinco errores bloquean 15 minutos. No cambia el login general de dueños. La recuperación/rotación de MFA de dueños queda fuera del alcance y requiere procedimiento seguro posterior.
- Staff necesita billing:read para visualizar y billing:write más contraseña/TOTP para cerrar una discrepancia. Nunca puede devolver dinero desde Staff. Solo se resuelve cuando coinciden vínculo, estado local, proveedor y diario; no puede cerrar una solicitud, un intento incierto ni un anticipo devuelto ya aplicado. Nueva evidencia distinta puede reabrir el caso.

## Flujo de ejecución
1. Solicitud previa B5 y confirmación explícita del monto; vuelve a consultar el proveedor con el tenant bloqueado. No permite alterar importe, saldo inicial, pago asociado ni ámbito de barbería.
2. Confirma MFA y persiste una autorización DISPATCHING antes de enviar. Restricción única por caso/saldo inicial y por referencia activa. El registro no se puede borrar, rearmar ni alterar sus importes mediante el trigger.
3. Revalida ámbito, sesión y saldo. Emite como máximo un POST con UUID de ejecución como clave idempotente, importe explícito, destinatario original. Stripe: /v1/refunds (payment_intent, amount en centavos, Idempotency-Key). Mercado Pago: /v1/payments/{id}/refunds (amount en pesos, X-Idempotency-Key).
4. Guarda ID de respuesta y estado SUBMITTED; solo la consulta independiente al proveedor y el diario verifican ID/importe exactos para CONFIRMED. El webhook también puede confirmar.
5. Si hay timeout, respuesta dudosa o interrupción, DISPATCHING/UNCERTAIN se conserva, no se reenvía el POST ni se permite otro intento sobre la referencia. No se asume éxito por montos acumulados que coincidan. Un operador consulta al proveedor; no hay mecanismo de rearmado de intentos inciertos en esta fase. Un fallo anterior al POST también puede requerir intervención por diseño conservador.

Nunca devolver manualmente dinero de un intento incierto sin identificar primero si el proveedor lo aceptó. La idempotencia del proveedor no es una garantía permanente: no reutilizamos la clave ni generamos otra automáticamente. Las pruebas locales simulan todos los resultados; ningún pago real se ejecuta.

Referencias oficiales:
- https://docs.stripe.com/api/refunds/create
- https://docs.stripe.com/api/idempotent_requests
- https://www.mercadopago.com.mx/developers/es/reference/online-payments/checkout-api-payments/create-refund/post
