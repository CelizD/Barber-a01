# F03.05 — Notificaciones y recuperación de desconexiones

## Diseño y alcance

- Campana general autenticada para citas y eventos personales de seguridad, con
  contador, historial reciente y avisos urgentes. Soporte conserva su campana
  separada con sonido/notificación opcional y lectura persistente por usuario.
- Sondeo secuencial cada 10 s en primer plano (30 s en segundo plano),
  timeout de 12 s, retroceso acotado y recuperación inmediata al volver en línea,
  recuperar foco o visibilidad. No es WebSocket, SSE ni push en segundo plano.
- El evento se registra en la misma transacción PostgreSQL que la cita,
  auditoría o mensaje. Un rollback no genera avisos. No hay marca temporal
  que pueda omitir un commit tardío. No se reconstruye el histórico previo
  a la migración 0052.
- Cuentas de cliente conservan también sus avisos comerciales existentes:
  sincronización automática y confirmación por identificador, no por fecha
  ni mediante una actualización global. El límite visible es 60.
- General/soporte: 40 registros por página, primero pendientes; conteo exacto.
  Cada confirmación solo afecta los identificadores recibidos y autorizados.
  Los eventos son genéricos: no contienen mensajes, contactos ni credenciales.
- Lecturas de empresa restringidas al tenant, agenda permitida y barbero
  asignado; cliente con vínculo actual y tenant activo; soporte Staff con
  permiso vigente y ruta /api/admin/notifications bajo el gate Staff; seguridad exclusivamente para su titular; sesiones
  asistidas excluidas. RLS sin políticas públicas y revocación de Data API.
- En desconexión puede mantenerse la última información propia; ante 401,
  403 o cambio del scope se borra. Las escrituras de lectura no se reintentan
  de forma silenciosa. El estado del servidor prevalece tras recargar.
- No se migran avisos a un dispositivo cerrado, ni se añaden canales SMS,
  correo, push de citas o garantías de entrega de sonido exactamente una vez.
  El contador consulta historial elegible; medir carga y retención antes de
  ampliar el volumen de usuarios. Notificaciones eliminadas con su fuente
  (cita, mensaje o auditoría) no sobreviven a esa eliminación.

## Validación
Pruebas de integración F03.05: tenant, cliente, empleados, Staff, RLS, rollback,
no-op, reasignación, cambios de permiso, notas internas, confirmación concurrente
y backlog. E2E: corte de red, recuperación sin navegación, lectura persistente,
modal móvil y regresión soporte.
