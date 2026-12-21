# F02.09 — Workers, cron y confiabilidad operativa

## Alcance y despliegue
- Aplicar la migración 0047 **antes** de desplegar el código. F02.08/0046 es su predecesora.
- Detener temporalmente los cron antiguos durante el cambio de versión; sus bloqueos de sesión no coordinan con los registros de la versión nueva.
- No se modificaron los horarios, secretos, modos de proveedores ni flags de activación de Vercel. No se habilitan pagos o envíos reales.
- Los siete trabajos tienen claves independientes. Una inserción atómica con índice único parcial impide que dos instancias ejecuten la misma clave, inclusive con un pooler en modo transacción. No se retiene una conexión durante el trabajo.
- Google Wallet comparte el mismo registro tanto en su ruta directa como desde recordatorios. Campañas y Apple Wallet mantienen su coordinación dentro de sus módulos.
- El cron compuesto de recordatorios y mantenimiento de pagos espera que terminen todos los procesos iniciados antes de cerrar su registro. La cola de webhooks también espera sus propias tareas.
- Si una escritura de confirmación falla, el trabajo permanece bloqueado hasta revisión. Las ejecuciones antiguas nunca se reclaman automáticamente.

## Monitoreo
Staff > Monitoreo y Churn incluye la última ejecución, identificador, fecha y estado de cada trabajo ejecutado. Estados: RUNNING, SUCCEEDED, FAILED, DEGRADED (resultado parcial), SKIPPED (trabajo deshabilitado), ABANDONED (revisión manual). No se guardan respuestas de proveedores en el registro cron. Los flags comprobados antes de reclamar no generan historial.
Una ejecución RUNNING de más de 15 minutos requiere revisión; es una alerta operativa, no prueba de que haya terminado. No hay notificación externa automática.
El histórico completo está en `public.cron_job_runs`; definir y operar una política de retención según el crecimiento antes de ampliarlo a más proyectos.

## Recuperación de trabajos interrumpidos
1. Pausar el disparador afectado y confirmar que **todas las instancias del trabajador hayan terminado**.
2. Revisar efectos externos (envíos, webhooks, pagos) y estado de las operaciones persistidas; no asumir que un timeout implica ausencia de efecto.
3. Localizar el UUID exacto en Staff o consultar la tabla con un operador autorizado.
4. Solo tras reconciliar, ejecutar en una terminal segura con DATABASE_URL explícita y credenciales autorizadas:
   `CRON_RECOVERY_CONFIRM=WORKER_STOPPED_AND_EFFECTS_RECONCILED pnpm cron:recover <UUID>`.
   El comando marca exclusivamente una ejecución RUNNING de más de 15 minutos como ABANDONED y escribe auditoría atómica. No lanza otro trabajo.
5. Reactivar el disparador únicamente después de confirmar el estado. Nunca desbloquear una ejecución aún viva.

## Recordatorios y membresías
- Cada canal de recordatorio (WhatsApp/email) se reclama antes del contacto externo. Se registran estados CLAIMED, SENT, SENT_SANDBOX, FAILED, LEGACY_UNVERIFIED. CLAIMED sin fin puede corresponder a un envío aceptado: no reenviar automáticamente. FAILED también requiere verificación del proveedor antes de decidir un reenvío.
- Se conserva la supresión histórica de ambos canales si ya existía algún log de recordatorio. Una cita nueva puede tener un canal completado y otro no reclamado; se puede procesar el segundo sin reenviar el primero.
- El modo sandbox conserva la semántica anterior: no repetir en live recordatorios ya procesados en sandbox. Para pruebas utilizar datos/entorno aislados.
- Los proveedores de notificaciones tienen un timeout de 8 segundos por solicitud y sus cuerpos de error no quedan almacenados.
- Las renovaciones de membresías de clientes comprueban el período, estado y auto-renovación esperados en la actualización, y registran la renovación solo al ganar la escritura. No se modifica la facturación SaaS.

## Validación local
- Pruebas unitarias: exclusión, claves independientes, tareas parciales, clasificación y confirmación fallida.
- Pruebas de PostgreSQL: exclusión por índice parcial, recuperación y resultado persistido; requieren BD de pruebas migrada.
- Pruebas del cron de fidelización adaptadas al nuevo mecanismo; mantienen autorización y flags.
- Ejecutar en entorno de prueba: `pnpm db:migrate && pnpm typecheck && pnpm test && pnpm build`. No usar credenciales de producción.
