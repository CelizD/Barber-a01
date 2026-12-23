# F05 — Campañas y notificaciones

- Migración 0035, después de 0034. La audiencia se calcula con la fecha de la barbería para cumpleaños (29/febrero pasa al 28 en años no bisiestos) y días de recuperación configurados (30 por defecto si no hay regla).
- Ocho segmentos: todos, inactivos, VIP, vencimiento, nuevos, cerca de recompensa, cumpleaños y recuperación. Las campañas se programan individualmente, no se crean campañas recurrentes en automático. Las automatizaciones internas de puntos de F01.06C siguen separadas.
- Vista previa al programar; audiencia congelada al crear (no se añaden nuevos destinatarios después), revalidación completa antes de enviar. Cliente verificado, afiliado activo, consentimiento del canal y consentimiento específico para cumpleaños/recuperación. Opt-out posterior impide nuevos envíos. Puede haber un envío en tránsito cuando se cancela.
- Límite de 50 destinatarios por campaña, una por canal, barbería y modo (sandbox/live) en una ventana de 24 h; enfriamiento de 24 h por cliente/canal/barbería/modo. Cancelar libera la cuota solamente si ningún destinatario llegó a un intento. La cola caduca 24 horas después de la fecha prevista. Horario real 09:00–20:00 de la barbería.
- Reintentos solamente por respuesta explícita 429: cinco y diez minutos como mínimo, máximo tres intentos. No se reenvían respuestas ambiguas (timeout, 5xx, caída tras la reclamación). Estadísticas distinguen aceptación del proveedor de entrega efectiva (sin métricas de apertura/clic). 
- Calendario semanal en hora local del dispositivo y hasta 120 campañas recientes. La vista previa usa la hora local de la barbería para los segmentos dependientes del día.
- Producción requiere LOYALTY_CAMPAIGNS_MODE=live, NOTIFICATIONS_MODE=live para correo, RESEND_API_KEY, RESEND_FROM_EMAIL y APP_URL HTTPS. Para push: NEXT_PUBLIC_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT y permiso del dispositivo; únicamente una suscripción vigente por destinatario. Las variables actuales de Resend no activan campañas por sí solas.
- Endpoint GET/POST /api/cron/loyalty-campaigns exige Bearer CRON_SECRET en producción y LOYALTY_SCHEDULES_ENABLED=true. La configuración existente de vercel.json propone cada 30 minutos (minutos 15 y 45), no se modifica aquí. La ruta procesa hasta cinco envíos por ejecución, con reclamación durable por trabajo en cron_job_runs (no bloqueo advisory compartido). Una reclamación estancada requiere revisión operativa conforme a F03 antes de continuar, y una entrega ambigua no se reenvía. Cinco por media hora no garantizan tiempos de entrega ni vaciado de múltiples colas antes de caducar. No activar scheduler de producción sin autorización. 
- Sandbox por defecto y por campaña, sin llamadas externas. Probar en HTTPS real los navegadores compatibles (iOS requiere PWA instalada), configurar VAPID y validar correo/push con destinatarios internos antes de habilitar live.


## Refuerzo local F05 — 22 de diciembre de 2026

- Migración 0057 conserva el tipo de solicitud (inmediata o programada) en los nuevos trabajos,
  sin reinterpretar ni alterar filas históricas; en las filas antiguas se mantiene la
  comprobación anterior, porque no puede reconstruirse con certeza la intención.
  La misma solicitud devuelve el mismo identificador; cambiar el contenido, tipo de fecha
  o fecha explícita requiere otro identificador. Una solicitud que ya existe no cambia
  de modo al reintentar.
- Validación de dueño activo y perteneciente al tenant en programación/cancelación, además
  del control de sesión en las rutas HTTP. Aislamiento de cuota y enfriamiento por modo:
  la simulación no consume presupuesto de envío real. Las cancelaciones que ya tuvieron
  intentos conservan su cuota para prevenir eludir el límite por canal.
- La cancelación serializa con la creación por tenant y con el reintento 429 por trabajo.
  No reabre pendientes después de cancelar. Si un proveedor ya tiene un mensaje en
  tránsito, no se promete retirarlo ni borrar el historial.
- Resultados FAILED y UNCERTAIN (incluidas reclamaciones de envío antiguas) degradan
  la ejecución durable del cron, sin persistir el contenido del proveedor. Los fallos de
  entrega y los fallos de ejecución del worker siguen siendo distintos.
- El panel muestra el modo de cada campaña, incluso si cambia el modo global; descarta
  la vista previa al cambiar segmento, canal o fecha y permite cancelar pendientes
  aunque haya un envío en procesamiento.
- Pruebas en PostgreSQL: ocho segmentos, fecha local, 29/febrero, consentimiento,
  push con suscripción y baja, identidad activa, audiencia congelada, límites,
  idempotencia y concurrencia, cancelación, caducidad, aislamiento de modos/tenants,
  reintentos 429 y respuesta ambigua 503 con adaptador de correo simulado.
- Navegador: cliente sintético del fixture F04, consentimiento real por API,
  vista previa, calendario, programación/cancelación, ejecución manual del cron local
  en sandbox con secreto de prueba, historial, ausencia de reenvío, revocación y permisos.
- El cron de navegador sólo se habilita en la base desechable y en modo sandbox.
  No se cambia ninguna configuración de producción.
