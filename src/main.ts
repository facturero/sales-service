import './infrastructure/telemetry/otel.js';
import { randomUUID } from 'node:crypto';
import { serve } from '@hono/node-server';
import { OutboxRelay } from '@facturero/outbox-relay';
import { config } from './infrastructure/config.js';
import { sequelize } from './infrastructure/persistence/sequelize.js';
import './infrastructure/persistence/models.js';
import { readOnlyRepositories, SequelizeUnitOfWorkFactory } from './infrastructure/persistence/repositories.js';
import { HttpCustomerCatalog, HttpProductCatalog, HttpTaxRateCatalog } from './infrastructure/http/catalogs.js';
import { HttpPluginStatusGateway, HttpReceivablesGateway, HttpStockReservationGateway } from './infrastructure/http/integrations.js';
import { QuoteUseCases } from './application/use-cases/quote-use-cases.js';
import { OrderUseCases } from './application/use-cases/order-use-cases.js';
import { ExpireQuotesUseCase } from './application/use-cases/expire-quotes.js';
import { createApp } from './interface/http/app.js';

async function main(): Promise<void> {
  // NO `sequelize.sync()`: la migración (initContainer sales-migrate) es la fuente de verdad del esquema.
  await sequelize.authenticate();

  let relay: OutboxRelay | undefined;
  const gateway = new SequelizeUnitOfWorkFactory((tx) => relay?.attachToTransaction(tx));
  const clock = () => new Date();
  const ids = () => randomUUID();
  const catalogs = {
    products: new HttpProductCatalog(config.PRODUCT_SERVICE_URL),
    taxRates: new HttpTaxRateCatalog(config.TAX_SERVICE_URL),
    customers: new HttpCustomerCatalog(config.CUSTOMER_SERVICE_URL),
  };

  const integrations = {
    receivables: new HttpReceivablesGateway(config.TREASURY_SERVICE_URL),
    plugins: new HttpPluginStatusGateway(config.PLUGIN_CATALOG_SERVICE_URL),
    stock: new HttpStockReservationGateway(config.INVENTORY_SERVICE_URL),
  };

  const app = createApp({
    useCases: {
      quotes: new QuoteUseCases(gateway, readOnlyRepositories, catalogs, clock, ids, config.ORG_TIMEZONE),
      orders: new OrderUseCases(gateway, readOnlyRepositories, catalogs, integrations, clock, ids, config.ORG_TIMEZONE),
    },
    corsOrigin: config.CORS_ORIGIN,
  });

  serve({ fetch: app.fetch, port: config.PORT });
  console.log(`[sales-service] corriendo en puerto ${config.PORT}`);

  if (config.RABBITMQ_URL) {
    relay = new OutboxRelay({ sequelize, rabbitmqUrl: config.RABBITMQ_URL, exchange: 'crm.events' });
    await relay.start();
    console.log('[sales-service] outbox relay activo');
  } else {
    console.warn('[sales-service] RABBITMQ_URL no configurado: los eventos NO se publican');
  }

  // Vencimiento de cotizaciones: cada hora. Con varias réplicas no duplica nada (cada lote bloquea sus filas con SKIP LOCKED).
  if (config.EXPIRE_INTERVAL_MS > 0) {
    const expire = new ExpireQuotesUseCase(gateway, clock, config.ORG_TIMEZONE);
    const tick = () =>
      expire
        .run()
        .then((r) => r.expired && console.log(`[sales-service] cotizaciones vencidas: ${r.expired}`))
        .catch((err) => console.error('[sales-service] proceso de vencimiento falló:', err));
    setTimeout(tick, 30_000);
    setInterval(tick, config.EXPIRE_INTERVAL_MS);
  }
}

main().catch((err) => {
  console.error('[sales-service] error al iniciar:', err);
  process.exit(1);
});
