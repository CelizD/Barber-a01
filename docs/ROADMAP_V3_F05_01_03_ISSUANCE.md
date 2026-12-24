# Roadmap V3 F05.01.03 — Emisión local de tarjetas digitales Google Wallet

Fecha: 24 de diciembre de 2026, Tijuana. Base local/remota verificada: `main` `2a6d205b8b6b7b850d421251f99f697cad091e5f`; [CI #158](https://github.com/CelizD/Barber-a01/actions/runs/51502761728) corresponde al commit de base, no a este trabajo sin publicar. Se preservaron los cambios locales y evidencias de [F05.01.01](ROADMAP_V3_F05_01_01_AUDIT.md) y [F05.01.02](ROADMAP_V3_F05_01_02_PREFLIGHT.md). No se encontró AGENTS.md en el checkout ni sus ancestros.

## Alcance y seguridad

- Reutilizar POST `/api/client/loyalty/wallet`, `issueGoogleWallet`, `GoogleWalletProvider`, cola durable, miembros verificados y entitlement existente. No se crean nuevos módulos ni migraciones.
- PostgreSQL 17.12 desechable sobre loopback, roles y datos sintéticos, variables de proceso exclusivas del laboratorio. Node 22.24.0, pnpm 12.21.0. No se carga ningún secreto productivo.
- Las pruebas ejercen el handler real y validación de sesión registrada, cookie simulada de Next.js, SQL real, firma RSA real con clave generada en memoria y el transporte REST existente contra un doble estricto de fetch. No se envían solicitudes externas ni se abre el enlace generado.
- Sólo dentro del proceso de prueba, después de instalar el doble de transporte, se selecciona la rama de ejecución `live` con credenciales sintéticas; se restaura el entorno en finally. Los modos del repositorio y despliegue continúan desactivados por defecto.

## Hallazgo y solución

W05 (alta en control de acceso): el plan se verificaba antes de la emisión, pero no al entregar el enlace después de I/O. El escenario cambia el plan de la barbería a una versión de fixture sin Wallet durante el POST simulado al proveedor. Antes: HTTP 200 cuando debía fallar cerrado; 15 de 16 pruebas pasaban.

Corrección en `src/modules/loyalty/google-wallet.ts`: verificar entitlement también al entrar al servicio, antes del registro y de cualquier transporte. Tras las operaciones remotas y la firma, comprobar en una consulta SQL con un snapshot actual la pertenencia autorizada, email, tenant, cliente, usuario, emisor, clase, tarjeta no borrada, estado ACTIVE/SYNCED, revisión coincidente y entitlement; sólo entonces entregar el enlace. El método devuelve error si alguna condición falta. No amarrar una transacción de base de datos a la entrega HTTP ni prometer revocación instantánea de enlaces previamente emitidos.

## Aceptación específica

Cuatro nuevos casos en `tests/google-wallet-sync.test.ts`, reutilizando el fixture del archivo:

| Caso | Evidencia |
| --- | --- |
| Emisión desde ruta autenticada, cinco solicitudes concurrentes y repetición | Una fila, un objeto remoto simulado, un POST de creación; balance 25, QR de tarjeta, URL del portal, JWT RS256 de referencia, expiración de 600 segundos, no-store, sin email del cliente en el objeto. Las solicitudes pendientes no devuelven enlace y pueden reintentarse. |
| Autorización y aislamiento | Sin cookie 401, OWNER 403, origen ajeno 403, UUID inválido 400, otro cliente/barbería 503, función desactivada 503; sin llamadas a proveedor ni nuevas filas. |
| Pérdida de respuesta al crear | El objeto ya existe en el doble, cola PENDING/NETWORK, respuesta sin enlace ni diagnóstico privado, no anticipa backoff; reconciliar tras adelantar vencimiento del fixture por SQL conserva el mismo ID sin segundo POST. |
| Revocación de derecho durante emisión | Antes 200; después 503 sin enlace, siguiente petición 403, invocación directa del servicio rechazada sin nuevas llamadas al doble. |

Las pruebas previas de sincronización (12), incluyendo fallos y revisiones concurrentes, se mantienen. El contrato de errores y la configuración de precios no se cambian.

## Límites

- Este bloque acredita emisión simulada; la autenticación del proveedor, existencia/aprobación de issuer/class, permisos, instalación de pase y comportamiento en teléfono Android real no quedan certificados.
- Un objeto simulado ya creado puede quedar en estado ACTIVE si el plan cambia durante el transporte; no se entrega enlace nuevo. La reconciliación de objetos ya entregados por cambios de plan, incluidos los intervalos de expiración, y efectos remotos inciertos requieren evaluación específica posterior; no se declara revocación real ni se inicia F05.01.04.
- No se modifican los workflows, el catálogo comercial, servicios externos, Supabase, Vercel, Stripe ni Cloudflare. No commit, push, PR, merge ni despliegue.

## Evidencias

Ver [validation.txt](evidence/F05_01_03/validation.txt) para resultados de la ejecución y decisión de alcance local.

## Decisión de cierre local

**F05.01.03 CERRADA EN SU ALCANCE LOCAL.** 16/16 Google Wallet (cuatro nuevas),
453 pruebas de suite general aprobadas (12 condicionales ejecutadas aparte),
80/80 Node infraestructura, 64 migraciones en cada base nueva,
todas las integraciones aisladas aprobadas, lint, typecheck, build y 29/29 Playwright
sin reintentos. Instalación congelada y umbral high/critical aprobados; queda
registrada una vulnerabilidad moderada de desarrollo preexistente.
Sin cambios de esquema, dependencias o publicación. NO-GO de proveedor real/
producción. F05.01.04 no iniciada.
