# F04 — Escáner y canjes de fidelidad en caja

Trabajo local; requiere migraciones 0030–0034 en orden. No ejecutar SQL remota hasta que se apruebe el paquete completo.

- Caja/atención: escáner QR con BarcodeDetector nativo y cámara (HTTPS, navegador compatible, permiso explícito); la imagen se procesa en el dispositivo. Se detienen las pistas al cerrar, detectar un código, desmontar o bloquear la caja. Alternativa universal: lector USB/Bluetooth en modo teclado, pegar o introducir el código. Se requiere seleccionar cliente/cita, importe y validar antes de cobrar. La cámara física no se ha probado en este entorno.
- Acepta solo códigos temporales BT- y BC- con 48 dígitos hexadecimales. El QR de identificación de Wallet no es autorización de descuento. No se navega a URLs leídas.
- La cotización comprueba cliente, barbería, identidad verificada, recompensa/cupón, vigencia y saldo. El botón de cobro se bloquea al vencer una cotización. El servidor vuelve a validar de forma transaccional, sin confiar en el importe o descuento del navegador.
- Cupón: el token se liga al usuario que lo emitió y vence al mínimo entre cinco minutos y la fecha del cupón. La migración invalida los tokens de cupón previamente emitidos, no los cupones; el cliente solicita otro QR. No se permite combinar anticipos, otros cupones ni enlace de pago.
- Los canjes se confirman en la misma transacción que el cobro. Reintentos con el mismo checkoutRequestId devuelven la misma venta; solicitudes distintas con un mismo QR solo pueden producir un cobro. Si el total cambia o el efectivo no alcanza, el canje se revierte con toda la transacción.
- Historial por barbería con cliente, personal, beneficio, puntos, descuento, venta y estado/reembolso. Acceso OWNER/RECEPTIONIST sin suplantación. Paginado de 25 (hasta 201 páginas). Se mantiene el registro histórico aun si la venta se reembolsa; no se reactiva el token. La tabla tiene RLS, revocación de acceso directo, unicidad doble y verificación diferida del cobro. No almacena QR ni su hash. El nombre del beneficio queda congelado al canjear; los registros anteriores que pueden reconstruirse desde códigos usados se importan con el nombre de catálogo al migrar y se etiquetan como históricos. Las eliminaciones administrativas de tenant siguen la política de borrado de datos existente.
- Los códigos de recompensa conservan el flujo de puntos y reversiones F01.06B/C. El QR se valida nuevamente en el servidor incluso si el navegador tiene el reloj alterado. El POS conserva su propia solicitud pendiente de sesión para reintentos; el historial no contiene el QR.
- Pruebas: token expirado, usuario distinto, tenant distinto, concurrencia, idempotencia, total incorrecto, efectivo insuficiente, historial inmutable, reembolso y formatos QR. Pendiente prueba de cámara/lector físico con hardware real.

## Refuerzo local — F04 (22 de diciembre de 2026)

Se conserva el diseño y las migraciones existentes (0030–0034; base acumulada hasta 0056).
No se redefine el programa de fidelidad ni se habilitan proveedores externos.

- Cámara: cerrar de forma determinista al detectar QR, cancelar, cambiar de pestaña, bloquear
  el lector o desmontar el componente. Cada captura conserva su propio elemento de vídeo;
  si el permiso llega tarde se liberan las pistas sin reabrir el visor. El cierre es idempotente.
- Cotización: requiere cliente o cita seleccionada y subtotal positivo. No se habilita con
  anticipos, código de gift card/paquete o enlace de pago. Cambios de cliente/cita, subtotal,
  propina, productos, método, código o cupón invalidan la cotización. Una respuesta HTTP
  anterior no puede restaurarla, incluso si se vuelve a seleccionar el importe anterior.
  Comprobación de tiempo adicional al iniciar un cobro; el servidor mantiene la autoridad
  sobre el vencimiento. Un reintento de cobro ya registrado no se bloquea por esa expiración.
- Pruebas Playwright: detector y cámara simulados; validación de formatos y permisos;
  cotización simulada para transiciones del navegador; escenario real contra API y PostgreSQL
  con una recompensa sintética, pérdida de respuesta deliberada, recarga, reintento con
  la misma solicitud y consultas de historial/aislamiento. No usar hardware ni dinero real.
- Fixture: `DEMO_SEED_CONFIRM=DISPOSABLE_LOCAL_DATABASE node --import tsx scripts/seed-f04-e2e.ts`
  después de las cinco semillas estándar en una BD desechable local recién migrada, con
  `NODE_ENV=test`, sandbox de notificaciones y pagos, y URL explícita de PostgreSQL local.
  No ejecutar en bases con datos reales. La CI propuesta prepara una base separada de la
  regresión general; no se ha ejecutado remotamente.

La cámara y lector USB/Bluetooth físicos, prueba móvil en dispositivos reales, TLS y
proveedores de producción continúan pendientes. La simulación de APIs de cámara no
acredita compatibilidad con un modelo de dispositivo ni lectura óptica de códigos.
