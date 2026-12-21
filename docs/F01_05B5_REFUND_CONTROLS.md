# F01.05B5 — Control de solicitudes y conciliación de reembolsos

Base: PR #48, integrado a main. Esta fase no requiere una migración adicional: usa las tablas 0020/0021. No se debe publicar sin autorización.

- Las solicitudes son expedientes de revisión, no órdenes de reembolso. Solo el dueño activo puede solicitarlas, sin impersonación (permiso existente).
- El bloqueo por barbería serializa lectura al proveedor, solicitudes y liquidación POS, junto con webhooks. Solo se permite una solicitud pendiente por pago vinculado y pagado localmente. Un reintento idéntico devuelve su expediente, no crea otra solicitud. Las modificaciones del importe, motivo o actor se rechazan. Después de una devolución parcial exacta, otra solicitud usa el remanente verificado, con nuevo motivo y auditoría.
- Se rechazan pagos sin vínculo, no liquidados, anticipos ya aplicados y solicitudes con inconsistencias abiertas. Un reembolso externo sin una solicitud conciliada no puede convertirse en saldo disponible para otra solicitud hasta revisión.
- Webhooks y conciliación manual comparten reglas para comparar el importe acumulado con el saldo inicial de la solicitud. Un reembolso total confirmado por el proveedor sigue reflejándose en el diario y estado local, aunque exceda el monto solicitado; en ese caso queda una alerta persistente. Las devoluciones parciales exactas mantienen el cobro pagado; no se devuelve inventario automáticamente.
- Alertas graves (exceso, reembolso no solicitado, anticipo aplicado, estados contradictorios) siguen abiertas ante consultas/reintentos. Staff las puede ver mediante su contador existente. No hay pantalla para cerrar deliberadamente estas alertas todavía; se requiere un flujo de investigación y autorización separado, no editar SQL ni falsificar el diario.
- El servidor conserva montos de la solicitud y saldo inicial de reembolsos en la evidencia; el historial de nuevas solicitudes consta en auditoría. La interfaz muestra el monto pendiente y bloquea nuevas solicitudes cuando detecta un expediente abierto.
- No se implementa devolución monetaria por API en esta entrega. El dueño ejecuta la devolución en el panel del proveedor, y la plataforma verifica el resultado. Tampoco se prueban credenciales reales ni se modifica Supabase de producción.

Pruebas: escenarios de duplicados simultáneos, importes/motivos conflictivos, segunda solicitud tras parcial exacta, devoluciones externas no autorizadas, persistencia de alertas y anticipos consumidos.
