# F02 — Sincronización de Google Wallet

Implementación local. Requiere 0030, 0031 y 0032 en orden antes de publicar. Apple Wallet conserva su flujo F01.06D.

- Un objeto Google por tarjeta, usuario verificado y emisor. El ID remoto se deriva de un UUID persistente; no se utiliza como autorización de canje.
- La emisión crea o actualiza el objeto por API REST y sólo entrega el JWT de guardado (referencia al objeto existente) tras sincronizarlo y volver a comprobar la membresía.
- Cada movimiento de puntos marca la fila pendiente; un número de revisión impide perder cambios simultáneos. Una concesión con expiración y token protege la finalización del trabajo. La eliminación de tarjeta conserva y reactiva la obligación de revocación.
- Se procesa el saldo disponible real, incluida la caducidad. Los objetos ya sincronizados se revisan diariamente, incluso cuando no hay movimientos: el perfil desvinculado o programa inactivo produce una tarjeta INACTIVE sin saldo.
- Reintentos de red, 408, 429 y 5xx con espera exponencial; tras ocho intentos o error permanente se registra FAILED. Sólo se guardan categorías seguras, nunca respuestas completas, claves o tokens.
- El cron existente procesa hasta tres objetos por ejecución; para volumen real, configurar un scheduler autorizado para GET/POST /api/cron/google-wallet con Bearer CRON_SECRET y frecuencia adecuada. No se añade un cron Vercel por defecto. El saldo del portal sigue siendo autoritativo; la tarjeta es eventual, no un instrumento de pago.
- Activación posterior: LOYALTY_WALLET_ENABLED=true, GOOGLE_WALLET_SYNC_MODE=live, GOOGLE_WALLET_ISSUER_ID, GOOGLE_WALLET_CLASS_ID (clase Loyalty aprobada del mismo emisor), GOOGLE_WALLET_SERVICE_EMAIL, GOOGLE_WALLET_PRIVATE_KEY (PKCS#8), APP_URL=https://... . Autorizar la cuenta de servicio para el emisor. No crear objetos reales hasta aprobar credenciales, publicación del emisor y prueba en dispositivo.
- Para diagnóstico administrativo, revisar la tabla privada public.loyalty_google_sync (estado, intentos, last_error, próxima ejecución). Tras corregir una causa permanente, el administrador SQL puede reencolar una fila específica con status='PENDING', attempts=0, next_attempt_at=now() WHERE id=... AND status='FAILED'. No exponer esta tabla a clientes. Rotar claves del mismo emisor es posible; cambiar emisor/clase requiere plan de migración y revocación previa de los objetos antiguos.
- F01.06D no estaba publicado cuando se creó F02. Si existieran objetos emitidos con el flujo anterior, requieren migración explícita; no se asume su existencia ni se crean duplicados intencionalmente.
- Prueba local usa claves generadas y un proveedor simulado; no se ha verificado recepción en teléfono ni aprobación por Google.

Diagnóstico local de lanzamiento y criterios GO/NO-GO: [F05.01.17](ROADMAP_V3_F05_01_17_WALLET_RELEASE_READINESS.md).
