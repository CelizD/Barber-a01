# Roadmap V3 F05.01.02 — Configuración y credenciales de Google Wallet

Fecha: 24 de diciembre de 2026, Tijuana. Base comprobada en GitHub: `main` `2a6d205b8b6b7b850d421251f99f697cad091e5f`, CI #158 aprobado: https://github.com/CelizD/Barber-a01/actions/runs/51502761728. Trabajo local, sin publicar ni alterar producción. Continúa [F05.01.01](ROADMAP_V3_F05_01_01_AUDIT.md); no confundir con F05 histórico de marketing.

## Alcance y estados independientes

- Preflight offline del emisor, clase, servicio, clave y origen del portal. Generación de RSA sintética en memoria y simulación del transporte existente.
- Reparación local de W01, W02 y W03 de la auditoría. Ninguna migración nueva ni cambio de esquema: se reutilizan las 64 migraciones, la cola, sus revisiones y los endpoints existentes.
- No crear cuenta, clase, proyecto Cloud, usuario de prueba, objeto real, credencial, bucket ni recurso externo. No activar Wallet, Stripe LIVE, correo, respaldos ni despliegues; no usar secretos ni datos productivos.
- **Proveedor real y Android: NO-GO / pendientes de autorización y evidencia.** La validez criptográfica local no demuestra que Google reconozca la cuenta o acepte la firma.

## Validación de configuración

| Variable | Criterio local |
| --- | --- |
| GOOGLE_WALLET_ISSUER_ID | Identificador numérico, tratado como texto. |
| GOOGLE_WALLET_CLASS_ID | Formato emisor.sufijo no vacío, mismo emisor, caracteres permitidos. |
| GOOGLE_WALLET_SERVICE_EMAIL | Formato de cuenta de servicio Google, no correo de persona. No verifica existencia ni pertenencia. |
| GOOGLE_WALLET_PRIVATE_KEY | PEM PKCS#8 RSA de al menos 2048 bits, admite saltos de línea reales o escapados; rechaza claves públicas, PKCS#1, EC, RSA débil o PEM inválido. |
| APP_URL | Origen HTTPS, sin usuario, contraseña, ruta adicional, query ni fragmento. No verifica DNS ni disponibilidad. |
| Flags | `LOYALTY_WALLET_ENABLED=false`, `GOOGLE_WALLET_SYNC_MODE=disabled`, `LOYALTY_SCHEDULES_ENABLED=false` para preflight offline. |

El validador puro `src/modules/loyalty/google-wallet-config.ts` se reutiliza en el flujo actual de Google. Una configuración inválida no se anuncia como disponible al cliente y, si los flags solicitan transporte, el cron devuelve un error genérico y no inicia llamadas. El helper histórico estático de Wallet no se usa para emisión vigente ni se cambia. No se agregan dependencias.

### Ejecución local (no requiere DB ni red)

```bash
pnpm wallet:preflight
```

Genera una credencial ficticia de uso único en memoria, con emisor y clase sintéticos; no guarda ni imprime la clave. El resultado contiene exclusivamente modo, booleano de validación, códigos de errores si corresponde, y `providerContacted:false`, `providerCertified:false`.

Para una credencial autorizada **exclusivamente de QA**, en un proceso aislado con variables inyectadas desde un gestor local seguro (no pegar en chat, argumentos, Github o logs), usar la confirmación y mantener flags deshabilitados:

```bash
GOOGLE_WALLET_QA_CONFIRM=ISOLATED_QA_ONLY LOYALTY_WALLET_ENABLED=false GOOGLE_WALLET_SYNC_MODE=disabled LOYALTY_SCHEDULES_ENABLED=false pnpm wallet:preflight --qa-env
```

Este modo comprueba la estructura offline; la confirmación es una declaración del operador, no prueba automática de separación del emisor. No permitir claves de producción. No almacenar ni exportar la salida del objeto de configuración; sólo categorías sanitizadas. Si un guard falla o una variable no es válida, termina con código distinto de cero.

## Remediaciones de concurrencia

| Hallazgo | Cambio local | Límite |
| --- | --- | --- |
| W01 | El camino de fallo reevalúa la revisión bajo UPDATE. Cuando llega una revisión nueva, especialmente una revocación, reinicia su presupuesto y deja PENDING aun cuando falle el intento octavo o se reciba un error permanente anterior. | La revisión vigente sigue limitada a ocho intentos con backoff; un permiso permanentemente denegado requiere intervención. |
| W02 | Bloqueo advisory transaccional por ID de objeto, independiente del row lock y compatible conceptualmente con conexión fijada a una transacción. Efectos mutables serializados mientras la conexión mantiene el lock; contender sin lock no toca proveedor. Si el lease se pierde, se conserva la revisión pendiente y se reconcilia. Si falla la transacción después del envío, se invalida la revisión y se conserva un lease más nuevo. Tras lease recuperado/escritura incierta/error de red se programa una verificación adicional a partir de un minuto; luego diaria. | No se promete exactly-once: el proveedor puede aceptar una petición ya enviada después de una caída del proceso/red. Si la base no está disponible para registrar incertidumbre, el lease durable y la revisión periódica son el fallback. No existe fencing remoto atómico. El minuto es elegibilidad, no SLA (la cadencia actual manda). |
| W03 | Recuperación por solicitud autenticada existente, únicamente de categorías de verificación explícitamente enumeradas e histórico INVALID_OBJECT_RESPONSE, tras cooldown. Reinicia presupuesto. | Los errores de clave, 403 y otras causas permanentes no son reabiertos por el cliente; se conserva el procedimiento de operador autorizado. |

No se mantiene un row lock durante I/O, por lo que los triggers de puntos y revocación siguen funcionando. Sí se ocupa una conexión de PostgreSQL por operación Google en la transacción; con límites actuales (3 objetos por worker, timeout HTTP de 5 s por llamada, pool de producción 5). Medir saturación y transaction/idle timeouts del pooler Supabase en QA y confirmar recursos antes de habilitar. Una colisión de hash puede posponer otro objeto, no autorizar escrituras simultáneas al mismo. Antes de desplegar, drenar versiones antiguas del worker: éstas no respetan el advisory lock. W05/W06/W07 permanecen pendientes, incluida observabilidad de cola, capacidad, política de emisor y certificación física.

## Runbook QA real — pendiente, no ejecutado

1. Obtener autorización explícita del propietario para un proyecto Google Cloud y un emisor Demo exclusivos QA. No reutilizar un emisor con publishing access ni datos reales.
2. Desde Google Pay & Wallet Console confirmar estado Demo y lista de cuentas tester (sin añadir usuarios reales), crear una Loyalty Class QA de ese emisor; verificar clase y estado habilitado para pruebas. La creación de clase/emisor no es parte del preflight offline.
3. Habilitar la API sólo en Cloud QA; crear cuenta de servicio exclusiva y conceder rol Developer en el emisor QA, no acceso al proyecto o emisor productivo. Generar/injectar una credencial temporal restringida según políticas Google, sin copiar secretos a repo, chat o logs. Establecer expiración/rotación y revocación al terminar.
4. Ejecutar el preflight `--qa-env` con flags deshabilitados. Registrar únicamente resultados categóricos. Si se autoriza una prueba real separada, realizar OAuth y una lectura de la clase de QA con el mismo proveedor, comprobar ID, clase, permisos y estado. No escribir ni emitir pases hasta autorización y cierre de W02 residual/capacidad; no se implementa una llamada de preflight remoto que pudiera contactar Google por accidente.
5. Posteriormente usar únicamente datos de fixture y Android tester aprobado para emitir, actualizar saldo, revocar, observar recuperación, registrar latencia y fallos sin PII. Confirmar en la consola que sigue Demo y que ningún usuario ajeno puede obtener pases.
6. Volver a `disabled`, revocar permisos/claves temporales al cerrar QA, registrar evidencias. No solicitar publishing access ni habilitar flag de producción. No solicitar presupuesto, cambiar precios, actualizar Supabase o crear recursos facturables en esta fase.

Importante: en el código, `GOOGLE_WALLET_SYNC_MODE=live` activa transporte real aun si el emisor de Google sigue en Demo Mode. Demo no equivale a simulación de HTTP; ambos necesitan certificación distinta.

Documentación oficial consultada:
- [Cuenta de emisor](https://developers.google.com/wallet/retail/loyalty-cards/getting-started/issuer-onboarding)
- [Credenciales REST](https://developers.google.com/wallet/retail/loyalty-cards/getting-started/auth/rest)
- [Acceso de publicación y Demo Mode](https://developers.google.com/wallet/retail/loyalty-cards/test-and-go-live/request-publishing-access)
- [Checklist de lanzamiento](https://developers.google.com/wallet/retail/loyalty-cards/test-and-go-live/launch-checklist)

## Evidencia local

Ver [registro sanitizado de evidencia](evidence/F05_01_02/validation.txt). Resultados: 42/42 pruebas específicas sobre versión final; 64/64 migraciones; 449 Vitest generales aprobadas y 12 condicionales omitidas, activadas luego en etapas separadas; 80/80 infraestructura Node. Integraciones del CI local aprobadas (incluidas restauración, Stripe/R2 simulados, FK, legal, Staff y monitoreo). Lint, TypeScript y build aprobados. El preflight CLI se ejecutó en modo sintético y QA sintético; falló correctamente ante clase ajena, flags activos o falta de confirmación.

Bloqueos de ambiente: la ejecución de Playwright reportó 2 pruebas HTTP aprobadas y 27 fallos de arranque de Chromium (no aserciones de UI). No hay binario Chromium funcional en el entorno, y su instalación oficial falló por DNS/restricción de red. La instalación congelada offline no cuenta con metadatos del registro; nuevo audit de dependencias sin resultado por timeout. No modificar configuración, lockfile ni suites para esconder estos bloqueos. La suite general arrancó antes del último ajuste de reconciliación temprana; las pruebas específicas se volvieron a ejecutar en la versión final.

**Decisión:** F05.01.02, implementación y preflight sintético local aprobados; cierre integral condicionado a repetir E2E y controles de dependencias en un entorno apto. Google Wallet Demo real, Android, permisos de emisor, tiempos de pool/recuperación ante caída y proveedor externo siguen NO-GO; no emitir pases reales. No se realiza commit, PR ni push, conforme al alcance local.

### Continuación del cierre local (2026-12-24)

Se restableció el entorno sin alterar la configuración del repositorio: Node 22.24.0, pnpm 12.21.0 y PostgreSQL 17.12. La instalación oficial de Chromium de Playwright no estuvo disponible por el proxy; se recuperó Chromium headless 156.0.8078.159 desde los paquetes oficiales de seguridad de Debian, verificando sus hashes SHA-256 contra el índice del distribuidor. Se utilizó el mecanismo ya existente `PLAYWRIGHT_CHROMIUM_EXECUTABLE`, sin cambiar pruebas ni configuración.

Se ejecutó `pnpm install --frozen-lockfile` con éxito en un directorio desechable con los mismos tres manifiestos. Se comprobó que el lockfile y la lista de paquetes del almacén virtual coinciden con los del checkout; no se modificaron dependencias. La conexión al registro usó la CA de confianza proporcionada por el entorno; no se desactivó TLS.

La auditoría oficial `pnpm audit --audit-level high` devolvió código 0, con cero hallazgos altos y críticos. La auditoría de todos los niveles reportó 1 moderado: [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99), esbuild 0.18.20 transitivo de desarrollo vía drizzle-kit y @esbuild-kit. Se conserva como deuda de seguridad explícita: evitar exponer servidores de desarrollo y evaluar una actualización compatible en una tarea separada, con validación del generador de migraciones. No se realizó un override sin certificar compatibilidad. Este hallazgo no incumple el umbral high/crítico del CI, pero no se afirma «cero vulnerabilidades».

El proveedor Google real y Android físico permanecen fuera del alcance local. No se activó el transporte ni se solicitaron credenciales reales.

Resultado definitivo de esta continuación: `pnpm test` aprobado sobre el código final (449 aprobadas, 12 condicionales ya verificadas en etapas separadas de la corrida anterior); 80/80 infraestructura, build aprobado (99 páginas) y **29/29 Playwright aprobadas, cero reintentos**, en PostgreSQL 17 desechable y Chromium 156. Las 64 migraciones se ejecutaron en dos bases independientes, sin tocar producción. Evidencia: [cierre local](evidence/F05_01_02/closure-local.txt).

**Decisión actualizada: F05.01.02 CERRADA EN LOCAL — GO para continuar F05.01.03 en local.** Sustituye el bloqueo de ambiente descrito en la decisión previa; no borra su evidencia histórica. Google Wallet Demo real, Android físico, permisos y capacidad/recuperación reales siguen pendientes de certificación autorizada; NO-GO de producción. La deuda moderada de desarrollo queda registrada y no bloquea el umbral de auditoría del CI. Cambios únicamente locales, sin commit, PR ni push.
