# F05.01.10 — Protección distribuida de Google Wallet

24 de diciembre de 2026, Tijuana. Trabajo exclusivamente local, basado en
`dbeda6402a49521bedd32da7f3828d008b3d08e2` (PR #71, F05.01.01–09).
No se autoriza publicar, migrar producción ni activar proveedores.

## Hallazgos y correcciones

| Riesgo previo | Corrección |
| --- | --- |
| Muchas cuentas válidas podían superar la capacidad pese al control por cuenta | Reserva atómica de emisor y negocio, después de sesión, pertenencia, plan y control por cuenta |
| El HTTP 429 frenaba solamente el lote actual | Circuito persistente por emisor, compartido por cron y emisión, recuperación con una prueba exclusiva |
| Las instancias podían iniciar solicitudes de distintos objetos simultáneamente sin techo común | Tres permisos con lease, generación y token únicos; el tercer permiso se reserva a conciliación |
| El contador Wallet de autenticación carecía de retención propia | Limpieza acotada con índice parcial, filtro exacto del espacio de nombres y exclusión de bloqueos activos |
| El panel mostraba obligaciones, pero no saturación ni interrupciones | Evidencia agregada en Staff MFA, no identificadores ni datos de proveedor |

## Política local (no cuotas oficiales)

- Conservar límite anterior de 12 solicitudes de emisión por cuenta y 15
  minutos; agregar 60 por negocio y 240 por emisor por ventana UTC fija de
  15 minutos. El emisor se protege aunque cambie la clase o la clave del
  servicio. Si cualquiera se agota, HTTP 429, Retry-After y no-store, antes
  de crear obligaciones o firmar. La reserva del emisor no se cobra si el
  negocio está agotado. Las reservas se cobran aunque la emisión posterior
  falle. El cambio de ventana puede permitir ráfagas en torno a su frontera.
- Circuito cerrado: hasta 3 permisos simultáneos, 2 de emisión y 1 reservado
  a cron (cron puede utilizar los otros si están libres). Un permiso dura
  120 s; timeout de transporte existente 12 s. Un objeto sigue protegido
  por lease y advisory lock propios. Se comprueba el permiso otra vez antes
  de despachar. Las operaciones ya en vuelo no pueden revocarse.
- Fallos transitorios acumulados entre éxitos: 3 abren por 60 s; HTTP 429
  abre inmediatamente, con Retry-After numérico o fecha acotado a 60–3600 s.
  HTTP 401/403 e INVALID_KEY abren por 300 s; permanecen los estados y
  tratamiento de errores de objeto existentes. La apertura incrementa la
  generación: éxitos tardíos no cierran el circuito.
- Tras el enfriamiento sólo una prueba (half-open) puede usar la red.
  Éxito cierra; error reabre; ausencia de trabajo mantiene el estado para
  probar cuando exista una obligación. Un lease vencido puede recuperarse;
  resultados antiguos no pueden modificar el nuevo permiso.
- Circuito abierto/ocupado antes de reclamar no consume intento. La pérdida
  del permiso antes de despachar devuelve la obligación sin gastar intento
  (diagnóstico PERMIT_LOST, sin inferir que el circuito esté abierto);
  si hay revisión nueva conservar su presupuesto. Un pase vigente y
  sincronizado puede recibir enlace de referencia sin nuevo acceso remoto
  mientras haya cuota, sujeto a autorización final.
- La revocación local y durable no depende del circuito ni de las cuotas.
  La desactivación remota se concilia según prioridad existente al recuperar
  el transporte. No se promete revocación remota inmediata.
- Por invocación de cron habilitado: máximo 200 contadores vencidos por
  negocio y 200 por cuenta, con antigüedad superior a 24 h, nunca un bloqueo
  de acceso activo, una clave ajena a Wallet, una obligación o el ledger.
  Guardar emisores históricos y permisos (máximo tres por emisor); sustituir
  permisos vencidos mediante token. La limpieza no requiere Google.
- Monitorización local: por ventana de 15 min, admisiones y rechazos
  (contador rechazados saturado en 1 millón por emisor/ventana), negocios y
  emisores saturados, circuitos abiertos o por probar, permisos activos,
  aperturas acumuladas. No son facturación ni medición del proveedor.

## Seguridad y despliegue

Migración aditiva 0067, sin cambios a 0001–0066. Las tres tablas tienen RLS
habilitado sin políticas de acceso cliente y revocación explícita de grants
PUBLIC/anon/authenticated; claves SHA-256 de emisor y negocio, sin credenciales,
pases ni PII en claro. El reloj de BD y bloqueo transaccional por emisor
coordinan todas las instancias; no hay I/O remoto dentro de esa transacción.
El rol servidor es de confianza; no se conceden tablas ni funciones públicas.
El acceso de monitorización conserva su autorización Staff y no-store.

Aplicar 0067 antes de desplegar el código; sin ella la emisión/cron fallan
cerrados y la evidencia de continuidad no está disponible. No ejecutar
rollback destructivo ni purgar tablas manualmente con obligaciones activas.
En una futura configuración real los umbrales y cadencia se revisarán con
carga representativa y cuota aprobada. El control no sustituye firewall/WAF,
limitación de tráfico anónimo, control de altas masivas o supervisión de
costes; todavía consume consultas SQL por solicitud validada. Los límites
son decisiones defensivas de esta fase, no configuración comercial.

## QA

Evidencia reproducible local: [validation.txt](evidence/F05_01_10/validation.txt).
La validación utiliza PostgreSQL desechable, roles Data API sintéticos,
credenciales de prueba y transporte Google simulado. Se conserva NO-GO para
Android físico, credenciales Wallet, disponibilidad y cuotas reales, Vercel,
Supabase, Stripe LIVE y producción; no se inicia otra fase.
