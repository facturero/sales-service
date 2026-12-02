import { Hono, type Context } from 'hono';
import type { QuoteUseCases } from '../../application/use-cases/quote-use-cases.js';
import { QuoteNotFoundError } from '../../domain/errors.js';
import type { Actor, QuoteStatus } from '../../domain/types.js';
import { requireOrganization, requireUser, type ContextVariables } from './middlewares.js';
import { quoteDetailDto, quoteDto, quoteSummaryDto } from './serializers.js';
import { isUuid, parseBody, QUOTE_STATUSES, quoteSchema, rejectQuoteSchema, updateQuoteSchema } from './validators.js';

export interface AppDependencies {
  useCases: {
    quotes: QuoteUseCases;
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

  return r;
}
