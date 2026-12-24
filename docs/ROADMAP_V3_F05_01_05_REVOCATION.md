# Roadmap V3 F05.01.05 — Revocación segura de Google Wallet

Fecha: 24 de diciembre de 2026, Tijuana. Base local y remota: `main` en
`2a6d205b8b6b7b850d421251f99f697cad091e5f`, [CI #158](https://github.com/CelizD/Barber-a01/actions/runs/51502761728) aprobado para esa base, no para los cambios locales. No se encontró AGENTS.md. Se mantienen las fases locales F05.01.01–04 sin publicar. El roadmap define F05.01 a alto nivel; esta subfase concreta el pendiente de revocación integral identificado en [F05.01.04](ROADMAP_V3_F05_01_04_SYNC.md).

## Hallazgo reproducido y criterio de aceptación

Con 65 migraciones, cuatro regresiones nuevas fallaron: desactivación de cuenta,
pérdida de verificación del correo, retirada de reclamación de historial aprobada y
desvinculación del cliente. Las 20 pruebas anteriores aprobaron. Una revisión periódica
no bastaba: recuperar la identidad antes del worker podía permitir reutilizar el mismo
objeto de Google.

- **Revocación permanente**: pérdida de identidad o solicitud voluntaria separa el
  objeto de Google de la tarjeta compartida, de forma transaccional y durable. Conserva
  identificador remoto, revisión, razón acotada y fecha. No elimina saldo ni movimientos.
  Si el cliente recupera su identidad y vuelve a emitir, obtiene un ID Google distinto.
- **Suspensión temporal**: pérdida de derecho por plan, suscripción, programa o estado
  del tenant conserva el enlace original; el worker vuelve inactivo el objeto y sólo
  restaura la actividad si vuelve a cumplir todos los derechos.
- **0066**: nueva migración, activa triggers para cambios de identidad y elimina
  vinculaciones inválidas existentes al momento de evaluar el esquema. Las filas
  históricas ya desvinculadas no reciben fechas inventadas. No se alteran archivos
  históricos, restricciones originales de aislamiento, RLS, precios ni ledger.
- Registro y revocación comparten un bloqueo transaccional por usuario; no se hace
  I/O de Google bajo ese bloqueo. Se conserva el protocolo de leases/revisiones y
  comprobación posterior a la escritura para carreras con el worker existente.
- La cola prioriza revocaciones pendientes cuando son elegibles, sin aumentar el
  tamaño de lote o cadencia. Los reintentos, verificación diaria y obligaciones
  históricas siguen sujetos a los límites existentes. Una revocación fallida no se
  transforma en una tarjeta activa ni permite recuperar el ID anterior.
- `DELETE /api/client/loyalty/wallet` acepta sólo CLIENT autenticado sin suplantación,
  origen permitido y scope UUID con proveedor google. Respuesta idempotente idéntica
  para scope propio, inexistente o de otro cliente: no revela pertenencia y sólo
  modifica filas del usuario autenticado. No requiere tener habilitada la emisión.
  Las funciones SQL nuevas no se conceden a PUBLIC/anon/authenticated.
- El mismo componente del portal incorpora confirmación explícita, cancelación y
  aviso de solicitud registrada; no afirma haber borrado el pase del dispositivo.
  Se muestra cuando se conoce una obligación vinculada de ese usuario y scope.
  La revocación de Apple no cambia. La pérdida de sesión/identidad puede impedir el
  acceso al portal, pero los triggers de identidad aplican independientemente.

## Pruebas locales

Se reutiliza `tests/google-wallet-sync.test.ts` con PostgreSQL 17 desechable y
transporte simulado. Los siete casos añadidos verifican cuatro causas de identidad,
recuperación antes de procesar la revocación, nuevo ID, saldo y aislamiento, endpoint
con controles de autenticación/origen/scope y proveedor deshabilitado, idempotencia,
prioridad de la cola, recuperación del 429, rollback, permisos, irreversibilidad y
concurrencia de registro con cambio de identidad. El caso Playwright nuevo usa el
portal real y una obligación sintética, cancela y confirma la solicitud, y comprueba
el estado durable de la base. La actualización incremental desde 0065 verifica una
identidad inválida, una identidad válida con tenant suspendido, una fila histórica
ya desvinculada (sin nueva metadata) y conservación íntegra del saldo histórico.

## Límites y runbook de operación

1. Antes de habilitar nada, inventariar las obligaciones por estado, edad, razón y
   emisor/clase con acceso de servidor autorizado; no exportar QR, JWT ni credenciales.
   Confirmar que el rol real de ejecución tiene los permisos necesarios y que 0066
   puede adquirir los bloqueos sobre los objetos existentes; evaluar volumen y coste.
2. Una revocación local es una intención durable, no una desactivación remota ya
   certificada. Con el worker deshabilitado permanece pendiente; con transporte
   habilitado y autorizado se concilia el objeto a INACTIVE/0. No reactivar el
   flag, el cron, el proveedor ni los despliegues por esta fase.
3. Si aparece FAILED o la cola excede el tiempo operativo objetivo, revisar código
   de error saneado, configuración del emisor/clase y disponibilidad. Preservar el
   tombstone; cualquier recuperación manual debe ser auditada y autorizada. No
   borrar filas ni re-vincular objetos antiguos. La rotación de issuer/class y la
   reconciliación de obligaciones de credenciales antiguas necesitan procedimiento
   y prueba real; no se promete que una reconfiguración las resuelva por sí sola.
4. El enlace firmado ya entregado no puede revocarse individualmente desde la
   aplicación; podría abrirse hasta conciliar el objeto con el proveedor. No se
   controla caché, conectividad ni retiro físico en un dispositivo. Los QR estáticos
   de Wallet no autorizan canjes POS (se mantiene el flujo autenticado de un solo uso).
5. La prioridad no garantiza tiempo máximo ni evita saturación ante un volumen
   sostenido de revocaciones. Evaluar backlog, tiempos, capacidad/costes y alertas
   en QA con autorización. No hay métricas reales de Google ni Android probado.

**NO-GO para producción y proveedor real.** La certificación de Google TEST y de
dispositivos, planificación de costes/capacidad, reconciliación de emisores pasados
y aplicación autorizada de migraciones siguen pendientes.

Evidencias: [validation.txt](evidence/F05_01_05/validation.txt).

## Decisión

**F05.01.05 cerrada en su alcance local.** 27/27 Google Wallet, 464 Vitest
aprobadas, 12 condicionales aprobadas en etapas separadas, 80/80 pruebas Node,
66/66 migraciones desde cero, actualización 0065→0066 aprobada, 30/30
Playwright sin reintentos, lint, typecheck, build, instalación congelada y
auditoría alta/crítica aprobados. Persiste una vulnerabilidad moderada
preexistente. No se publicaron cambios ni se inició F05.01.06.
