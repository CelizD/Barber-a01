# F04.13 — Documentacion legal y operativa (borrador)
Estado: NO-GO legal. No publicar ni solicitar aceptacion de este borrador.

## Terminos propuestos
Barbertheus es un servicio SaaS de gestion de barberias. El titular de la cuenta administra usuarios, permisos, servicios, precios y citas. El servicio no garantiza ingresos ni disponibilidad ininterrumpida. Las condiciones de prueba, precio, impuestos, renovacion, cancelacion y devolucion deben mostrarse antes de contratar; no se establecen nuevos cargos en esta fase. La cancelacion de una suscripcion SaaS es distinta de la cancelacion de una cita. Definir exportacion y eliminacion de datos al terminar el contrato, niveles de soporte y procedimiento de reclamaciones. No limitar derechos irrenunciables.

## Aviso de privacidad propuesto (Mexico)
Identificar razon social y domicilio del responsable antes de publicar. Contacto propuesto sujeto a confirmacion: legal@vorantheus.com. Distinguir a Vorantheus como responsable de sus propios datos de cuenta y facturacion y como encargado cuando procesa datos por instrucciones de una barberia; cada barberia debe identificar su propio responsable y aviso. Inventariar datos de contacto, citas, personal, pagos y registros de seguridad; verificar que no se almacenen datos completos de tarjeta. Finalidades primarias: prestar el servicio, autenticar, administrar citas, facturacion y seguridad. Finalidades secundarias: marketing, con mecanismo de rechazo separado. Documentar proveedores, transferencias, ubicaciones, plazos de conservacion y excepciones legales. Establecer procedimiento de acceso, rectificacion, cancelacion y oposicion (ARCO), revocacion y limitacion de uso, identidad del solicitante, respuesta y canal seguro. Informar cookies y cambios al aviso. Validar obligaciones y plazos con asesor mexicano antes de publicar.

## Aceptacion y versionado: especificacion original
Registrar tenant, usuario, documento, version inmutable, hash, fecha UTC y origen del flujo. Separar constancia de aviso de privacidad, aceptacion contractual y consentimiento opcional de marketing. No preseleccionar marketing. Validar en servidor y conservar evidencia con acceso restringido. No almacenar IP sin finalidad y plazo justificados. No bloquear cuentas existentes sin estrategia de transicion aprobada. Probar concurrencia, reintentos, versiones obsoletas y aislamiento. La propuesta original no activaba consentimiento; véase implementación de laboratorio abajo.

## Manual operativo inicial
Propietario: configurar sucursal, horarios, servicios, personal y permisos; verificar enlace de citas; abrir caja y revisar reportes; exportar datos autorizados y contactar soporte ante incidentes.
Recepcion: comprobar disponibilidad, confirmar cita, registrar cobro y cerrar caja segun permisos; no compartir credenciales.
Barbero: consultar agenda propia, registrar servicio y revisar comisiones; reportar discrepancias al propietario.
Staff: verificar identidad y autorizacion antes de soporte; no solicitar contrasenas ni codigos MFA; registrar incidentes y accesos; seguir procedimiento de restauracion aislada.

## Puertas de salida
Confirmar identidad legal, domicilio, contacto, politica comercial, inventario de datos y proveedores, retencion y transferencias; revision juridica; implementar paginas publicas y registro de aceptacion; pruebas de navegador y base de datos. No certificado.

## Implementación F04.13 en laboratorio
- Migración 0061: documentos plataforma inmutables, versión y hash SHA-256, evidencia con actor/tenant/origen/fecha, auditoría atómica, RLS y sin acceso directo Data API. La migración no publica textos.
- Staff: administración en /dashboard/admin/legal, creación de borradores por permiso settings:write; publicación solo por SUPER_ADMIN con revisión documentada, confirmación explícita y LEGAL_PUBLICATION_ENABLED=true (por defecto desactivada).
- Registro: términos y aviso separados, rechazo de versiones obsoletas, marketing opcional no preseleccionado. Si ambos documentos aún no existen no se altera el registro anterior; si solo uno está publicado se rechaza el alta. No bloquear clientes existentes automáticamente.
- Cuenta: historial propio, retiro de consentimiento independiente; no se habilitan campañas ni se modifica el consentimiento de los clientes para las campañas de las barberías.
- Migración 0062: catálogo mensual MXN 299/599/1499 para nuevos contratos; conserva IDs, importes, facturas, suscripciones, límites y derechos de contratos previos. No se modifica el motor de descuentos, pagos ni se activa ningún cobro.
- Validación: prueba PostgreSQL dedicada y Playwright de documentos no publicados, además de CI integral. Vercel permanece deshabilitado para main y la rama de trabajo. No ejecutar migraciones de producción.
- NO-GO operativo/legal: identificar responsable, domicilio y contacto verificable, política comercial, tratamiento de datos y proveedores, retención, flujo ARCO y revisión jurídica. Cada barbería requiere su documentación como responsable de sus propios tratamientos; el sistema legal de plataforma no sustituye ese aviso. La política de conservación/anonimización de la evidencia y su procedimiento operativo deben aprobarse antes de producción. No consta revisión jurídica ni publicación efectiva.
