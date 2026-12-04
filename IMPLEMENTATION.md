# sales-service — Ventas completas (fase 4 del plan ERP)

Diseño, decisiones del dueño y entregables: ficha `servicios/sales-service.md` de la bóveda (`~/Documents/sg-obs/crm-proyect`).
Puerto **3023**, base `sales_db`, rama `main`. Plantilla de projects-service (Hono + Sequelize + Clean Architecture, outbox).

## Estado (2026-12-04)

| Entregable | Estado |
|---|---|
| 1. Servicio + Cotizaciones | **En producción desde el 2026-12-03** (módulo `crm.quotes`) |
| 2. Pedidos + crédito + reservas | **Construido en local el 2026-12-04, sin subir** (ver «Entregable 2») |
| 3. Despachos + guía de remisión | Pendiente |
| 4. Facturar desde el pedido/despacho | Pendiente |
| 5. Listas de precios y descuentos | Pendiente |

### Entregable 1 — Cotizaciones (módulo `crm.quotes`)

| Pieza | Dónde |
|---|---|
| Cotización con número `COT-AAAA-NNNNNN` (por organización y año, `FOR UPDATE`), cliente del catálogo (congelado) o prospecto | `quote-use-cases.ts`, tabla `sequences` |
| Cálculo de cada línea IDÉNTICO a billing (IVA incluido o no, `round(parseFloat × 100)`, un impuesto por tasa) | `domain/pricing.ts` + `pricing.test.ts` (casos de billing: 10 × $11,50 = $115; 1,52 h × $25 = $43,70) |
| Estados `draft → sent → accepted / rejected / expired`; editar solo borradores con `expectedVersion` (409 `VERSION_CONFLICT`) | `quote-use-cases.ts` |
| Versiones: «revisar» abre la v+1 en borrador con el mismo número; la anterior queda vigente hasta que la nueva se envía (pasa a `superseded`); una sola revisión abierta (409 `REVISION_ALREADY_OPEN` con `revisionId`) | `revise`, `send` |
| Vencimiento automático cada hora según el reloj de Guayaquil (`SKIP LOCKED` para varias réplicas) | `expire-quotes.ts`, `application/dates.ts` |
| Resumen para el widget de Inicio | `GET /sales/quotes/summary`; widget `sales.quotes_open` en el frontend |
| 8 eventos `sales.quote.*` (auditoría) | `application/events.ts`, `asyncapi.yaml`; etiquetas `audit.event.sales_quote_*` en es/en/fr |
| Permisos `quote:read`, `quote:manage` | `auth-service/migrations/20261202100000-add-quote-permissions.js` |
| Catálogo: `crm.quotes` sin la arista imposible a `crm.leads_pipeline`; `sales.orders` y `sales.price_lists` nuevos (en construcción) | `plugin-catalog-service/migrations/20261202110000-sales-plugins.cjs` + semillas |
| Gateway `ANY /sales/quotes/*` con `crm.quotes` y `quote:read`; `SALES_SERVICE_URL` | `api-gateway-node/src/config/gateway.config.ts`, `sales-routes.test.ts`, `k8s/deployment.yaml` |
| Frontend: lista, formulario y ficha (imprimir, versiones, aceptar, rechazar con motivo, revisar, descartar); menú Ventas → Cotizaciones | `frontend/src/views/sales/*`, `api/sales.ts`, `utils/sales.ts` (+ prueba) |
| Landing: Cotizaciones sin el pipeline; Pedidos y Listas de precios como «Pronto» | `presentacion/src/data/plugins.ts` |
| Docker local | `docker-compose.yml` (`sales-migrate`, `sales-service`, puerto 3023), `docker/mysql/init.sql` (`sales_db`) |

### Entregable 2 — Pedidos, cupo de crédito y reservas (módulo `sales.orders`)

| Pieza | Dónde |
|---|---|
| Pedido con número `PED-AAAA-NNNNNN`, siempre de un cliente del catálogo (congelado), bodega opcional, fecha de entrega y dirección | `order-use-cases.ts`, tablas `sales_orders`, `sales_order_lines` (`quantity_reserved`) |
| Líneas con la MISMA regla de precio que la cotización (y que billing): código compartido | `application/document-lines.ts` (lo usan cotización y pedido) |
| Pedido desde una cotización **aceptada** con cliente real; uno vigente por cotización (409 `QUOTE_ALREADY_ORDERED` con `orderId`) | `createFromQuote` |
| Estados `draft → confirmed → closed / cancelled`; editar y descartar solo borradores con `expectedVersion` | `update`, `discard`, `cancel`, `close` |
| Confirmar: cupo de crédito (tesorería) + reserva de stock (inventario) + transacción con cerrojo por cliente | `confirm` (ver «Cómo confirma un pedido») |
| Liberar el cupo con motivo (`credit_limit:override`), evento propio para la bitácora | `sales.order.credit_overridden` |
| Puertos hacia otros servicios (hexagonal: el caso de uso no sabe de HTTP) | `application/ports.ts` → `infrastructure/http/integrations.ts` |
| Resumen para el widget de Inicio (confirmado sin entregar, atrasados, confirmado del mes) | `GET /sales/orders/summary`; widget `sales.orders_open` |
| 7 eventos `sales.order.*` | `application/events.ts`, `asyncapi.yaml`; etiquetas `audit.event.sales_order_*` en es/en/fr |
| Permisos `sales_order:read`, `sales_order:manage`, `credit_limit:override` | `auth-service/migrations/20261204100000-add-sales-order-permissions.js` |
| Reservas en inventario: `POST /stock/reservations`, `.../release`, consumidor de `sales.order.confirmed|cancelled|closed`, vencimiento | `inventory-service` (sección «Reservas de pedidos de venta» de su IMPLEMENTATION.md) |
| Gateway `ANY /sales/orders/*` con `sales.orders` y `sales_order:read` | `api-gateway-node/src/config/gateway.config.ts`, `sales-routes.test.ts` |
| Frontend: lista, formulario (bodega solo con el módulo de bodegas e `inventory:read`), ficha con confirmar / cerrar / anular; «Crear pedido» en la cotización aceptada; menú Ventas → Pedidos | `frontend/src/views/sales/Order*.vue`; editor de líneas compartido `composable/useSalesLines.ts` + `components/sales/SalesLinesCard.vue` |
| Docker local y k8s: `TREASURY_SERVICE_URL`, `PLUGIN_CATALOG_SERVICE_URL`, `INVENTORY_SERVICE_URL` | `docker-compose.yml`, `k8s/deployment.yaml` |

#### Cómo confirma un pedido

1. **Cupo, primera lectura (fuera de la transacción).** Si la organización no tiene `finance.accounts_receivable_payable`, no hay cupo
   que leer: `creditCheck.result = no_module`. Si el cliente no tiene cupo configurado en tesorería: `no_limit`. Si lo tiene, la
   exposición es saldo por cobrar (neto de anticipos) + otros pedidos confirmados + este pedido; si pasa el cupo y no viene motivo,
   409 `CREDIT_LIMIT_EXCEEDED` con las cifras, **antes** de tocar el stock.
2. **Reserva provisional** en inventario con plazo de 10 minutos. Inventario aparta solo lo que lleva stock (bien con `trackStock`);
   servicios y bienes sin control vuelven en `skipped`. Si algo no alcanza (y el producto no admite negativo): 409
   `INSUFFICIENT_STOCK` con los productos y lo disponible. Con inventario apagado: `stock.status = inventory_off`, no bloquea.
3. **Transacción**: cerrojo del cliente (`customer_credit_locks`, `FOR UPDATE`), relectura del pedido con `FOR UPDATE`, **segunda**
   revisión del cupo con lo comprometido ya serializado (dos confirmaciones del mismo cliente a la vez no pasan juntas el cupo que cada
   una respetaba sola), guardado y eventos.
4. **Si la transacción falla**, se libera la reserva; si ni eso llega, la provisional vence sola. Al llegar `sales.order.confirmed`,
   inventario la vuelve permanente.

Si tesorería, plugin-catalog o inventario no responden: 503 `DEPENDENCY_UNAVAILABLE` y el pedido sigue en borrador. Un pedido que debía
revisar el cupo o apartar stock no se confirma a ciegas.

## Cómo se verificó

- 47 pruebas del servicio (cálculo, ciclo de vida, versiones, concurrencia de versión, aislamiento por organización, permisos, vencimiento
  con el borde de zona horaria, catálogo caído = 503 sin guardar nada, transacción fallida sin evento) + contratos
  (`verify:openapi` 11 rutas, `verify:asyncapi` 8 eventos) + typecheck.
- Gateway: 4 pruebas de la regla real (corte por módulo, por permiso, reenvío con cuerpo y prefijo).
- plugin-catalog: 194 pruebas (precios); auth-service: la migración carga.
- Frontend: `lint:ui`, typecheck, 608 pruebas, build; capturas a 1366 y 375 px, claro y oscuro, con la API simulada en Playwright.

Entregable 2 (2026-12-04): 77 pruebas del servicio (23 de pedidos: cupo con y sin módulo, sin cupo, excedido, liberación con y sin
permiso, carrera de dos confirmaciones, stock insuficiente, inventario apagado, servicios sin stock, liberación al fallar, versión,
aislamiento; más HTTP y el guardián de persistencia), `verify:openapi` 21 rutas, `verify:asyncapi` 15 eventos; inventory-service 81
pruebas (13 de reservas); gateway 8 pruebas de las reglas de ventas; frontend `lint:ui`, typecheck, 609 pruebas y build.

### Lo que NO se verificó

- **El repositorio de MySQL** (`infrastructure/persistence/repositories.ts`) y la migración no corrieron contra una base real: las pruebas
  usan memoria. Antes de publicar el módulo: levantar `sales-migrate` y `sales-service` en Docker local (con el override del MySQL en
  3307) y probar crear → editar → enviar → revisar → aceptar desde la pantalla, y dos «guardar» a la vez con la misma versión.
- Las llamadas reales a product-service, tax-service y customer-service (mismas cabeceras que usa billing-service).
- **Entregable 2:** las llamadas reales a treasury-service, plugin-catalog-service e inventory-service (las pruebas usan dobles; el
  contrato con inventario se cotejó a mano: cuerpo, cantidades con 4 decimales y el `shortages` del 422) ni la migración contra MySQL.
  Docker local estaba apagado: tampoco hay capturas de las pantallas de pedidos. Antes de publicar `sales.orders`: levantar el stack y
  probar confirmar con y sin cupo, con un producto sin stock, con un servicio y con inventario apagado; anular y ver el disponible volver.

## Decisiones tomadas al construir

- **La lista muestra todas las versiones vigentes**: una cotización en revisión sale dos veces (la enviada y la nueva en borrador) hasta
  enviar la nueva. Ocultar la enviada escondía lo que el cliente tiene en la mano.
- **Aceptar o rechazar vale también para una vencida**: honrar una cotización vencida es decisión de quien vende.
- **Una rechazada se queda rechazada** al enviar su revisión (es historia de la negociación); solo `sent` y `expired` pasan a `superseded`.
- **Los borradores no vencen**: nunca se le entregaron a nadie.
- **Enviar = marcar como enviada.** El envío por correo con PDF queda para un paso siguiente (plantilla en notification-service); hoy se
  imprime desde el navegador.
- **Sin `upsert`** y lecturas que deciden con `FOR UPDATE` (`persistence-guard.test.ts`), como projects-service.

Entregable 2:

- **La reserva es una llamada síncrona y además un evento.** Síncrona porque quien vende tiene que saber en el momento si no hay stock;
  el evento `sales.order.confirmed` la vuelve permanente, y si la provisional había vencido (ventas tardó), inventario la rehace aunque no
  alcance: el pedido ya está comprometido con el cliente.
- **Cerrar libera la reserva.** Hasta que llegue el despacho (entregable 3) nadie descuenta el stock desde el pedido: la venta lo descuenta
  al facturarse, como hoy. Si cerrar no liberara, ese stock quedaría apartado y descontado dos veces.
- **Un pedido confirmado no se edita**: se anula y se hace otro. El stock y el cupo ya se movieron con lo confirmado.
- **Un pedido es siempre de un cliente del catálogo**: el cupo y la cartera son por cliente; un prospecto se registra antes.
- **El cupo cuenta los otros pedidos confirmados del cliente**, no solo el saldo por cobrar: lo vendido y aún sin facturar también es
  riesgo.
- **La bodega es opcional.** Sin ella, inventario usa la del establecimiento y, si no hay, la principal (la misma regla que la venta).

## Para subirlo (lo hace el dueño)

Entregable 2: **auth-service** (`20261204100000-add-sales-order-permissions.js`) → **inventory-service** (rutas de reserva, consumidor,
migración `20261204100000-add-reservation-expiry-index.cjs`) → **sales-service** (migración `20261204100000-create-sales-orders.cjs` y las
tres URLs nuevas del `k8s/deployment.yaml`) → **api-gateway-node** (regla `/sales/orders/*`) → **frontend**. plugin-catalog no cambia:
`sales.orders` sigue `en_construccion` hasta probarlo con datos reales; publicarlo es decisión del dueño:
`UPDATE plugins SET build_status = 'disponible' WHERE code = 'sales.orders';`

Entregable 1 (ya subido):

1. Crear el repo `facturero/sales-service` (rama `main`). Su CI usa `GITHUB_TOKEN` para bajar `@facturero/outbox-relay`: el paquete
   tiene que dar acceso de lectura a este repo (Package settings → Manage Actions access), como con chat-service y feedback-service.
   Secreto `SOPS_AGE_KEY` como los demás.
2. Base y usuario en el MySQL del clúster (`sales_db`, `sales_user`) y `config/secrets.production.enc` cifrado con SOPS
   (`DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `RABBITMQ_URL`).
3. Orden: **auth-service** (`20261202100000-add-quote-permissions.js`) → **plugin-catalog-service** (`20261202110000-sales-plugins.cjs`
   + semillas) → **sales-service** → **api-gateway-node** (`SALES_SERVICE_URL`, regla `/sales/quotes/*`) → **frontend** → **presentacion**.
4. Publicar Cotizaciones cuando se haya probado con datos reales: `UPDATE plugins SET build_status = 'disponible' WHERE code = 'crm.quotes';`

En local, `node_modules` es una copia del de projects-service (mismas dependencias, `package-lock.json` copiado de allí): `npm ci`
lo reemplaza sin problema.
