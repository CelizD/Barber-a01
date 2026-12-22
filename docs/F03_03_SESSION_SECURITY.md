# F03.03 — Unicidad y gestión de sesiones

Cambios locales sobre F03.02. No se modifica la configuración de producción,
Stripe ni las credenciales reales. No se ha publicado ni fusionado esta rama.

## Política

- Una sesión principal vigente por cuenta, independientemente de su rol.
  Prevalece la última autenticación completada correctamente (incluido MFA
  cuando corresponda), no el último intento de contraseña.
- Emisión y revocación serializadas con bloqueo de la cuenta, lista de
  revocación y restricciones únicas parciales de PostgreSQL.
- Cambio de contraseña y rotación MFA de Staff invalidan los tokens anteriores;
  se conserva el vencimiento absoluto original en la rotación de credenciales.
- El acceso asistido tiene una sesión separada, ligada al JTI del operador
  autorizado. No desplaza al propietario; se revoca con la sesión del
  operador. No permite gestionar los dispositivos ni ejecutar operaciones
  financieras sensibles como si fuera el propietario.
- Las APIs verifican la identidad actual, estado de la cuenta y de la empresa,
  sesión registrada, vencimiento y revocación. El cierre de sesión cancela
  también el desafío MFA pendiente; los desafíos consumidos no se reutilizan.
- Historial privado de las 30 sesiones más recientes, con prioridad para la
  actual y las activas. No devuelve JWT, JTI ni metadatos de dispositivo de
  soporte o de sesiones antiguas sin clasificación fiable.
- Revocación mediante identificador opaco, limitada al titular; auditoría
  transaccional de las operaciones de sesión. Los datos de IP y agente son
  informativos, no controles de identidad.
- Los cinco paneles ofrecen gestión accesible de sesiones. El cliente verifica
  vigencia al recuperar foco/conexión y cada 30 segundos mientras está visible.
  Un fallo de red no se interpreta como revocación. La validación del servidor
  es independiente del estado visual del panel.

## Migración y eventual publicación

La migración 0050 marca **todas** las sesiones previas como LEGACY y las
revoca. Las versiones anteriores no distinguen con fiabilidad el acceso
asistido. Es una decisión deliberada de seguridad: exige iniciar sesión una
vez después del despliegue y evita tratar un acceso asistido anterior como
principal. Coordinar aplicación y migración, sin admitir tráfico concurrente
de una versión antigua; conservar backup y revisar el plan de recuperación.
No ejecutar esta migración sobre producción sin autorización explícita.

Se validó en PostgreSQL local con un esquema previamente migrado: 14 sesiones
históricas, 12 inicialmente no revocadas, 0 sin revocar después; las 14
clasificadas como LEGACY y en la lista de revocación. Las restricciones
rechazaron una segunda sesión principal, acceso asistido sin padre y sesión
LEGACY sin revocar. El migrador omitió la migración al repetirlo; permite
emitir una nueva sesión principal.

## Límites y riesgos residuales

- Un JWT vigente robado sigue siendo un bearer token; no se distingue de una
  copia legítima hasta su rotación, revocación o vencimiento. No se implementa
  vinculación criptográfica al dispositivo. IP y agente pueden cambiar o
  falsificarse.
- Una solicitud ya admitida antes de la revocación puede terminar; las
  operaciones de sesión sensibles revalidan bajo bloqueo. No se garantiza
  borrar datos previamente visualizados o guardados fuera del servidor.
- No se amplía el plazo absoluto de sesión por actividad. Mientras el equipo
  esté sin conexión no puede detectar una revocación hasta reconectarse.
- La protección de replay MFA se aplica al desafío individual y a los códigos
  de recuperación. No se afirma impedir el mismo TOTP en desafíos diferentes
  correctamente autenticados dentro de su ventana temporal.
- Alcance de QA de navegador: Chromium y emulación responsive; no Safari,
  hardware móvil, prueba de carga comercial ni certificación completa WCAG.
  La restauración real de backups depende de herramientas y CI específicos.

## Validación local

- Vitest sobre PostgreSQL desechable, migraciones completas y datos de prueba:
  293 aprobadas, 0 fallidas y 1 omitida (restauración real de backup).
  69 archivos de prueba aprobados y 1 omitido.
- Siete escenarios nuevos de integración de F03.03: concurrencia real de cinco
  logins, logout antiguo, aislamiento de historial y revocación por titular,
  caducidad y actividad, rotación de contraseña, acceso asistido y revocación
  por dependencia, y consumo/cancelación de desafíos MFA.
- TypeScript aprobado y ESLint sin errores; se retiró la única importación
  sin uso detectada por ESLint.
- No se ejecutó CI remoto, ni se hizo push, merge ni despliegue.
- Compilación final de producción aprobada: 95 páginas estáticas generadas.
- E2E Chromium contra compilación final y PostgreSQL desechable separado:
  18/18 aprobadas en 48,3 s. Incluye contextos independientes, invalidación
  de una cookie copiada anterior, desconexión/reconexión, revocación móvil,
  CSRF y regresión de soporte en tiempo real. Next.js emitió una advertencia
  del runner preexistente por usar next start con output standalone;
  no impidió la ejecución de las pruebas.
