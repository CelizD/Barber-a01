# Piloto de Vercel Schedules — BARBERTHEUS

Preparación local, no despliegue. Sin migración SQL adicional. Usa las rutas GET existentes y migra los dos cron diarios a Schedules sin modificar su horario UTC ni sus métodos. No dejar los cron antiguos duplicados. El modo sandbox conserva la cola live sin reclamarla ni expirar entregas; los transportes externos solo se ejecutan en modo live. Los nuevos schedules pueden iniciar activos en producción, por lo que las dos rutas de fidelización verifican `CRON_SECRET` primero y se omiten sin acceder a la cola si `LOYALTY_SCHEDULES_ENABLED` no es exactamente `true`.

| Nombre             | Frecuencia UTC  | Ruta                        |
| ------------------ | --------------- | --------------------------- |
| reminders          | 14:00 diaria    | /api/cron/reminders         |
| memberships-renew  | 06:00 diaria    | /api/cron/memberships-renew |
| google-wallet-sync | minutos 00 y 30 | /api/cron/google-wallet     |
| loyalty-campaigns  | minutos 15 y 45 | /api/cron/loyalty-campaigns |

Presupuesto máximo propio: 98 ejecuciones/día, 3038 en 31 días. No incluye otros proyectos ni ejecuciones manuales. Schedules en Hobby es beta: mínimo 15 minutos, ventana de retraso 15 minutos, 5000 ejecuciones compartidas por equipo; no usar Hobby para operación comercial. Cadencia de 30 minutos solo para piloto pequeño; no garantiza reintentos cada cinco minutos ni capacidad de producción. Apple omitido hasta obtener credenciales.

## Rollout autorizado posterior

1. Confirmar que el acceso de publicación de Google fue aprobado, que las variables de Wallet y VAPID están correctas y que no existen campañas/outbox externas pendientes; mantener `LOYALTY_CAMPAIGNS_MODE=sandbox` y `APPLE_WALLET_SYNC_MODE=disabled`. No copiar secretos a archivos o chats.
2. Primera prueba controlada: mantener `LOYALTY_SCHEDULES_ENABLED=false` (valor predeterminado) mientras se verifican variables, emisión con una cuenta de prueba, correo y push privados. Los cron diarios siguen con su comportamiento original. Revisar que Vercel solo tenga una tarea para cada ruta diaria y que las nuevas tareas muestren `loyalty_schedules_disabled` cuando se ejecuten. Se pueden pausar en Observability > Schedules sin redeploy.
3. Para activar trabajos automáticos tras aprobación explícita, poner `LOYALTY_SCHEDULES_ENABLED=true` en Production y desplegar (si ya se desplegó con false, cambiar la variable requiere otro despliegue). Alternativamente, si todas las comprobaciones previas del piloto se completan antes del primer despliegue autorizado y la cola está aislada, configurar true antes de ese único despliegue. No habilitar campañas en live todavía. Probar las ejecuciones manuales autenticadas, verificar logs, concurrencia y resultados; deshabilitar en el dashboard ante incidentes. Las rutas rechazan solicitudes sin secreto correcto.
4. Pruebas funcionales con clientes de prueba: emitir y guardar pase, variar saldo por movimiento controlado, comprobar actualización/revocación, programar campaña sandbox y confirmar que no hubo envíos, probar push y Resend con cuentas propias. Solo con aprobación posterior promover campañas a live. El saldo del portal es la fuente autoritativa.

Referencias: https://vercel.com/docs/schedules/migrate-from-cron-jobs ; https://vercel.com/docs/schedules/limits ; https://vercel.com/docs/schedules/manage .
