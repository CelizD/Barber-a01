# F01.02 — Staff RBAC y aislamiento de recursos

## Decisiones
- Se mantiene el rol base SUPER_ADMIN para operadores Staff, pero cada permiso se verifica contra **staff_role** explícito en PostgreSQL. Un valor ausente o desconocido no equivale a Super Admin.
- SUPER_ADMIN y ADMIN gestionan soporte; SUPPORT gestiona soporte y no puede modificar facturación, configuración global o estados de barbería. BILLING, SALES y AUDITOR no acceden a conversaciones de soporte. AUDITOR puede leer auditorías y datos de infraestructura; no puede modificar esos datos.
- El panel SSR no serializa los usuarios, facturas, suscripciones o auditorías para roles sin el permiso respectivo. La navegación oculta módulos sin acceso; las APIs verifican los permisos independientemente.
- El contrato de exportación exige el permiso de cada dataset. Las acciones sobre sesiones personales restringen cada consulta por usuario.
- El endpoint genérico de usuarios no promueve cuentas a SUPER_ADMIN, no devuelve hashes ni secretos TOTP y evita que un operador se desactive a sí mismo.

## Acceso asistido
- Solo roles con `tenants:impersonate` y una sesión registrada vigente pueden iniciar el acceso a un OWNER activo de una barbería activa.
- El token de soporte dura como máximo 30 minutos, conserva la identidad del operador y referencia su sesión original. Si se revoca el permiso, la cuenta o la sesión original, se rechaza el token temporal. Al finalizar se revoca la sesión temporal y se exige reautenticación Staff, sin emitir un token privilegiado a partir de un token OWNER.
- **Límite actual:** el middleware del dominio Staff bloquea las rutas del portal OWNER y las cookies son host-only. Se rechaza el inicio desde ese dominio sin reemplazar la cookie administrativa, hasta implementar un handoff de un solo uso entre dominios. Utilizar Vista 360 para diagnóstico durante esta etapa.
- El endpoint de contraseña no permite cambiarla en una sesión asistida. Esta fase todavía no introduce un modo solo lectura para todas las mutaciones OWNER ni auditoría individual de todas las acciones realizadas bajo acceso asistido.

## Verificación
Las pruebas de integración ejercitan permisos reales sobre endpoints, alcance de sesiones, tickets de dos tenants, notas internas, vencimiento máximo y revocación del acceso asistido. Se ejecutan contra la base de datos efímera de CI. No se modifica producción ni se requieren nuevas tablas o migraciones. La migración 0013 ya completa staff_role en los operadores SUPER_ADMIN existentes; las nuevas cuentas de seed quedan explícitamente etiquetadas.

Pendientes: matriz completa de todas las APIs, autorización por recurso, transferencia segura de soporte entre subdominios, RLS, y validación autenticada en producción.
