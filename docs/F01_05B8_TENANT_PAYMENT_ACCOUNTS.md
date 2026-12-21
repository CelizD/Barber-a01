# F01.05B8 — Cuentas de cobro por barbería
Local exclusivamente; aplicar migraciones 0023 y 0024 antes de promover el código. No activar credenciales, flags, ni cobros en producción sin pruebas integrales con proveedores.

## Modelo
- Un vínculo por proveedor (Stripe Connect Standard mediante OAuth con alcance read_write, Mercado Pago OAuth con PKCE S256) por barbería. ID remoto único entre barberías, identidad inmutable y sin borrado; evita reasignar cobros históricos. Una de las dos cuentas se selecciona para cobros futuros. No se selecciona automáticamente después de OAuth.
- Stripe crea direct charges vía Checkout con Stripe-Account y la clave de plataforma, sin application_fee_amount ni transferencias separadas. Mercado Pago crea preferencias con el token del vendedor; comprueba identidad /users/me, MLM y collector_id al verificar preferencia/pago. No se cobra comisión de plataforma en esta fase.
- OAuth estado aleatorio de 256 bits, hash, uso único, expiración cinco minutos, sesión y dueño activos; contraseña y TOTP financiero al iniciar/seleccionar/pausar/verificar. PKCE para MP y cifrado de tokens AES-GCM con ENCRYPTION_KEY, enlazados criptográficamente por contenido a tenant/entorno/app/cuenta. El token nunca se devuelve al frontend. Callback fijo y sin mostrar código o errores del proveedor. La cuenta Stripe debe estar identificada, con cargos y payouts activos; en MP se verifica identidad y país, no se promete aprobación de todos los cobros.
- No hay reasignación automática ni reautorización de una cuenta distinta: solicita autorización de nuevo para la misma cuenta. Si vence Mercado Pago, reconectar; no se persiste el refresh token ni se refresca automáticamente en B8. Pausar es local y afecta cobros nuevos, no revoca permisos en el proveedor. Para desvincular externamente, revisar primero operaciones pendientes con proveedor.
- POS, anticipos, cancelaciones, reembolsos y diario vinculados por provider_account_id. Claves foráneas compuestas por barbería/proveedor, RLS y revocación de grants Data API; binding e identidad inmutables. El diario permite filtrar los últimos 200 movimientos por cuenta. No se backfillean históricos: NULL representa operación sin cuenta vinculada (incluidos efectivo/tarjeta/históricos). El proceso de conciliación usa el vínculo original incluso si se seleccionó otra cuenta.
- Stripe Connect requiere secreto de webhook distinto del de plataforma y cuenta+modo en el evento. Cambio de estado negativo o desautorización pausa nuevos cobros. Se verifica el pago por GET en la cuenta autenticada antes de liquidarlo. Mercado Pago usa URL de notificación por cuenta; selector no firmado por sí solo, se verifica firma y se vuelve a consultar recurso con token de esa cuenta, collector_id, entorno y vínculo exacto antes de liquidarlo. Eventos de cuentas vinculadas no pueden marcar facturas SaaS como pagadas. Los antiguos sin vínculo se rechazan al habilitar B8; revisar manualmente.
- B7 sigue activo: reembolso de resultado incierto sin correlación inequívoca permanece bloqueado. Las nuevas operaciones no usan secretos globales como fallback si B8 está habilitado, ni si una barbería ya tiene vínculos y se deshabilita el flag. Las barberías sin vínculo conservan comportamiento anterior mientras el flag esté desactivado. Los cobros SaaS de la plataforma siguen independientes.

## Configuración de entorno
Mantener REFUND_EXECUTION_ENABLED=false y TENANT_PAYMENT_ACCOUNTS_ENABLED=false hasta verificar. No se crean cuentas, aplicaciones, secretos ni webhooks reales en esta fase.
- APP_URL: URL exacta oficial; registrar APP_URL/api/payments/accounts/callback en ambos paneles OAuth. PKCE habilitado en MP.
- TENANT_PAYMENT_ACCOUNTS_ENV=test en entorno aislado; live solo después de validar. PAYMENTS_MODE=live significa llamada a API externa (incluso test); nunca poner claves productivas en entorno de prueba. Base, dominios y webhooks de prueba separados.
- STRIPE_CONNECT_CLIENT_ID, STRIPE_SECRET_KEY (sk_test_ o sk_live_ según entorno), STRIPE_CONNECT_WEBHOOK_SECRET (diferente de STRIPE_WEBHOOK_SECRET).
- MERCADOPAGO_OAUTH_CLIENT_ID, MERCADOPAGO_OAUTH_CLIENT_SECRET, MERCADOPAGO_CONNECT_WEBHOOK_SECRET; token vendedor devuelto por OAuth, no pedirlo al usuario. Configurar el webhook de pagos y verificar que Mercado Pago preserve el parámetro account de notification_url; sin selector no se concilian automáticamente pagos vinculados.
- ENCRYPTION_KEY estable y secreto; cambio/destrucción de clave puede impedir descifrar las conexiones, requiere reconexión segura.

## Pruebas y límites
Pruebas con PostgreSQL aislado y respuestas de API simuladas; dos barberías, autenticación financiera, OAuth estado/PKCE, test y producción aislados, credenciales cifradas, selección, expiración, firmas, cobro y reembolso exacto en cuenta original. No se contactan proveedores reales. Falta comprobar el contrato real de OAuth, permisos y SDK/API/headers con cuentas de prueba autorizadas, comportamiento de notificaciones MP y payouts, requisitos KYC, modos Stripe/MP, carga/concurrencia en Vercel. No hay renovación automática de tokens, cambio de cuenta legal ni comisiones marketplace, CFDI, payouts o reversión de transferencias.

Referencias oficiales:
- https://docs.stripe.com/connect/oauth-reference
- https://docs.stripe.com/connect/direct-charges
- https://docs.stripe.com/connect/webhooks
- https://www.mercadopago.com.mx/developers/es/docs/security/oauth/creation
- https://www.mercadopago.com.mx/developers/es/reference/authentication/oauth/_oauth_token/post
