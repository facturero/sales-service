# sales-service — Ventas completas (fase 4 del plan ERP)

Diseño, decisiones del dueño y entregables: ficha `servicios/sales-service.md` de la bóveda (`~/Documents/sg-obs/crm-proyect`).
Puerto **3023**, base `sales_db`, rama `main`. Plantilla de projects-service (Hono + Sequelize + Clean Architecture, outbox).

## Estado (2026-12-02)

| Entregable | Estado |
|---|---|
| 1. Servicio + Cotizaciones | **Construido en local, sin subir.** Falta la prueba contra MySQL real (ver «Lo que NO se verificó») |
| 2. Pedidos + crédito + reservas | Pendiente |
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

## Cómo se verificó

- 47 pruebas del servicio (cálculo, ciclo de vida, versiones, concurrencia de versión, aislamiento por organización, permisos, vencimiento
  con el borde de zona horaria, catálogo caído = 503 sin guardar nada, transacción fallida sin evento) + contratos
  (`verify:openapi` 11 rutas, `verify:asyncapi` 8 eventos) + typecheck.
- Gateway: 4 pruebas de la regla real (corte por módulo, por permiso, reenvío con cuerpo y prefijo).
- plugin-catalog: 194 pruebas (precios); auth-service: la migración carga.
- Frontend: `lint:ui`, typecheck, 608 pruebas, build; capturas a 1366 y 375 px, claro y oscuro, con la API simulada en Playwright.

### Lo que NO se verificó

- **El repositorio de MySQL** (`infrastructure/persistence/repositories.ts`) y la migración no corrieron contra una base real: las pruebas
  usan memoria. Antes de publicar el módulo: levantar `sales-migrate` y `sales-service` en Docker local (con el override del MySQL en
  3307) y probar crear → editar → enviar → revisar → aceptar desde la pantalla, y dos «guardar» a la vez con la misma versión.
- Las llamadas reales a product-service, tax-service y customer-service (mismas cabeceras que usa billing-service).

## Decisiones tomadas al construir

- **La lista muestra todas las versiones vigentes**: una cotización en revisión sale dos veces (la enviada y la nueva en borrador) hasta
  enviar la nueva. Ocultar la enviada escondía lo que el cliente tiene en la mano.
- **Aceptar o rechazar vale también para una vencida**: honrar una cotización vencida es decisión de quien vende.
- **Una rechazada se queda rechazada** al enviar su revisión (es historia de la negociación); solo `sent` y `expired` pasan a `superseded`.
- **Los borradores no vencen**: nunca se le entregaron a nadie.
- **Enviar = marcar como enviada.** El envío por correo con PDF queda para un paso siguiente (plantilla en notification-service); hoy se
  imprime desde el navegador.
- **Sin `upsert`** y lecturas que deciden con `FOR UPDATE` (`persistence-guard.test.ts`), como projects-service.

## Para subirlo (lo hace el dueño)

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
