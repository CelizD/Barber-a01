# Roadmap V3 F05.01.07 — Preparación Android y entrega segura de enlace Wallet

Fecha: 24 de diciembre de 2026, Tijuana. HEAD local y remoto `main`
`2a6d205b8b6b7b850d421251f99f697cad091e5f`, [CI #158](https://github.com/CelizD/Barber-a01/actions/runs/51502761728) aprobado para el commit base. No AGENTS.md aplicable. Se preservan F05.01.01–06, código y evidencias, sin publicarlas. Como el Roadmap V3 define F05.01 a alto nivel (Google Wallet en dispositivos reales), se define esta subfase como preparación y validación de la entrega al navegador móvil, sin confundir emulación con certificación física.

## Hallazgo y corrección

El componente existente `LoyaltyGrowthWallet.tsx` sólo comprobaba el origen del
enlace de guardado. Con la respuesta sintética `https://pay.google.com/unexpected-path`,
Chromium en perfil móvil Pixel 7 navegó a esa ruta en vez de rechazarla. La prueba
fue interceptada localmente: no hubo contacto con Google. Se reproduce con la
compilación final de F05.01.06 y PostgreSQL desechable.

- Sólo se admite la URL exacta de guardado de referencia generada por el backend
  existente: HTTPS, host canónico, ruta `/gp/v/save/`, tres segmentos base64url
  compactos, sin espacios, otros puertos, credenciales, query, fragmento, escapes
  o rutas adicionales. Límite defensivo de 8192 caracteres, holgado para la firma
  RSA y el objeto referenciado actuales. No se descodifica ni confía en claims
  del JWT desde el navegador; el guard controla navegación, no certifica firma,
  identidad ni aceptación en Google.
- JSON inválido y URL ausente/malformada fallan cerrado, con mensaje fijo sin
  reflejar el enlace. La petición de emisión no sigue redirecciones HTTP y usa
  cache no-store. No cambia el protocolo de descarga de Apple, las rutas del
  backend, el ledger, los flags, la firma ni las condiciones de emisión.
- No se incorpora código de simulación a producción: el doble HTTP existe sólo
  en Playwright.

## Prueba móvil local

`tests/e2e/google-wallet-mobile.spec.ts` usa perfiles de Chromium Pixel 7 y
Galaxy S24 (viewport, touch y user agent emulados). El portal, login, membresía,
permisos, consulta de datos y API con Wallet deshabilitado son los existentes,
sobre PostgreSQL de fixture. Se comprueba ausencia de desbordamiento horizontal
y acceso al módulo desde el menú móvil.

Se intercepta la respuesta de crecimiento para simular únicamente disponibilidad
del botón Google; después se intercepta la respuesta de emisión para probar
el handoff. La prueba consulta por separado la API real deshabilitada y exige
403/503, no-store, sin enlace. La URL positiva se firma en memoria con RSA
sintético y el helper real `saveGoogleLink`, no se almacena la clave ni se solicita
un objeto real. Todas las solicitudes externas del navegador se interceptan
antes de salir, incluidos destinos negativos; service workers se bloquean en
ese contexto para asegurar la intercepción. La UI del proveedor se reduce a una
página de destino sintética. La firma de referencia, la emisión y el transporte
REST simulados se prueban por separado en los 30 casos del backend.

| Caso | Criterio local |
| --- | --- |
| Ruta Google inesperada | Rechazo, sin navegación. |
| Host ajeno o sufijo engañoso | Rechazo, sin navegación. |
| Credenciales en URL | Rechazo, sin navegación. |
| Query, fragmento, newline o escapes | Rechazo, sin navegación. |
| Token incompleto, URL muy larga o ausente | Rechazo, sin navegación. |
| HTTP 503 | Feedback visible, botón reutilizable, sin navegación. |
| URL de referencia firmada sintéticamente | Handoff interceptado exactamente una vez; nunca Google real. |
| Flags de emisión desactivados | API real rechaza y no devuelve enlace. |

El escenario no prueba el sistema operativo ni el almacenamiento de Google
Wallet, App Links nativos, aceptación de la cuenta, PWA instalada, actualización
de un pase guardado, notificaciones, accesibilidad real, el botón Atrás ni
conectividad fuera del navegador de laboratorio. No se autoriza la activación
para probarlos.

## Matriz de certificación real — NO EJECUTADA

Seguir primero el [runbook de preflight F05.01.02](ROADMAP_V3_F05_01_02_PREFLIGHT.md)
y [recuperación F05.01.06](ROADMAP_V3_F05_01_06_RELIABILITY.md). No iniciar hasta
contar con aprobación explícita, cuenta/emisor Demo QA separados, clase Loyalty
QA, cuenta tester autorizada, servicio de QA y origen HTTPS aislado de producción.
Usar únicamente usuarios/barberías/clientes/puntos sintéticos y credenciales
temporales inyectadas fuera del repositorio. Google Demo con modo local `live`
significa transporte real, no simulación. No publicar ni solicitar acceso de
publicación. La certificación técnica no habilita producción.

| ID | Ensayo en dispositivo QA | Evidencia mínima / criterio | Estado actual |
| --- | --- | --- | --- |
| A01 | Offline config y posterior lectura OAuth/clase autorizada | Emisor/clase/estado/permisos confirmados; no escrituras antes de autorización. | Pendiente proveedor |
| A02 | Chrome Android, cuenta tester, guardar pase | Registrar versión SO/Chrome/Wallet, confirmación de alta y pase visible; un único objeto. | Pendiente físico |
| A03 | Navegación desde PWA instalada, retorno al portal; cancelar y repetir | Regresa al portal con sesión coherente; no duplica tarjetas ni canjes. | Pendiente físico |
| A04 | Segundo cliente de otro tenant y usuario ajeno al Demo | No exposición ni emisión fuera de scope/testers. | Pendiente proveedor/físico |
| A05 | Otorgar, canjear, revertir y vencer puntos | Saldo del objeto/dispositivo converge con ledger; registrar latencia real. | Pendiente proveedor/físico |
| A06 | Suspensión y restauración de plan | Objeto temporalmente INACTIVE y luego misma identidad tras restituir derecho. | Pendiente proveedor/físico |
| A07 | Revocación voluntaria e identidad; nueva emisión | Objeto original INACTIVE y saldo cero, nueva emisión con ID distinto; medir caché/retraso. | Pendiente proveedor/físico |
| A08 | Pérdida de red, fallo de proveedor, reintentos, lease y recuperación | Estado durable, sin pérdida de puntos ni duplicado; observar Staff y medir backlog/pool. | Pendiente proveedor/físico |
| A09 | URL expirada, volver, segundo intento y teléfono sin Wallet | Feedback y camino alterno web; no afirmar comportamiento nativo antes de medir. | Pendiente físico |
| A10 | Cierre QA y control de costes | Revocar pases sintéticos autorizados, verificar conciliación, desactivar flags, cerrar credenciales; conservar evidencia sanitizada. | Pendiente proveedor |

### Captura de evidencia real

Por ensayo: fecha/hora y zona, commit desplegado en QA aislado, perfil de
dispositivo (modelo, versiones OS/navegador/Wallet), ID del ensayo, resultado
observado, latencia de cola/proveedor/dispositivo medida por separado, categoría
de error sanitizada, alcance de fixture y responsable. No copiar enlaces JWT,
credenciales, tokens OAuth, nombres/correos de personas, QR, cookies ni cuerpos
de proveedor. Capturas de pantalla sólo si anonimizadas. No inventar resultados
ni contar una simulación como prueba real.

GO de QA real sólo tras evidencias A01–A10, resolución de incidencias altas y
críticas, autorización de costes y revisión de migraciones/rollback/scheduler.
NO-GO de lanzamiento sigue independiente de Wallet, de F04.16–19 y de las demás
certificaciones. No iniciar F05.01.08 ni otra fase automáticamente.

## Evidencia local

Ver [validation.txt](evidence/F05_01_07/validation.txt).

## Decisión de cierre local

La ejecución integral aprobó 467 pruebas Vitest, incluidas 30 pruebas del backend Wallet,
12 pruebas condicionales verificadas en sus etapas independientes, 80 pruebas Node de
infraestructura, 66 migraciones desde cero y 32/32 pruebas Playwright sin reintentos.
Lint, TypeScript, preflight sintético y build aprobados. Auditoría de dependencias sin
vulnerabilidades altas/críticas; permanece una moderada preexistente. No se agregó
ninguna migración ni se modificó el catálogo comercial.

F05.01.07 queda **cerrada exclusivamente en alcance local**. NO-GO para certificación
de dispositivos físicos y Google Wallet real hasta completar A01–A10 con autorización.
La subdivisión F05.01.07 se documenta como preparación móvil y entrega segura del enlace,
dado que el roadmap general no enumera esta subdivisión. No se inicia F05.01.08.
