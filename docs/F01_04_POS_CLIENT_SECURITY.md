# F01.04 — Caja, comprobantes, CRM y membresías
## Alcance
- Caja, comprobantes, CRM y membresías operativas: OWNER/RECEPTIONIST. Solo OWNER modifica perfil fiscal, planes, cierres y acciones administrativas de membresías. BARBER conserva su agenda y nómina personal.
- POS valida relaciones de cliente, servicio, barbero, sucursal y producto por tenant; precio de cita fijo según registro y protección contra doble cobro de la misma cita. Agrupa partidas repetidas, limita cantidades e importes y bloquea stock en transacción.
- En enlace de pago se crea el UUID de la venta antes del checkout, se envía referencia correcta y moneda del tenant. Estado PENDING_LINK hasta una confirmación de webhook validada (monto exacto, moneda, venta y método); no se contabiliza como pagado ni se emite comprobante. El cierre y confirmación usan bloqueo de tenant; el resumen toma el evento de pago para ubicar la liquidación en el turno correspondiente, con fallback histórico a fecha de creación.
- El comprobante exige venta pagada del mismo tenant. Referencias cruzadas no se exponen mediante token público; tokens nuevos más largos, no-cache/noindex/no-referrer, sin notas internas. Folio fiscal se incrementa atómicamente; pueden existir huecos por errores de emisión. CFDI sigue en sandbox: no es timbrado SAT real.
- Membresías: joins por tenant, consumo con bloqueo de fila, vigencia y validación de cita/cliente, no se repite el consumo de una misma cita dentro de la misma membresía.
- Registro de CLIENT no adjudica historiales por datos no verificados; el dashboard solo consulta registros vinculados por userId, con joins de tenant. No se cambia ni se certifica la confianza de los vínculos históricos.
## Pendientes antes de comercializar
- Flujo de verificación de correo/teléfono y recuperación de vínculos históricos; revisar asociaciones previas potencialmente erróneas de forma controlada sin exponer datos. Nuevas cuentas pueden no ver historial hasta tener vinculación verificada.
- Reconciliar ventas antiguas marcadas pagadas sin evento; cancelar/reembolsar enlaces vencidos y liberar stock/vouchers reservados; manejo de duplicados de ventas directas, firma/secretos y proveedor real/Stripe Connect. El sandbox no simula cobro real. Verificar despliegue con credenciales de prueba, sin pagos reales.
- Timbrado PAC real, auditoría fiscal, envío de comprobantes persistido/outbox, controles de emisión repetida y enlace privado configurable.
- Renovación de membresías no confirma cobro automático real; RLS y reglas compuestas siguen pendientes. El cierre actual es global por tenant (no por sucursal).
## Pruebas
Integración PostgreSQL con dos tenants, permisos por rol, referencias foráneas, concurrencia de venta/stock/crédito, pago pendiente y comprobante, cliente no vinculado; prueba existente de POS adaptada para confirmar webhook firmado antes de nómina. No requiere migraciones.
