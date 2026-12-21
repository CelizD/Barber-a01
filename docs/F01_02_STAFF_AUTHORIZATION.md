# F01.02 — Staff RBAC y aislamiento de recursos

## Decisiones
- Se mantiene el rol base SUPER_ADMIN para operadores Staff, pero cada permiso se verifica contra **staff_role** explícito en PostgreSQL. Un valor ausente o desconocido no equivale a Super Admin.
- SUPER_ADMIN y ADMIN gestionan soporte; SUPPORT gestiona soporte y no puede modificar facturación, configuración global o estados de barbería. BILLING, SALES y AUDITOR no acceden a conversaciones de soporte. AUDITOR puede leer auditorías y datos de infraestructura; no puede modificar esos datos.
- El panel SSR no serializa los usuarios, facturas, suscripciones o auditorías para roles sin el permiso respectivo. La navegación oculta módulos sin acceso; las APIs verifican los permisos independientemente.
- El contrato de exportación exige el permiso de cada dataset. Las acciones sobre sesiones personales restringen cada consulta por usuario.
- El endpoint genérico de usuarios no promueve cuentas a SUPER_ADMIN, no devuelve hashes ni secretos TOTP y evita que un operador se desactive a sí mismo.

## Acceso asistido entre dominios
- Solo roles con `tenants:impersonate` y una sesión Staff registrada con MFA pueden iniciar el acceso de un OWNER activo de una barbería activa.
- Variables explícitas en ambos despliegues: `STAFF_APP_HOST=staff-barber.vorantheus.com` y `SAAS_APP_HOST=barber.vorantheus.com`. Ambos deben usar HTTPS y compartir el mismo sitio registrable; las sesiones y la base de datos deben corresponder a la misma instalación. No se habilitan orígenes arbitrarios ni URLs de preview. No cambiar secretos ni compartir cookies de dominio.
- Staff emite una concesión firmada de 60 segundos como máximo, con clave derivada separada del JWT normal, origen y audiencia estrictos y desafío SHA-256 de una prueba aleatoria mantenida en memoria del navegador. El navegador intercambia ambos por POST JSON con CORS limitado al Staff oficial; no se ponen credenciales en URLs, almacenamiento local ni cookies compartidas.
- El destino comprueba ausencia de una sesión de usuario o desafío MFA existente, verifica la concesión, revalida el permiso, sesión original y propietario, y consume el identificador mediante una transacción única en PostgreSQL, junto con la sesión hija y auditoría. No requiere migración. Los marcadores de uso único llevan prefijo support-handoff: en revoked_sessions y solo deben limpiarse tras expirar.
- La sesión hija dura máximo 30 minutos, nunca más que el JWT/sesión original. Al revocar su permiso, cuenta o sesión original se rechaza el token temporal. Salir revoca la hija y vuelve al Staff oficial conservando la cookie Staff previa; nunca crea un token Staff desde una sesión OWNER.
- Por precaución el middleware bloquea solicitudes de mutación (excepto salida y logout) durante el acceso asistido. Esto no certifica que todos los GET sean libres de efectos secundarios; falta auditoría de todas las rutas. No se realiza login como el dueño habitual.

## Verificación
Las pruebas de integración ejercitan permisos reales sobre endpoints, alcance de sesiones, tickets de dos tenants, notas internas, vencimiento máximo y revocación del acceso asistido. Se ejecutan contra la base de datos efímera de CI. No se modifica producción ni se requieren nuevas tablas o migraciones. La migración 0013 ya completa staff_role en los operadores SUPER_ADMIN existentes; las nuevas cuentas de seed quedan explícitamente etiquetadas.

Pendientes: matriz completa de todas las APIs, autorización por recurso, auditoría completa de rutas GET y mutaciones, RLS, y prueba autenticada real desde ambos dominios configurados. Validar que un navegador nuevo o perfil distinto abre el panel OWNER, una cuenta de cliente ya abierta no se sobrescribe y salir vuelve a Staff; confirmar cookies host-only y flags seguros en DevTools.
