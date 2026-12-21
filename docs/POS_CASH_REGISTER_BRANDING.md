# Caja registradora y nueva identidad BARBERTHEUS

Trabajo local, posterior al PR #50. Antes de publicar, aplicar la migración 0027 (sin modificar registros históricos).

La caja Owner/Recepción presenta carrito de productos, servicio, propina, anticipo y cupón; total, billetes sugeridos, teclado numérico, importe exacto, faltante y cambio. Para efectivo se exige importe recibido, total esperado e identificador único de solicitud en API. El backend vuelve a calcular el total con precio, stock y descuentos autorizados, verifica anticipos y guarda efectivo/cambio; el libro financiero y corte cuentan solamente el importe neto cobrado. No se altera una venta histórica ni se simula un recibido inexistente. El mismo identificador, datos y actor permiten reintentar sin duplicar venta ni inventario. La solicitud pendiente se conserva en sessionStorage por tenant/cajero para reintentar tras refrescar esa pestaña. No almacenar datos de tarjeta ni secretos. El ticket térmico y listado muestran recibido/cambio cuando existen.

No hay integración con cajones físicos ni terminales: efectivo y tarjeta presencial se registran manualmente; enlace sigue conciliación del proveedor. No entregar cambio hasta confirmar la operación. No se modifica el flujo de pagos en línea.

Identidad: imágenes PNG originales de la entrega en public/icons; login, login Staff y candado, navegación de portal/cliente/marketplace/registro, dashboards, favicon ICO/PNG, PWA any y maskable, notificaciones y Apple touch icon. Se conservan maestras transparentes y formatos Android/iOS para empaquetado futuro; no son pantallas independientes. Service worker cambia versión para refrescar iconos. No cambiar dominios, identidad de cada barbería ni credenciales.
