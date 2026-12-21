# F01.05B9 — Blindaje de pagos y preparación para sandbox

Estado: local, no publicar ni modificar Supabase/Vercel de producción sin autorización. Complementa B7 y B8.

## Renovación de cuentas
- OAuth MP ahora conserva access_token y refresh_token juntos cifrados, ligados a tenant, vendedor, aplicación y modo. Nunca enviados por endpoints de listados.
- El monitor solicita renovación durante los siete días anteriores al vencimiento, verifica vendedor/MLM, permisos de lectura/escritura, modo y nueva expiración antes de guardar los dos tokens.
- La reserva IN_FLIGHT y generation se confirman en PostgreSQL antes de contactar MP; la misma credencial no se despacha dos veces. Excluye autorizaciones OAuth activas. Si el resultado no se conoce (timeout, caída, respuesta inválida o proceso interrumpido), NO se reenvía el refresh; marca RECONNECT, pausa cobros y requiere reconexión explícita del mismo vendedor. Una reserva abandonada se detecta tras dos minutos.
- Las conexiones B8 que no tenían refresh_token requieren reconectar una vez. Su access_token todavía válido se mantiene hasta vencer, salvo credencial corrupta. Nunca se cambia la identidad del receptor ni se usa la cuenta global como fallback.
- Stripe: consultas de cuenta de plataforma y conectada para verificar capacidades y país. Una respuesta negativa pausa cobros; la consulta positiva no reactiva automáticamente una cuenta deshabilitada. Un fallo de red genera alerta, no se interpreta como autorización ni como revocación.
- Owner y Staff ven salud, expiración y reconexión requerida. No ven tokens. Staff no puede conectar cuentas por el dueño.

## Webhooks
- Flag PAYMENT_WEBHOOK_QUEUE_ENABLED. Primero se comprueba firma y cuenta; solo después se guarda la entrega en payment_webhook_jobs. El payload se limita a los campos financieros necesarios (Stripe) o ID numérico (MP). No almacenar firma, cuerpo bruto, tarjetas, tokens ni datos del comprador.
- Identidad de entrega inmutable, FK cuenta/tenant/proveedor, RLS y sin permisos Data API. Stripe deduplica por cuenta + event.id; MP por cuenta + ID de pago + request-id, para permitir notificaciones posteriores de reembolso. Cada conciliación mantiene las validaciones B8 y deduplicación monetaria previa.
- Intento inmediato; si falla transitoriamente se reprograma con backoff (1,2,4,8,16 min), máximo seis intentos. Un 400/422 pasa a investigación por validación fallida. Lease recuperable de dos minutos, SKIP LOCKED, token de ejecución impide que un worker viejo cambie el estado nuevo. Si se repite una lectura del proveedor, la liquidación y el diario son idempotentes; el worker nunca envía un reembolso.
- 2xx solo después de confirmar procesamiento o recepción persistente; si no se confirmó guardado, responder 503 para el reintento del proveedor. Los eventos rechazados por firma no se guardan. Los eventos DEAD y reintentos pendientes aparecen en Staff. No hay botón de reenvío ciego de DEAD; requieren investigación y notificación nueva válida o conciliación autorizada.
- Los historiales no se borran automáticamente en esta fase; definir retención antes de habilitar a gran escala.

## MFA
- Nuevos secretos de usuarios, activación, rotación, operador Staff y seed local se guardan AES-256-GCM con marcador mfa:v1 y vinculación al UUID de usuario. Los secretos de rotación pendiente B7 se leen durante su breve vida restante. No se cambia el secreto TOTP de un usuario migrado.
- Desplegar primero el código compatible, con MFA_REQUIRE_ENCRYPTED=false y **el mismo ENCRYPTION_KEY estable de la aplicación**. No generar/reemplazar una clave existente. Respaldar base y custodiar clave por separado. Los secretos legacy Base32 son compatibles temporalmente; una autenticación financiera correcta los cifra y una verificación Staff TOTP correcta puede migrarlos.
- En un host confiable, después del despliegue compatible, con conexión a la base objetivo verificada y clave inyectada de forma segura: ejecutar `node --import tsx scripts/encrypt-mfa-secrets.ts`. Verifica los registros cifrados preexistentes, procesa lotes bajo bloqueo, no muestra secretos y es reejecutable. No ejecutar contra producción desde un entorno compartido ni poner claves en SQL/logs. Verificar desde SQL únicamente el conteo: `SELECT count(*) FROM users WHERE totp_secret IS NOT NULL AND totp_secret NOT LIKE 'mfa:v1:%';` Debe ser 0. Probar inicio de sesión y MFA financiero antes de habilitar MFA_REQUIRE_ENCRYPTED=true. No revertir a código antiguo que no puede leer secretos cifrados. Rotación/gestión externa de ENCRYPTION_KEY no incorporada en B9.

## Sandbox y agenda
Migraciones pendientes: 0023 -> 0024 -> 0025; ninguna se aplica en producción en esta fase. Configurar un entorno separado de producción (DB desechable, APP_URL HTTPS de prueba, aplicaciones OAuth y secretos propios de prueba). Variables:
- PAYMENTS_MODE=live para permitir API externa incluso de prueba; TENANT_PAYMENT_ACCOUNTS_ENV=test. Nunca claves productivas en pruebas.
- TENANT_PAYMENT_ACCOUNTS_ENABLED=true, PAYMENT_ACCOUNT_MONITOR_ENABLED=true, PAYMENT_WEBHOOK_QUEUE_ENABLED=true solo después de migraciones y configuración en sandbox.
- STRIPE_SECRET_KEY=sk_test_..., STRIPE_CONNECT_CLIENT_ID, STRIPE_CONNECT_WEBHOOK_SECRET diferente del secreto de plataforma. MP OAuth client id/secret, secreto Connect separado del de plataforma. APP_URL/api/payments/accounts/callback y PKCE S256.
- ENCRYPTION_KEY y CRON_SECRET independientes, aleatorios y solo en el servidor. REFUND_EXECUTION_ENABLED=false inicialmente. Probar cobros y luego habilitar reembolsos únicamente en sandbox autorizado si procede.
- Endpoint de mantenimiento GET/POST /api/cron/payment-readiness, autenticado por Bearer CRON_SECRET aun en desarrollo, sin datos sensibles en respuesta. Procesa hasta dos entregas y dos cuentas por ejecución; configurar un scheduler externo autorizado cada minuto (o capacidad equivalente). No se añadió cron a vercel.json para respetar cuota; no hay ejecución periódica real hasta configurar scheduler y activar flags. Ajustar capacidad en función de cola y número de cuentas, alertar si se acumulan.
- Validar manualmente: dos dueños con cuentas sandbox distintas; callback y PKCE, token rotado, webhook Stripe Connect/MP selector account, pago correcto, eventos repetidos, error temporal, expiración, devolución parcial/total y contabilidad. Separar suscripciones SaaS de las cuentas de barbería. Verificar contrato real de MP notification_url y webhooks, KYC y permisos. Pruebas automatizadas localmente simulan respuestas; no constituyen certificación real.

Referencia técnica: https://www.mercadopago.com.mx/developers/es/docs/security/oauth/renewal
