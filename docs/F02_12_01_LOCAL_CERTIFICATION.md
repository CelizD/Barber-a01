# F02.12.01 — Certificación integral local (21 de diciembre de 2026)

## Dictamen
**Aprobación técnica local de los escenarios ejecutados. NO-GO para Stripe live y lanzamiento comercial.** La pasarela Stripe TEST real exige una cuenta de test, configuración y secretos que no se proporcionaron. No se contactó Stripe, Supabase o Vercel ni se efectuaron cargos. Tampoco se certificó una actualización de una copia de producción, carga a escala comercial o auditoría externa de vulnerabilidades.

## Evidencia reproducible
| Comprobación | Resultado |
|---|---|
| PostgreSQL 16.16, base nueva local | 49/49 migraciones aplicadas; reejecución omitió las 49; registro exacto cotejado con el directorio SQL |
| Seeds ficticios | 5/5 scripts exitosos |
| Vitest completo | 275/275 aprobadas en 65 archivos; 1 prueba de recuperación omitida intencionalmente y ejecutada por separado |
| Recuperación real | 1/1 aprobada: pg_dump/pg_restore 16.16, cifrado, integridad, restauración a BD nueva, evidencia auditada y rechazo de destino no vacío |
| Chromium 158 headless | 12/12 Playwright E2E aprobadas; roles, agenda, POS, protección de origen, logout, contratación Starter, planes y navegación |
| Chromium sin base | Portada desktop/móvil sin overflow, login visible, health 503, cero errores de JavaScript en página |
| HTTP local sin base | Portada 200, registro bloqueado, login 200, CSRF 403, health 503 |
| Build | Next.js 15.5.31, 96/96 páginas estáticas; lint y TypeScript aprobados |
| Stripe | Simulaciones del proveedor y exclusión transaccional real de doble autoridad de cobro aprobadas; integración externa TEST pendiente |

La suite Vitest, recuperación independiente y Playwright se ejecutaron en bases PostgreSQL desechables separadas. Las herramientas PG 16.16 y Chromium 158 se obtuvieron en un directorio temporal, no son dependencias del proyecto ni se publicarán. PostgreSQL solo escuchó en loopback, con datos ficticios, y los procesos se detuvieron al terminar cada prueba. No se aplicó ninguna migración a una BD externa.

## Métricas locales observadas
- 12 reservas simultáneas: 1 confirmada, 11 conflictos y 1 cliente persistido; 114 ms.
- Disponibilidad: 24 peticiones, concurrencia 6, p50 66 ms, p95 92 ms, máximo 93 ms.
- Panel disponible (ms): propietario 531, recepción 352, barbero 212, cliente 187, Staff 336.
- No representan un benchmark de producción ni un SLA.

## Correcciones
- Catálogo público: ante error de BD o catálogo vacío, la portada conserva la información y el registro se muestra deshabilitado; no inventa precios, no ofrece una prueba no verificable ni renderiza el formulario. Cuatro pruebas automatizadas de catálogo incluidas en offline.
- Respaldo: PostgreSQL deducía tipos incompatibles (bigint/numeric) para el mismo parámetro SQL de tamaño. Ahora el parámetro se tipa bigint de forma consistente, convirtiendo a numeric solo para el cálculo de KB.
- Un dump hecho con cliente 17.12 falló al restaurar a PostgreSQL 16 por `transaction_timeout`. Repetición con cliente 16.16 completó toda la restauración. CI instala explícitamente el cliente 16 y el runner exige la versión 16 para servidores y herramientas, evitando una certificación falsa.
- El smoke offline valida registro cerrado, rechazo de mutación desde origen ajeno y health 503 además de portada/login.

## Repetición en una máquina de desarrollo
Instalar PostgreSQL 16, pg_dump/pg_restore 16, Node 22, pnpm indicado por el repo y Chromium Playwright. Trabajar en una copia sin .env que pueda contener secretos. Consultar F02_12_RELEASE_VALIDATION.md para el comando `pnpm validate:release --integral` con BD local nueva `barber_release_test_<sufijo>`, y las protecciones de entorno.

## Último bloqueo para la facturación
Seguir F02_11_STRIPE_BILLING_TEST.md con cuenta TEST independiente, BD `barber_billing_test_<sufijo>`, secretos configurados localmente y Stripe CLI. No compartir claves en chats ni commitearlas. Verificar Checkout, autorización, renovación, impago, recuperación, portal, cancelación, reembolso y replay de webhooks. Mantener todos los flags live deshabilitados. Hasta entonces no integrar este piloto a producción ni afirmar que Stripe TEST real fue certificado.
