# F03.04 — Seguridad avanzada de cuentas y dispositivos

Implementación local, basada en el commit F03.03 `1a21185`. No se modifica
producción, Stripe, credenciales reales ni se publica ningún cambio.

## Hallazgos y medidas

| Hallazgo previo | Medida |
| --- | --- |
| El JWT vigente era suficiente por sí solo | Cada emisión web genera una comprobación aleatoria independiente de 256 bits; el servidor conserva sólo el hash y exige ambas cookies. |
| Un JWT copiado podía iniciar el logout de su titular | Logout y salida de soporte verifican también la comprobación registrada, incluso si la sesión original ya terminó. |
| No había reconocimiento duradero de navegador por cuenta | Marcador aleatorio host-only de 90 días, asociado mediante hash por usuario, exclusivamente tras autenticación completa; se puede olvidar todo su historial asociado. |
| Las claves por cuenta e IP/email se truncaban y guardaban parte de la dirección | HMAC de claves normalizadas completas; límite atómico por cuenta antes de verificar la contraseña y validación de sintaxis de IP. |
| Las cuentas inexistentes evitaban el coste de scrypt | Se ejecuta una comprobación ficticia también para usuarios desconocidos, inactivos o rechazados por host Staff. No se promete eliminar toda diferencia temporal. |
| Los intentos limitados y el rechazo de una comprobación no eran visibles al titular | Eventos privados y paginación limitada a 30 recientes; deduplicación de comprobaciones rechazadas por sesión y alertas al primer intento bloqueado por cuenta/MFA. |
| La rotación de credenciales dejaba reconocimientos anteriores | Se borran los marcadores históricos y se rotan JWT, comprobación y marcador. |

El panel de sesiones ofrece actividad de seguridad y control para olvidar
navegadores. Olvidar no equivale a revocar: la sesión actual puede seguir
vigente; el próximo login se clasifica como nuevo. El usuario puede cerrarla
desde el control de F03.03. La API de actividad devuelve únicamente ID opaco,
tipo de evento y fecha; no expone JWT, JTI, pruebas, hashes ni marcadores.
La autorización utiliza el usuario autenticado, nunca un ID de cuenta del
cliente. Los accesos asistidos no pueden acceder a la actividad privada del
titular, modificar reconocimiento ni heredar el marcador del operador.

La comprobación se aplica a login, alta, MFA, rotación de contraseña y
secreto MFA, handoff asistido, consultas protegidas y cierre de sesión.
Se genera una comprobación nueva por emisión y nunca se incluye dentro del
JWT. Cookies HttpOnly, host-only, SameSite=Lax; Secure según configuración de
despliegue (obligatoria en producción). La comprobación tiene la duración de
la sesión; el marcador sin privilegios dura hasta 90 días. Reconocer un
navegador no cambia los permisos ni omite contraseña o MFA.

## Migración y despliegue futuro

0051 añade columnas de protección, reconocimiento y deduplicación e índices
para búsquedas por titular. Revoca las sesiones existentes que aún no tenían
comprobación y conserva el historial. En una actualización coordinada desde
F03.02/F03.03, esto supone volver a iniciar sesión una vez después del
despliegue. No ejecutar en producción sin autorización; realizar backup y
ventana de despliegue sin tráfico de instancias antiguas.

Se verificó con PostgreSQL 16.16 desechable, esquema hasta 0050, dos sesiones
activas (principal/asistida) y una revocada: después de 0051 ninguna quedó
activa y las dos antes activas se incorporaron a la lista de revocación.
Una sesión nueva con comprobación se pudo insertar. El migrador omitió 0051
al repetir la ejecución.

La ausencia de hash se rechaza fuera de NODE_ENV=test: la excepción de test
sólo permite fixtures antiguos explícitos. Todas las rutas web emiten con
comprobación incluso durante los tests. Nunca usar NODE_ENV=test en producción.

## Alcance y límites de seguridad

- La segunda cookie es otra credencial bearer, no un autenticador hardware
  ni una prueba de posesión no exportable. Una copia del JWT **solo** no
  funciona; quien robe las dos cookies vigentes puede utilizarlas hasta
  revocación/vencimiento/rotación. Tampoco impide acciones dentro de un
  navegador ya comprometido. Un marcador de reconocimiento robado no
  sustituye ninguna credencial; la identificación es informativa.
- Un fallo de comprobación o intentos fallidos no desconectan a un titular
  legítimo: permitirlo crearía una denegación de servicio remota. Se rechaza
  el acceso, se registra la señal y se limita el abuso; la rotación de
  credenciales revoca las sesiones antiguas automáticamente. Un aviso puede
  significar pérdida/borrado de cookies, no necesariamente un ataque.
- Los límites por IP dependen de que el proxy despliegue una política segura
  de cabeceras reenviadas. La política por cuenta es independiente de la IP;
  existe riesgo de bloqueo temporal malicioso por intentos sobre una cuenta.
- El registro de actividad es consultable dentro del panel; no se habilitan
  SMS, correo ni push reales. No se pretende identificar geolocalización o
  identidad física a partir de IP/agente.
- Se mantiene el vencimiento absoluto y las restricciones de soporte.
- Las políticas de retención/limpieza de registros históricos y rate-limit
  están fuera de esta fase; no se introduce borrado irreversible.
- QA de navegador en Chromium local, no Safari/iOS físico ni certificación
  o pentest externo. La restauración real de backups sigue requiriendo los
  binarios pg_dump/pg_restore y un entorno de recuperación adecuado.

## Validación final local (22 de diciembre de 2026)

- Vitest completo sobre PostgreSQL 16.16 nuevo, migraciones 0001–0051:
  70 archivos aprobados y 1 omitido; 300 pruebas aprobadas, 0 fallidas,
  1 omitida (restauración real de backup), 91,74 s.
- Siete pruebas nuevas de F03.04: JWT aislado, alertas deduplicadas,
  reconocimiento y olvido, separación entre empresas, rotación de
  credenciales, límite de intentos por cuenta con IP variable, MFA y claves
  completas. La regresión F03.03 también verifica que los accesos asistidos
  no puedan consultar ni olvidar dispositivos del titular.
- E2E Chromium 143 con base desechable independiente y compilación de
  producción: 19/19 aprobadas (56,9 s), incluido robo de JWT sin prueba,
  CSRF, reconocimiento/olvido del navegador y sincronización de soporte.
  Advertencia de runner preexistente: next start con output standalone;
  no impidió la ejecución.
- Tres ejecuciones adicionales de facturación Staff con esquemas parciales
  y completo, siguiendo la secuencia local del workflow CI modificada:
  3/3 aprobadas. Esto no equivale a la ejecución de CI remoto.
- TypeScript, ESLint y git diff --check: aprobados.
- Compilación final de producción: exit 0; 96 páginas estáticas
  generadas. No se ejecutó push, PR, CI remoto, merge ni despliegue.
