# F01.03 — Autorización por recurso (agenda, equipo y nómina)
## Alcance
- El listado operativo de citas queda limitado a OWNER, RECEPTIONIST y BARBER de un tenant activo. Staff utiliza sus APIs específicas y Vista 360.
- El BARBER solo lee y cambia citas asignadas a su único perfil activo dentro del tenant. Perfil ausente, inactivo o ambiguo falla cerrado. El dashboard SSR del barbero usa el mismo alcance. Los joins de citas en los tres dashboards y la API incluyen el tenant de las entidades relacionadas.
- La actualización de estado mantiene el filtro de tenant y barbero en la escritura, bloquea la fila durante la transacción y rechaza referencias inconsistentes a otros tenants. El CRM se actualiza con el mismo tenant.
- Nómina de BARBER solo consulta su propio perfil y ventas en PostgreSQL; OWNER conserva su consulta completa. No se permite caer al reporte de toda la barbería sin perfil.
- Los horarios y bloqueos del BARBER se limitan a su propia agenda; OWNER conserva la gestión de su equipo.
- Creación/edición de barberos rechaza sucursales ajenas. Las cuentas relacionadas se verifican por ID, tenant y rol BARBER; la lista no expone datos de cuentas asociadas incorrectamente. El restablecimiento de contraseña y desactivación revocan sesiones registradas; las respuestas con credenciales no se almacenan en caché.
## Verificación
Pruebas de integración con dos tenants, dos barberos del mismo tenant, perfil ausente/inactivo/ambiguo, referencias inconsistentes y Staff. No se agregan migraciones ni se modifican registros de producción.
## Límites
No constituye una auditoría completa de todas las APIs ni reemplaza RLS o restricciones de integridad compuestas. Pendientes: matriz de permisos de POS, recibos, CRM, walk-in, membresías y demás módulos; política de transiciones de estado, revisión de vínculos y sesiones históricas, y pruebas autenticadas en entorno de staging. No cambiar los permisos compartidos del equipo sin validar los flujos comerciales.
