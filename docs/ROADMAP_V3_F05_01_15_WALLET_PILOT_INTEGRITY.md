# F05.01.15 — Auditoría de integridad y preparación de piloto Wallet

## Alcance y decisión

Todo local: PostgreSQL desechable loopback, Google simulado, sin credenciales
reales, sin despliegue, sin publicación. No cambia cadencia, cuotas, admisión,
elegibilidad comercial, ni autorización de producción. Se conserva F05.01.10–14.

## Hallazgos y controles

1. Una tarjeta SYNCED podía devolver una referencia aunque su próxima
   reconciliación ya hubiera vencido y el circuito impidiera el transporte.
   La entrega exige una confirmación temporalmente vigente, sin error, revisión
   igualada y saldo disponible actual desde PostgreSQL (incluye expiración sin
   evento EXPIRE). Un resultado anterior fresco y consistente puede reutilizarse;
   un registro vencido o inconsistente falla cerrado (503 sin URL).
2. La confirmación del objeto validaba ID, clase, estado, saldo y valor QR,
   pero no tipo de QR, nombre del comercio ni enlace del portal. Se verifica
   QR_CODE, accountName y un único enlace con id portal que coincida con la URL
   configurada, además de los controles anteriores. Respuesta parcial/malformada
   conserva la lectura de verificación por ID y los límites de reintentos.
   Los nuevos códigos son sanitizados y tienen recuperación acotada tras
   cooldown como los demás errores de verificación. No se registran valores
   de QR, nombres, respuesta remota, enlaces o credenciales en errores.
3. Una revocación atrasada podía quedar invisible en el umbral general de
   vencimiento mientras next_attempt_at estaba en el futuro por backoff.
   Agregados Staff: revocación pendiente con edad >=45 min desde revoked_at
   CRITICAL; edad histórica desconocida REVIEW; escritura incierta (NETWORK,
   REMOTE_WRITE_UNCERTAIN) WARNING. Revocación FAILED sigue CRITICAL.
   Una revocación solo se considera confirmada cuando consta INACTIVE, saldo
   0, revisión igualada, estado SYNCED y fecha de confirmación. El umbral
   inicial de 45 min es un criterio local, no una garantía de Google.
4. La cola admitía lease parcial fuera de PROCESSING, revisiones negativas,
   saldo confirmado negativo y estado SYNCED con revisión no igualada.
   Migración 0069 añade cuatro CHECKs. No borra ni reescribe datos previos.
   Si se encuentra una fila incompatible, falla la migración completa,
   sin reconstruir historia ni fabricar confirmaciones.
5. Un cambio de issuer/class puede dejar obligaciones antiguas fuera del
   alcance del cron configurado; un restore inconsistente puede contener
   identidad, estado o saldo divergentes. Se incorpora diagnóstico explícito
   de piloto local — sin mutación, sin credenciales Google, sin reencaminar
   automáticamente IDs ni eliminar tombstones.

## Diagnóstico local de preparación

`scripts/wallet-pilot-audit.ts` compara una única instantánea PostgreSQL:
- identidad verificada de objetos aún asociados (independiente de pausa
  temporal del negocio o del plan);
- estado esperado con elegibilidad vigente, saldo disponible acotado igual
  al worker, confirmación completa y revisión coherente;
- obligaciones fuera del issuer/class especificado, incluso antiguas clases
  con tarjeta asociada o revocación no confirmada;
- pendientes, procesamiento, fallos, trabajo vencido, leases expirados,
  revocaciones retrasadas/edad desconocida, escrituras inciertas y estructura.

Se devuelve solo contadores y códigos de bloqueo. No se devuelve saldo por
persona, nombre, correo, ID de objeto/tenant/cliente o credenciales. El CLI
exige confirmación de DB desechable, URL loopback barber_perf_*, transporte y
tareas desactivados; conexión con transacciones de solo lectura por defecto,
timeout de sentencia 5 s y timeout de cliente 6 s. Si hay error de consulta,
no se declara preparación. Es un diagnóstico offline de alcance global con
comparación del ledger, no consulta añadida al dashboard en cada petición.

```sh
DEMO_SEED_CONFIRM=DISPOSABLE_LOCAL_DATABASE \
LOYALTY_WALLET_ENABLED=false GOOGLE_WALLET_SYNC_MODE=disabled \
LOYALTY_SCHEDULES_ENABLED=false WALLET_AUDIT_ISSUER=123456 \
WALLET_AUDIT_CLASS=123456.test pnpm wallet:pilot:local
```

DATABASE_URL debe apuntar a la base de pruebas aislada ya preparada.
LOCAL_READY (exit 0) implica que hay al menos una confirmación activa local
y sin bloqueadores; NO_GO/NO_EVIDENCE (exit 2) no permite iniciar piloto;
guardia/error (exit 1) tampoco. Un estado LOCAL_READY jamás certifica
disponibilidad, permisos ni objetos reales de Google: providerAvailability
UNKNOWN, providerContacted false, productionAuthorized false.

## Procedimiento de rollout/rollback (futuro; no realizado)

- Antes de cambiar versión: detener emisión y cron de Wallet, confirmar
  procesos terminados y revisar claims PROCESSING/RUNNING, revocaciones,
  fuente del ledger y alcance de issuer/class. Preservar obligaciones
  antiguas. No cambiar IDs/clases ni restaurar filas sobre objetos reales
  sin reconciliación específica.
- Probar la migración sobre copia aislada, incluidos CHECKs y roles.
  Si 0069 falla, su transacción no queda registrada; conservar datos,
  documentar y reconciliar con autorización, nunca borrar filas para
  conseguir un indicador verde. La prueba borra únicamente una fila
  deliberadamente corrupta de la base desechable.
- Aplicar migración antes de binario actualizado; no mezclar versiones de
  workers. Ante fallo posterior, pausar nuevos despachos; evaluar rollback
  del binario compatible conservando las columnas y los CHECKs; verificar
  con la copia aislada. No restaurar un snapshot anterior sobre producción ni
  revertir contadores o tombstones como mecanismo automático de rollback.
- No confundir desactivar el proveedor con completar revocaciones.
  El DELETE local sigue disponible; las revocaciones sin confirmar
  permanecen pendientes. Un rollback de SQL/app no revierte escrituras
  externas. Conciliar efectos remotos con procedimiento autorizado aparte.
- Reanudar únicamente tras revisión de identidad, saldo, estado, versión,
  revocaciones, alertas, guardia, capacidad y evidencias de restauración.
  No activar Google real sin autorización y evidencia independiente.

## Criterios propuestos de piloto real (NO-GO actual)

- Cero obligaciones fuera del alcance, revocaciones fallidas/atrasadas,
  leases vencidos, confirmación incompleta y discrepancias de estado/saldo.
- Cero alertas críticas Wallet y cron saludable; revisar cualquier alerta
  de incertidumbre y edad desconocida antes de ampliar admisión.
- Evidencia de permisos/clase real, validación de respuestas canónicas del
  proveedor, reversión y revocación reales y Android físico en entorno
  específico autorizado; no se simulan como certificadas.
- Aprobar capacidad del piloto, operador responsable, escalamiento,
  restauración verificada y límites de exposición antes de habilitar.
  Ni 45 minutos ni el presupuesto de F05.01.14 constituyen SLA comercial.

Evidencia local: [validation.txt](evidence/F05_01_15/validation.txt).

## Resultado final

Regresión general final con fuentes fijas y DB nueva: 500 aprobadas, 19
omitidas (7 opt-in ejecutadas aparte; 12 condicionales preexistentes no
ejecutadas). Dirigida 75/75, última repetición selectiva 10/10, diagnóstico
unitario final 3/3, Node 80/80, E2E 32/32. 69 migraciones, upgrade y rollback
transaccional probados, 99 páginas build, preflight, lint, TypeScript,
formato de cambios y auditorías completa/producción aprobadas.
Sin vulnerabilidades conocidas de dependencias a la fecha de auditoría.
El CLI local con alcance vacío devolvió NO_EVIDENCE (exit 2), no verde.
El diagnóstico rechaza contadores inválidos y devuelve solo campos agregados.
Los estados de la cola fuera del alcance y la identidad divergente bloquean
la preparación, pero no se corrigen mediante migraciones automáticas.
**GO local; NO-GO para piloto Google real o producción.** Sin publicar.
