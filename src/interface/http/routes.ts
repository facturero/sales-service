import { Hono, type Context } from 'hono';
import type { QuoteUseCases } from '../../application/use-cases/quote-use-cases.js';
import type { OrderUseCases } from '../../application/use-cases/order-use-cases.js';
import { OrderNotFoundError, QuoteNotFoundError } from '../../domain/errors.js';
import type { Actor, OrderStatus, QuoteStatus } from '../../domain/types.js';
import { requireOrganization, requireUser, type ContextVariables } from './middlewares.js';
import { orderDto, orderSummaryDto, quoteDetailDto, quoteDto, quoteSummaryDto } from './serializers.js';
import {
  confirmOrderSchema,
  fromQuoteSchema,
  isUuid,
  ORDER_STATUSES,
  orderReasonSchema,
  orderSchema,
  parseBody,
  QUOTE_STATUSES,
  quoteSchema,
  rejectQuoteSchema,
  updateOrderSchema,
  updateQuoteSchema,
} from './validators.js';

export interface AppDependencies {
  useCases: {
    quotes: QuoteUseCases;
    orders: OrderUseCases;
  };
  corsOrigin: string;
}

type Env = { Variables: ContextVariables };

function actorOf(c: Context<Env>): Actor {
  return { organizationId: c.get('organizationId'), userId: c.get('userId'), permissions: c.get('permissions') ?? [] };
}

/** País del token (X-Country-Code); decide qué tasas de impuesto valen. Ecuador mientras el ERP solo venda allí. */
function countryOf(c: Context<Env>): string {
  return (c.get('countryCode') || 'EC').toUpperCase();
}

/** Un id de ruta que no es uuid es lo mismo que uno que no existe: 404, sin preguntar a la base. */
function quoteId(c: Context<Env>): string {
  const value = c.req.param('id');
  if (!isUuid(value)) throw new QuoteNotFoundError();
  return value;
}

function orderId(c: Context<Env>): string {
  const value = c.req.param('id');
  if (!isUuid(value)) throw new OrderNotFoundError();
  return value;
}

function page(c: Context<Env>): { limit: number; offset: number } {
  const limit = Math.min(Math.max(Number(c.req.query('limit')) || 50, 1), 200);
  const offset = Math.max(Number(c.req.query('offset')) || 0, 0);
  return { limit, offset };
}

export function healthRoutes(): Hono {
  const r = new Hono();
  r.get('/health', (c) => c.json({ status: 'ok', service: 'sales-service' }));
  return r;
}

/**
 * Rutas de ventas. El gateway exige el módulo (`crm.quotes` para `/sales/quotes/*`) e inyecta organización, usuario y permisos; el
 * permiso fino (`quote:read`, `quote:manage`) lo comprueba cada caso de uso, que también es lo que prueban las pruebas sin HTTP.
 */
export function salesRoutes(deps: AppDependencies): Hono<Env> {
  const r = new Hono<Env>();
  const { quotes } = deps.useCases;
  r.use('/sales/*', requireOrganization(), requireUser());

  r.get('/sales/quotes', async (c) => {
    const status = c.req.query('status');
    const customerId = c.req.query('customerId');
    const result = await quotes.list(
      actorOf(c),
      {
        status: QUOTE_STATUSES.includes(status as QuoteStatus) ? (status as QuoteStatus) : undefined,
        customerId: isUuid(customerId) ? customerId : undefined,
        search: c.req.query('search') || undefined,
        includeSuperseded: c.req.query('includeSuperseded') === 'true',
      },
      page(c),
    );
    return c.json({ items: result.items.map(quoteSummaryDto), total: result.total });
  });

  // Antes que `/sales/quotes/:id`: «summary» no es un id.
  r.get('/sales/quotes/summary', async (c) => c.json(await quotes.summary(actorOf(c))));

  r.post('/sales/quotes', async (c) => {
    const body = await parseBody(c, quoteSchema);
    const quote = await quotes.create(actorOf(c), body, countryOf(c));
    return c.json(quoteDto(quote), 201);
  });

  r.get('/sales/quotes/:id', async (c) => c.json(quoteDetailDto(await quotes.get(actorOf(c), quoteId(c)))));

  r.put('/sales/quotes/:id', async (c) => {
    const id = quoteId(c);
    const { expectedVersion, ...body } = await parseBody(c, updateQuoteSchema);
    return c.json(quoteDto(await quotes.update(actorOf(c), id, body, expectedVersion, countryOf(c))));
  });

  r.delete('/sales/quotes/:id', async (c) => {
    await quotes.discard(actorOf(c), quoteId(c));
    return c.body(null, 204);
  });

  r.post('/sales/quotes/:id/send', async (c) => c.json(quoteDto(await quotes.send(actorOf(c), quoteId(c)))));
  r.post('/sales/quotes/:id/accept', async (c) => c.json(quoteDto(await quotes.accept(actorOf(c), quoteId(c)))));

  r.post('/sales/quotes/:id/reject', async (c) => {
    const id = quoteId(c);
    const { reason } = await parseBody(c, rejectQuoteSchema);
    return c.json(quoteDto(await quotes.reject(actorOf(c), id, reason ?? null)));
  });

  r.post('/sales/quotes/:id/revise', async (c) => c.json(quoteDto(await quotes.revise(actorOf(c), quoteId(c))), 201));

  // ── Pedidos (módulo `sales.orders`; ver `sales_order:read`, escribir `sales_order:manage`) ──
  const { orders } = deps.useCases;

  r.get('/sales/orders', async (c) => {
    const status = c.req.query('status');
    const customerId = c.req.query('customerId');
    const quoteIdFilter = c.req.query('quoteId');
    const result = await orders.list(
      actorOf(c),
      {
        status: ORDER_STATUSES.includes(status as OrderStatus) ? (status as OrderStatus) : undefined,
        customerId: isUuid(customerId) ? customerId : undefined,
        quoteId: isUuid(quoteIdFilter) ? quoteIdFilter : undefined,
        search: c.req.query('search') || undefined,
      },
      page(c),
    );
    return c.json({ items: result.items.map(orderSummaryDto), total: result.total });
  });

  // Antes que `/sales/orders/:id`: «summary» y «from-quote» no son ids.
  r.get('/sales/orders/summary', async (c) => c.json(await orders.summary(actorOf(c))));

  r.post('/sales/orders/from-quote', async (c) => {
    const { quoteId: id } = await parseBody(c, fromQuoteSchema);
    return c.json(orderDto(await orders.createFromQuote(actorOf(c), id)), 201);
  });

  r.post('/sales/orders', async (c) => {
    const body = await parseBody(c, orderSchema);
    return c.json(orderDto(await orders.create(actorOf(c), body, countryOf(c))), 201);
  });

  r.get('/sales/orders/:id', async (c) => c.json(orderDto(await orders.get(actorOf(c), orderId(c)))));

  r.put('/sales/orders/:id', async (c) => {
    const id = orderId(c);
    const { expectedVersion, ...body } = await parseBody(c, updateOrderSchema);
    return c.json(orderDto(await orders.update(actorOf(c), id, body, expectedVersion, countryOf(c))));
  });

  r.delete('/sales/orders/:id', async (c) => {
    await orders.discard(actorOf(c), orderId(c));
    return c.body(null, 204);
  });

  r.post('/sales/orders/:id/confirm', async (c) => {
    const id = orderId(c);
    const body = await parseBody(c, confirmOrderSchema);
    return c.json(orderDto(await orders.confirm(actorOf(c), id, body)));
  });

  r.post('/sales/orders/:id/cancel', async (c) => {
    const id = orderId(c);
    const { reason } = await parseBody(c, orderReasonSchema);
    return c.json(orderDto(await orders.cancel(actorOf(c), id, reason ?? null)));
  });

  r.post('/sales/orders/:id/close', async (c) => {
    const id = orderId(c);
    const { reason } = await parseBody(c, orderReasonSchema);
    return c.json(orderDto(await orders.close(actorOf(c), id, reason ?? null)));
  });

  return r;
}
