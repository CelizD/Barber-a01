# F03.06.03 — Optimización de API, caché y paginación

2026-12-22. Trabajo local acumulado sobre main `74ecfe3`; no despliegue
ni conexión con Supabase de producción.

## Cambios
- El panel propietario consulta únicamente el conteo exacto de clientes frecuentes
  para el KPI inicial. Recepción no carga el CRM en el SSR.
- `GET /api/clients?view=crm&limit=50&q=...`: búsqueda literal case-insensitive
  de nombre, teléfono y correo en todo el tenant; paginación keyset con
  `nextCursor`. Orden por visitas, fecha (precisión de PostgreSQL de 6 decimales)
  e ID descendentes. El cursor incorpora tenant y hash de filtros. No concede
  permisos: cada consulta revalida la sesión y la capacidad clients, y filtra
  por tenant. Límite API 1–200; por defecto 200 y respuesta histórica conservada.
- `view=selector` envía solo ID, nombre y teléfono. Caja y nuevas membresías
  pueden buscar todos los clientes y cambiar de página; conservan la selección
  mientras se navega. El CRM muestra una página de 50, búsqueda con debounce
  de 300 ms y cancelación de solicitudes antiguas, errores y reintentos.
  No guarda resultados en localStorage/IndexedDB; no acumula filas a lo largo
  de páginas. El historial de cursores permite volver a la página anterior.
- Respuestas de lectura CRM y walk-in: Cache-Control private, no-store.
  No se cachean permisos, sesiones, disponibilidad, colas, pagos ni PII.
- Caché LRU por proceso (128 entradas) para el QR público y determinístico
  de recepción, clave URL completa (dominio + slug); coalescencia de
  solicitudes concurrentes, desalojos y recuperación de errores. No requiere
  Redis ni cambia el comportamiento de las colas. Aislamiento por URL.
- No agrega migraciones: reutiliza índice de F03.06.02. No cambia cargos,
  lógica de membresías, proveedores ni permisos.

## Medición reproducible

`PERF_LOCAL_CONFIRM=DISPOSABLE_LOCAL_DATABASE pnpm perf:crm:pagination`
en una BD PostgreSQL de loopback `barber_perf_*` con 53 migraciones.
El script crea 10,000 clientes sintéticos dentro de una transacción y hace
ROLLBACK. Medición en entorno compartido, no SLA de producción; 10 muestras
por variante (se reportan cuantiles, no promedio).

| Variante | Filas leídas | JSON de filas | p50 | p95 |
| --- | ---: | ---: | ---: | ---: |
| Consulta completa anterior | 10,000 | 4,693,344 B | 73.992 ms | 317.327 ms |
| Página CRM (incluye fila de anticipación) | 51 | 15,193 B | 1.265 ms | 4.382 ms |
| Selector (incluye fila de anticipación) | 51 | 4,825 B | 1.156 ms | 3.904 ms |

Los dos últimos casos emplean la misma consulta, proyectando distintos campos;
sus diferencias de latencia son variabilidad, no mejoras del motor por la
proyección. Se mide consulta y transferencia local del driver, no HTTP ni
compresión/RSC, autenticación o render. La API entrega como máximo 50 filas
en la interfaz más el cursor. Reducción aproximada de JSON de filas: 99.68%
CRM, 99.90% selector. El SSR de agenda ya no transmite filas CRM como prop.

## Límites
- La paginación no es snapshot: si cambia visits_count durante la navegación,
  un cliente podría moverse de página; refrescar la consulta vuelve a mostrar
  el orden vigente. Las notas no modifican ese orden.
- La búsqueda de subcadenas puede recorrer el tenant; medir a escala real antes
  de decidir si necesita un índice trigram. No cachear resultados privados.
- Otros módulos todavía hacen lecturas iniciales en paralelo, incluidos los
  reportes del propietario. Staff no fue repaginado en esta subfase.
- No se certifica un navegador ni rendimiento real de Vercel; las pruebas de
  estrés quedan en F03.06.06.
- F03.06.04 siguiente: perfilar consumo CPU/RAM, pool y trabajo redundante.

## Validación local

- PostgreSQL 16.16: 53 migraciones y semillas ficticias; benchmark adicional
  en BD UTF-8 separada.
- Vitest completo: 314 aprobadas, ninguna fallida, una omitida (restauración
  de backup requiere entorno dedicado); tras corregir la firma GET para
  el contrato de rutas de Next.js, 18 pruebas específicas reaprobadas.
- TypeScript y ESLint aprobados tras la corrección.

## Orden de trabajo F03.06

| Subfase | Estado local |
| --- | --- |
| F03.06.01 Auditoría y métricas iniciales | Realizada |
| F03.06.02 PostgreSQL e índices | Realizada |
| F03.06.03 API, caché y paginación | Implementada |
| F03.06.04 CPU y memoria | Siguiente |
| F03.06.05 Monitoreo | Pendiente |
| F03.06.06 Carga, concurrencia y estrés | Pendiente |
| F03.06.07 Seguridad y QA final | Pendiente |

No publicar ramas ni desplegar automáticamente al cerrar subfases.
