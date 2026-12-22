# F02.07 — Integración, rendimiento y publicación conjunta

Base de release: main del PR #58 (556df776d8e4041c75dbf065a514bc3df981a900). Incluye F02.03 (carrito/checkout), F02.04 (permisos/actividad), F02.05 (planes/cuotas), F02.06 (seguridad/aislamiento) y F02.07.

## Rendimiento e integridad
- Staff: los siete indicadores se calculan en una sola consulta SQL y devuelven una fila agregada en lugar de transferir tablas históricas completas a Node. Conserva el criterio anterior de métricas, no redefine MRR como ingreso cobrado ni mezcla un cambio contable con la optimización. PostgreSQL todavía debe leer los datos pertinentes.
- Disponibilidad: se reutiliza la zona horaria ya consultada, se seleccionan solo columnas necesarias, se solapan lecturas independientes y se comprueba el servicio asignado al barbero dentro del tenant. La zona horaria determina ambas medianoches (incluido horario de verano). Bloqueos y citas usan intervalos semiabiertos, permitiendo que una cita empiece exactamente cuando termina un bloqueo. La validación PostgreSQL contra citas superpuestas sigue siendo la fuente de verdad.
- Migración 0045: tres índices no destructivos para historial de citas por cliente, vínculos CRM de usuario y reseñas por cliente. En bases grandes, CREATE INDEX puede bloquear escrituras mientras se crea: evaluar tiempo/ventana en staging antes del despliegue.
- No se introduce caché compartida de sesiones, disponibilidad ni datos de clientes.
- Límites de esta fase: el owner todavía carga varios módulos y listas CRM al inicio; los datos de fotos existentes permanecen en PostgreSQL, y fotos embebidas pueden aumentar la carga. Para grandes volúmenes se recomienda paginación/lazy loading con preservación de búsqueda, almacenamiento de objetos, EXPLAIN ANALYZE en copia representativa y pruebas de carga sostenida. No se realizó una prueba de estrés productiva ni medición de costo Vercel real.

## Reproducción en base desechable y sandbox
1. Configurar PostgreSQL 16 local vacío con DATABASE_URL local, JWT_SECRET y ENCRYPTION_KEY de prueba; NOTIFICATIONS_MODE=sandbox, PAYMENTS_MODE=sandbox y TZ=UTC. No ejecutar seeds contra una base real: contienen operaciones de limpieza.
2. pnpm install --frozen-lockfile; pnpm db:migrate; export DEMO_SEED_CONFIRM=DISPOSABLE_LOCAL_DATABASE; pnpm db:seed; ejecutar scripts/seed-phase2.ts, seed-phase3.ts, seed-phase4.ts, seed-memberships.ts con pnpm exec tsx; unset DEMO_SEED_CONFIRM. Ver F03.07.01.
3. pnpm check:all; pnpm exec playwright install chromium; APP_URL=http://127.0.0.1:3000 COOKIE_SECURE=false pnpm test:e2e. CI despliega únicamente el servidor local y ejecuta Chromium después del build. Los E2E se ejecutan en serie para evitar carreras entre fixtures.
4. Pruebas nuevas: 12 reservas simultáneas, único ganador, rollback de CRM de las perdedoras, dos barberos distintos y límite de bloqueo, comparación de indicadores Staff con SQL de referencia e índices, login/2FA y permisos reales de cinco roles, lecturas simultáneas de disponibilidad. La medición de paneles incluye HTML y transferencias del navegador; es orientativa en entorno local con fixtures pequeños, no constituye SLA ni un benchmark de producción.

## Publicación y gates previos al merge/despliegue
- Publicar una única rama y un PR hacia main. No fusionar ni ejecutar migraciones de producción por el mero hecho de publicar. La vista previa de Vercel puede iniciarse; no debe compartir DB o credenciales de producción para pruebas mutantes.
- Verificar CI completo, revisar plan/matriz de funciones nueva y compatibilidad de contratos existentes; migraciones versionadas 0037 a 0045 (aplicar solo pendientes; el runner registra las aplicadas). Ejecutar primero la comprobación de referencias de F02.06, validar certificados TLS y rol PostgreSQL/privilegios/RLS en staging.
- Realizar backup completo y restauración verificada en staging; el backup aplicativo actual es parcial. No correr seeds ni SQL de reparación sobre producción, no reiniciar puntos, saldos, clientes o credenciales.
- Probar Wallet real con tarjeta de prueba y pagos/webhooks/reembolsos en sandbox de proveedor, subdominios, cookies, 2FA y recuperación del servicio antes de autorizar producción. Conservar colas persistentes y revisar pendientes. Las pruebas automatizadas no sustituyen la aceptación real de proveedores.
- Si el despliegue falla, detener nuevas publicaciones, revisar logs y compatibilidad de versión anterior con esquema cambiado; no revertir migraciones a ciegas ni restaurar sobre producción sin reconciliación de escrituras nuevas. Las migraciones de seguridad pueden requerir revisar permisos de la versión anterior.

## Aceptación local registrada
- PostgreSQL 16 limpio: 45 migraciones, seeds de prueba, roles sintéticos anon/authenticated; comprobación de 12 referencias con 0 inconsistencias.
- 0 errores de ESLint (una advertencia preexistente en SupportCenterPanel), TypeScript correcto, 237/237 pruebas Vitest en 52 archivos; build de 90/90 páginas. Chromium 12/12; total 249/249 pruebas.
- 12 reservas concurrentes procesadas en 168 ms: 1 éxito, 11 conflictos, 1 contacto persistido. Dos barberos distintos pudieron reservar simultáneamente con límite de bloqueo exacto.
- 24 lecturas HTTP de disponibilidad, concurrencia 6: p50 42 ms, p95 61 ms, máximo 63 ms.
- Muestra única de cada dashboard, Chromium sin caché de contexto; tiempo hasta contenido visible y respuesta HTML sin comprimir, recursos subyacentes según Resource Timing (no incluye HTML):

| Panel | Tiempo local | HTML | Recursos transferidos | First Load JS (build) |
|---|---:|---:|---:|---:|
| Propietario | 339 ms | 48,596 B | 228,658 B | 183 kB |
| Recepción restringida | 192 ms | 26,808 B | 227,756 B | 182 kB |
| Barbero | 146 ms | 18,966 B | 163,513 B | 120 kB |
| Cliente | 162 ms | 17,949 B | 170,582 B | 127 kB |
| Staff | 170 ms | 59,442 B | 317,108 B | 149 kB |

Las cifras no contienen tráfico remoto ni tiempos de proveedores y no garantizan tiempos en Vercel. Las pruebas no ejercen todos los posibles flujos manuales del SaaS; CI se amplía con los E2E de los cinco roles y el resto de la suite.

Perfil adicional del proceso Next.js durante una repetición de los dos E2E de integración (5 roles + lecturas concurrentes): ambas pruebas pasaron, p95 de disponibilidad 64 ms, RSS final 341,272 KiB (~333 MiB) y tiempo CPU acumulado del proceso 3 s. Es una lectura del proceso local, no incluye todos los procesos PostgreSQL/Chromium ni indica memoria de una función Vercel. No se midió fuga de memoria a largo plazo.
