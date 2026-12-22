# F03.02 — Rediseño y organización de paneles

Implementación local sobre F03.01. Sin cambios de esquema, endpoints, dependencias,
credenciales, Stripe ni configuraciones de producción.

## Navegación y accesibilidad

- Estructura compartida para propietario, recepción, barbero, cliente y Staff.
  El módulo activo tiene encabezado contextual y estado `aria-current`. La
  búsqueda local admite coincidencias sin acentos y por varias palabras sobre
  los módulos autorizados; los grupos vacíos no se muestran.
- Propietario: operación diaria, caja y finanzas, clientes y crecimiento,
  equipo y servicios, administración. Recepción sólo recibe sus módulos
  operativos autorizados. Staff separa finanzas y conciliación del resumen
  ejecutivo; las alertas abiertas siguen siendo visibles desde el resumen.
- Barbero: agenda personal, comisiones/rendimiento y disponibilidad, con
  selección inicial segura según los permisos. Cliente conserva su catálogo.
- Menú móvil nativo modal, bloqueo de fondo, Escape, restauración de foco,
  cierre al cambiar a escritorio, encabezado accesible, enlace de salto,
  estados de foco visibles, preferencias de movimiento reducido, controles
  táctiles amplios. La agenda utiliza una región desplazable por teclado.
  El portal del cliente conserva un único encabezado principal por módulo.
- Los módulos pesados de propietario/recepción y los paneles financieros de
  Staff se cargan bajo demanda mediante importaciones dinámicas. Los
  indicadores del resumen no se repiten en todos los módulos.

## Seguridad

La navegación es una capa de presentación, no una frontera de autorización.
Los permisos se filtran antes de buscar y antes de seleccionar. La selección
activa se revalida al cambiar los permisos recibidos. Las páginas y las APIs
conservan las comprobaciones existentes del servidor, su aislamiento por
empresa y la restricción del acceso asistido. No se amplía ningún permiso ni
se agregan rutas o consultas externas.

## Validación local

- Compilación final de producción, ESLint y TypeScript: aprobados.
- Chromium, ejecución final completa: 17 de 17 pruebas aprobadas (sin fallos).
  La ronda previa detectó un encabezado principal duplicado en cliente; se
  corrigió y se repitió toda la suite.

- Vitest sobre PostgreSQL 16.16 desechable: 286 pruebas aprobadas, 1 omitida
  (restauración real de backups requiere pg_dump/pg_restore y un entorno
  específico de CI).
- Nuevos escenarios de Chromium: búsqueda, menú a 375 y 768 px, Escape,
  foco, módulo activo, ausencia de desbordamiento horizontal global,
  separación de módulos de barbero y acceso explícito a reportes financieros.
  Se verifican también los menús móviles de cliente y Staff.
- Contraste calculado de la nueva navegación: texto normal 9,83:1, módulo
  activo 12,20:1, encabezados de grupo 7,84:1 y foco dorado 11,63:1.
  Son pares de colores seleccionados, no una auditoría completa de WCAG.
- Regresión de recepción restringida: búsqueda móvil no revela finanzas,
  acceso directo a APIs prohibidas sigue devolviendo 403. Staff SUPPORT no
  encuentra los módulos financieros y recibe 403 ante sus APIs; conserva
  el acceso de soporte y recuperación de desconexiones.
- Comparación de compilación local: JavaScript inicial de propietario
  187 kB -> 157 kB; recepción 186 kB -> 156 kB (compilación de F03.02).
  Los valores son estimaciones de Next.js, no un benchmark de producción.
- No se certifica WCAG completa ni Safari/iOS real: validación dirigida
  con Chromium de escritorio y emulación responsive. Tampoco se ejecuta CI
  remoto ni hay despliegue.

Los cambios permanecen exclusivamente en la rama local
`local/f03-02-dashboard-ux`.
