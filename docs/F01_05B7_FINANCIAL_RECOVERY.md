# F01.05B7 — Recuperación y revisión financiera
Local; no publicar sin autorización. Aplicar `0023_financial_recovery.sql` antes de promover el código. No activa pagos ni devoluciones.

## MFA del dueño
- En Operaciones de pagos, una vez activado el MFA, el dueño genera seis códigos aleatorios de respaldo de 128 bits mediante contraseña y TOTP fresco. Se muestran una vez; la base guarda SHA-256 y fecha de consumo, no el código. Guardarlos fuera del dispositivo autenticador.
- Renovar mediante contraseña y TOTP actual (o código de respaldo de uso único y contraseña). El QR nuevo caduca en 10 min, está ligado a la sesión y la clave en espera se cifra con ENCRYPTION_KEY. La clave vigente no cambia hasta confirmar con el nuevo TOTP. Durante el proceso se bloquean las autorizaciones financieras. La ventana de TOTP consumida no se reutiliza.
- Confirmar sustituye la clave, revoca las demás sesiones, invalida los códigos anteriores y entrega seis nuevos. No enviar códigos ni claves a soporte. Si se pierde la respuesta del inicio de recuperación, esperar el vencimiento y usar otro código. Si no se tiene ni autenticador ni respaldo, no existe bypass de Staff: requiere procedimiento verificable posterior.
- Se conserva el modelo previo de almacenamiento de la clave TOTP activa en users; migración de cifrado de todas las claves activas queda fuera de esta etapa. Los códigos no autorizan reembolsos.

## Revisión de ejecuciones inciertas
- Staff con billing:write, sesión vigente, contraseña y TOTP fresco puede reconsultar una ejecución existente; solo se hacen GET al proveedor. Comprueba barbería, vínculo, cuenta, pago, moneda, ID, importe y total baseline + importe. Los movimientos del diario son idempotentes.
- Stripe: si se perdió la respuesta, se requiere el UUID original en metadata.barbertheus_execution_id del reembolso exitoso y una única coincidencia exacta. Cambio SQL únicamente permite transición definitiva a CONFIRMED, nunca rearmado o borrado.
- Mercado Pago: si ya existe provider_refund_id, se puede verificar; si no existe, la API consultada no demuestra la correlación con la clave idempotente por monto o metadatos de pago. Se mantiene UNCERTAIN; no se asigna ID manualmente, no se vuelve a enviar ni se asume éxito. Consultar al proveedor.
- La alerta contable persistente se resuelve aparte mediante el flujo de B6, sin mover dinero. Si el anticipo ya fue aplicado, requiere revisión contable.
- Para enviar una devolución o reconsultar desde Staff, configurar STRIPE_REFUND_ACCOUNT_ID (acct_...) y/o MERCADOPAGO_REFUND_COLLECTOR_ID (ID numérico). La cuenta Stripe debe corresponder a México; Mercado Pago debe pertenecer a MLM y coincidir con collector_id del pago. Se comprueba antes de reservar y justo antes de enviar. No es configuración por barbería ni soporte Connect/OAuth.
- REFUND_EXECUTION_ENABLED=false permanece por defecto. No se cambia Vercel.

## Pruebas y validación futura
Automatización local con PostgreSQL aislado, fixture de proveedor, webhooks firmados sintéticos, timeout tras aceptación, cuenta errónea, aislamiento de tenant, MFA, consumo de códigos, sesión revocada, imposibilidad de reenvío y RLS.
No se contactan cuentas ni se mueve dinero real. Antes de activar, crear entorno separado de producción, BD y webhooks separados, credenciales de prueba verificadas de ambos proveedores, ejecutar cobro/reembolso parcial y total (importes de prueba), reproducir webhook duplicado/desordenado y comparar diario con panel del proveedor. Trabajar con Stripe test keys y sesiones cs_test; confirmar compatibilidad del modo de pruebas de Mercado Pago con su aceptación de live_mode antes de habilitar nada (B6 solo admite evidencia live_mode=true en Mercado Pago). Nunca usar credenciales de producción en la suite local ni activar el flag en Vercel para probar.

## Referencias API
- https://docs.stripe.com/api/refunds/object
- https://docs.stripe.com/api/accounts/retrieve
- https://www.mercadopago.com.mx/developers/es/reference/online-payments/checkout-api-payments/get-payment/get
- https://www.mercadopago.com.mx/developers/es/reference/online-payments/checkout-api-payments/get-refunds/get
