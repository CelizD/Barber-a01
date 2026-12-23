# F04 — Evidencias locales (2026-12-22)

Alcance: escáner de QR de fidelidad, canjes en caja y recuperación. Base acumulada F03,
commit inicial `74a51b04d67fbdd5dcfaea12d5160b6430cafbe5`. No se modificó GitHub,
no se desplegó, no se accedió a producción ni se operó dinero real.

## Ejecuciones

- PostgreSQL 16.16 loopback, 56 migraciones aplicadas desde cero en bases separadas:
  regresión inicial, navegador y repetición de regresión. Las semillas de F04 solo se
  aplicaron a la base de navegador desechable en modo sandbox.
- Lint completo: código 0. TypeScript: código 0. Build Next.js 15.5.31: código 0,
  96/96 páginas estáticas generadas.
- Regresión inicial: 380 aprobadas, 1 fallo (B7 rotación MFA financiero), 4 omitidas.
  El error fue "Credenciales incorrectas o código ya utilizado" en el intento válido
  posterior al intento con contraseña incorrecta. El TOTP de la prueba depende de
  una ventana estricta de 30 segundos; el caso se estabilizó fijando Date.now durante
  la prueba (no se cambió la lógica de autenticación).
- Regresión repetida desde cero con el ajuste: 84 archivos aprobados, 3 omitidos;
  381 pruebas aprobadas, 4 omitidas opt-in, cero fallos; 252.68 s.
  ESLint focal de pruebas modificadas: código 0.
- Chromium: 24/24 pruebas, incluidas las tres nuevas de F04, sin reintentos.
  Se ejecutó sobre el build local, no sobre un despliegue.

## Nuevas pruebas

1. Detector simulado: códigos Wallet/URL y múltiples QR no son canjes; un código BT
   válido se captura. Liberación de pistas al leer, cerrar, ocultar pestaña, bloquear
   con enlace de pago y al llegar tarde el permiso. Se cubre permiso denegado y detector
   no disponible. No se simuló una imagen óptica ni se usó una cámara física.
2. Teclado/Enter y cotización simulada: cliente obligatorio, método incompatible,
   restaurar selección no restaura cotización; vencimiento bloquea checkout; respuesta
   tardía descartada cuando se modifica y restaura el subtotal.
3. Canje real de recompensa contra APIs autenticadas y PostgreSQL: saldo inicial,
   código emitido por cliente verificado, descuento 5,000 centavos sobre 20,000;
   total 15,000; efectivo 20,000; cambio 5,000. Efectivo corto bloqueado.
   Se abortó la respuesta HTTP después de que el servidor confirmó la venta; recargar
   y reenviar exactamente el mismo body con el mismo checkoutRequestId devolvió el
   mismo ID de venta. Historial contiene un único canje de 10 puntos; saldo neto
   disminuye 9 (10 debitados, 1 ganado). No contiene el token. Cliente no puede cotizar
   ni leer historial de POS; otro tenant no puede cotizar ni ve ese historial; origen
   ajeno rechazado; token usado no puede volver a cotizar.

Los tests PostgreSQL existentes de recompensas y cupones pasaron como parte de la
regresión, incluidos atomicidad, concurrencia, expiración y reembolso.
No se agregó migración: se conserva el esquema 0056 y las restricciones existentes.

## Pendientes

- Cámara física y lector USB/Bluetooth reales, matriz móvil/navegadores compatibles y
  pruebas bajo TLS de producción.
- Revisiones de entornos, secretos, proveedores de pagos/Wallet y recuperación real
  documentadas en F03; pruebas opt-in de infraestructura/backup/Stripe no repetidas en
  este bloque (ya se ejecutaron en la fase anterior).
- CI de GitHub no ejecutado; cambios en configuración de CI solo en archivos locales.
- Este resultado no equivale a aprobación de producción ni autorización de despliegue.
