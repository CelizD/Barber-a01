# Roadmap V3 F05.01.09 — Seguridad de emisión bajo demanda y control de abuso

Fecha: 24 de diciembre de 2026, Tijuana. HEAD local y remoto main
`2a6d205b8b6b7b850d421251f99f697cad091e5f`, [CI #158](https://github.com/CelizD/Barber-a01/actions/runs/51502761728)
aprobado para la base, no para el código local. No AGENTS.md aplicable.
Se conservan F05.01.01–08, sus evidencias y migraciones 0065/0066.
El roadmap general no enumera esta subdivisión; se concreta el pendiente
de protección de tráfico de emisión bajo demanda de F05.01.08.

## Hallazgos reproducidos

- POST /api/client/loyalty/wallet leía JSON sin límite explícito y aceptaba
  propiedades desconocidas de tamaño superior al necesario. Una solicitud
  superior a 4 KiB emitió un pase en un proveedor **simulado**.
- Una emisión seguida de doce solicitudes concurrentes autenticadas no
  recibió ningún 429. El deduplicador de objetos evitaba duplicados pero
  no limitaba firmas, consultas, invocaciones o transporte futuro.
- Respuestas de error no siempre tenían no-store explícito.

## Corrección

1. Reutilizar `readBoundedText` (4,096 bytes) en POST y DELETE. El límite
   comprende longitud declarada y flujo, incluso sin Content-Length; JSON
   inválido responde 400, exceso 413. No se cambia el esquema de scope ni
   el formato válido para Google o Apple. Mantener mismo origen, sesión,
   rol CLIENT y ausencia de suplantación antes de leer el cuerpo.
2. Para el POST Google, tras validar membership, entitlement y flags de
   transporte, reservar atómicamente una operación en el mecanismo PostgreSQL
   existente `recordLoginFailure`, antes de la emisión/firma. La clave
   `wallet-issue:v1:` + HMAC-SHA256 del UUID del usuario (con secreto de
   sesión existente) separa este contador de los de login, MFA, acceso Staff
   y mutaciones públicas. No se introduce tabla nueva, cache por proceso
   ni credencial. No se guarda UUID en claro en el contador.
3. Decisión operativa local: máximo 12 reservas en la ventana de 15 minutos
   existente (ventana desde primera reserva; al alcanzar 12 se establece
   bloqueo de 15 minutos, permitiendo la reserva número 12). Solicitudes
   posteriores durante bloqueo devuelven 429 con Retry-After en segundos,
   sin emitir ni firmar; no amplían la expiración. No es ventana móvil ni
   valor comercial aprobado. Las reservas cuentan incluso si el proveedor
   falla o no se necesita nueva escritura. No borrar contador al tener éxito.
   Un cambio de sesión, tenant autorizado o IP no cambia la clave de cuenta;
   rotar JWT_SECRET sí cambia el namespace HMAC de los contadores, como en
   los otros controles actuales. La validez global del secreto/clock entre
   instancias sigue siendo requisito de despliegue.
4. DELETE conserva la revocación local y no consume ni consulta el
   presupuesto de emisión. El cron tampoco se somete a este límite.
   No se agregan restricciones de emisión a Apple en esta subfase. El límite
   de cuerpo y no-store de respuestas manejadas sí se comparten. Si falla la
   reserva en PostgreSQL, la ruta falla cerrada sin entrar a emisión.
5. El contador Staff de bloqueos de acceso excluye explícitamente el
   namespace Wallet; el API no expone sus claves. No confundir un usuario
   temporalmente limitado en Wallet con una cuenta bloqueada para iniciar
   sesión. Se reutiliza el panel/observabilidad existente.

## Validación local

PostgreSQL desechable, usuarios sintéticos; transporte Google interceptado
en memoria, firma RSA sintética. Dos regresiones inicialmente fallidas:
solicitud grande 200 en vez de 413; ninguna respuesta 429 tras la
decimotercera solicitud. Después: 35/35 Wallet.

- POST y DELETE, tamaño declarado excesivo y stream sin Content-Length:
  413; JSON truncado: 400; sin contacto y sin fila de pase.
- Una emisión seguida de 12 solicitudes concurrentes: 11 éxitos adicionales,
  1 HTTP 429; una solicitud posterior sigue limitada; Retry-After positivo y
  no-store, sin enlace. No se agrega contacto de proveedor al objeto ya
  sincronizado. El contador PostgreSQL contiene 14 reservas/intentos,
  incluyendo rechazados, con locked_until; nadie comparte su cuota por email.
- Scope ajeno denegado; una segunda cuenta emite independientemente.
  La revocación del primero sigue aceptándose mientras está limitado;
  prueba de vencimiento mediante ajuste de fechas sólo en fixture desechable:
  nueva emisión autorizada con nueva identidad del objeto.
- Regresión del panel Staff: fixture de bloqueo de login y de Wallet; la
  cifra de bloqueos de acceso aumenta únicamente por login, sin exponer claves.
- Se conservan pruebas de emisión/revocación/reintentos, plan/tenant/identidad,
  prueba de 1,000 obligaciones, mobile emulado y cron.

## Límites y pendientes reales

Este control reduce abuso por cuenta, no es cuota global del emisor, circuit
breaker distribuido, WAF, límite por tenant, protección frente a cuentas
masivas, ni garantía de consumo real. La consulta de autorización y el
contador todavía generan carga SQL por solicitud. No se afirma que la
infraestructura free soporte el tráfico ni se cambia la cadencia. Como los
otros contadores reutilizados, las filas persistentes requieren una política
de retención autorizada; no se eliminan datos históricos ni se añade un
barrido de producción. No medir ni publicar cuotas de Google sin autorización.
El propio proveedor y el dispositivo físico están pendientes (A01–A10,
F05.01.07); la capacidad sostenida real de F05.01.08 sigue NO-GO. El umbral
local de 12 se debe contrastar con UX, cuotas y presupuesto de QA autorizado
antes del piloto.

No modificar precios, producción, proveedores, flags, migraciones históricas,
Vercel, Stripe LIVE ni GitHub remoto. No iniciar F05.01.10 automáticamente.
Evidencias: [validation.txt](evidence/F05_01_09/validation.txt).

## Decisión

**F05.01.09 cerrada en su alcance local.** 35/35 Wallet, 472 Vitest,
12 condicionales verificadas aparte, 80/80 Node, 66/66 migraciones,
32/32 Playwright sin reintentos, lint/typecheck/build, preflight sintético,
instalación congelada y auditoría alta/crítica aprobados. Persiste una
vulnerabilidad moderada preexistente. NO-GO proveedor, Android físico,
capacidad sostenida real y producción. F05.01.10 no iniciada.
