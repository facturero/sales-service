import type { Catalogs, CustomerInfo, ProductInfo, TaxRateInfo, UnitOfWorkGateway, WriteUnitOfWork } from '../application/ports.js';
import { ExpireQuotesUseCase } from '../application/use-cases/expire-quotes.js';
import { QuoteUseCases } from '../application/use-cases/quote-use-cases.js';
import { CatalogUnavailableError } from '../domain/errors.js';
import type { DomainEvent, QuoteSummary, Repositories } from '../domain/repositories.js';
import type { Actor, Quote } from '../domain/types.js';
import { createApp } from '../interface/http/app.js';

/**
 * Repositorios en memoria con la MISMA semántica que los de MySQL (filtro por organización, numeración por año, versiones). Las
 * transacciones copian el estado al empezar y lo descartan al deshacer: una prueba ve que un error no deja nada a medias, ni la fila
 * ni su evento.
 */
interface State {
  quotes: Map<string, Quote>;
  sequences: Map<string, number>;
  outbox: DomainEvent[];
}

const emptyState = (): State => ({ quotes: new Map(), sequences: new Map(), outbox: [] });
const cloneState = (s: State): State => ({
  quotes: new Map([...s.quotes].map(([k, v]) => [k, structuredClone(v)])),
  sequences: new Map(s.sequences),
  outbox: [...s.outbox],
});

function repositories(state: () => State): Repositories {
  const copy = (q: Quote | undefined) => (q ? structuredClone(q) : null);
  return {
    quotes: {
      async findById(org, id) {
        const q = state().quotes.get(id);
        return q && q.organizationId === org ? copy(q) : null;
      },
      async findByIdForUpdate(org, id) {
        const q = state().quotes.get(id);
        return q && q.organizationId === org ? copy(q) : null;
      },
      async list(org, filter, page) {
        const search = filter.search?.trim().toLowerCase();
        const all = [...state().quotes.values()]
          .filter((q) => q.organizationId === org)
          .filter((q) => (filter.status ? q.status === filter.status : filter.includeSuperseded || q.status !== 'superseded'))
          .filter((q) => !filter.customerId || q.customerId === filter.customerId)
          .filter(
            (q) =>
              !search ||
              q.number.toLowerCase().includes(search) ||
              (q.prospectName ?? '').toLowerCase().includes(search) ||
              (q.customer?.businessName ?? '').toLowerCase().includes(search),
          )
          .sort((a, b) => b.issueDate.localeCompare(a.issueDate) || b.number.localeCompare(a.number) || b.version - a.version);
        return { items: all.slice(page.offset, page.offset + page.limit).map((q) => structuredClone(q)), total: all.length };
      },
      async listVersions(org, root) {
        return [...state().quotes.values()]
          .filter((q) => q.organizationId === org && q.rootQuoteId === root)
          .sort((a, b) => a.version - b.version)
          .map((q) => structuredClone(q));
      },
      async findOpenRevision(org, root) {
        return copy([...state().quotes.values()].find((q) => q.organizationId === org && q.rootQuoteId === root && q.status === 'draft'));
      },
      async save(q) {
        state().quotes.set(q.id, structuredClone(q));
      },
      async delete(org, id) {
        const q = state().quotes.get(id);
        if (q && q.organizationId === org) state().quotes.delete(id);
      },
      async findExpiredSent(today, limit) {
        return [...state().quotes.values()]
          .filter((q) => q.status === 'sent' && q.validUntil < today)
          .slice(0, limit)
          .map((q) => structuredClone(q));
      },
      async summary(org, range) {
        const mine = [...state().quotes.values()].filter((q) => q.organizationId === org && q.status !== 'superseded');
        const count = (s: string) => mine.filter((q) => q.status === s).length;
        const s: QuoteSummary = {
          draft: count('draft'),
          sent: count('sent'),
          accepted: count('accepted'),
          rejected: count('rejected'),
          expired: count('expired'),
          openTotalCents: mine.filter((q) => q.status === 'sent').reduce((a, q) => a + q.totalCents, 0),
          expiringSoon: mine.filter((q) => q.status === 'sent' && q.validUntil >= range.today && q.validUntil <= range.expiringUntil).length,
          acceptedThisMonthCents: mine
            .filter((q) => q.status === 'accepted' && q.decidedAt && q.decidedAt >= range.acceptedSince)
            .reduce((a, q) => a + q.totalCents, 0),
        };
        return s;
      },
    },
    sequences: {
      async next(org, docType, year) {
        const key = `${org}|${docType}|${year}`;
        const n = (state().sequences.get(key) ?? 0) + 1;
        state().sequences.set(key, n);
        return n;
      },
    },
    outbox: {
      async add(event) {
        state().outbox.push(event);
      },
    },
  };
}

export class InMemoryStore implements UnitOfWorkGateway {
  state: State = emptyState();
  readonly repos: Repositories = repositories(() => this.state);
  failOnCommit = false;

  async begin(): Promise<WriteUnitOfWork> {
    const working = cloneState(this.state);
    const repos = repositories(() => working);
    return {
      ...repos,
      commit: async () => {
        if (this.failOnCommit) throw new Error('fallo simulado al confirmar');
        this.state = working;
      },
      rollback: async () => {},
    };
  }

  events(type?: string): DomainEvent[] {
    return type ? this.state.outbox.filter((e) => e.type === type) : this.state.outbox;
  }
}

// ── Catálogos falsos (productos, tasas y clientes) ──────────────────────────

export const IVA15 = '0f0f0f0f-0000-4000-8000-000000000015';
export const IVA0 = '0f0f0f0f-0000-4000-8000-000000000000';
export const ICE = '0f0f0f0f-0000-4000-8000-0000000000ce';

/** Producto con IVA 15 % no incluido en el precio. */
export const LAPTOP = 'eeeeeeee-0000-4000-8000-000000000001';
/** Producto con el IVA 15 % incluido en el precio (de góndola). */
export const COLA = 'eeeeeeee-0000-4000-8000-000000000002';
/** Servicio con IVA 0 %. */
export const ASESORIA = 'eeeeeeee-0000-4000-8000-000000000003';
export const DISABLED = 'eeeeeeee-0000-4000-8000-000000000004';

export const CLIENTE = 'cccccccc-0000-4000-8000-000000000001';

export class FakeCatalogs implements Catalogs {
  down = false;
  productsCalls = 0;
  readonly productMap = new Map<string, ProductInfo>([
    [LAPTOP, { id: LAPTOP, name: 'Laptop', sku: 'LAP-1', status: 'active', priceIncludesTax: false, taxes: [{ taxRateId: IVA15, kind: 'vat' }] }],
    [COLA, { id: COLA, name: 'Cola 1L', sku: 'COL-1', status: 'active', priceIncludesTax: true, taxes: [{ taxRateId: IVA15, kind: 'vat' }] }],
    [ASESORIA, { id: ASESORIA, name: 'Asesoría', sku: null, status: 'active', priceIncludesTax: false, taxes: [{ taxRateId: IVA0, kind: 'vat' }] }],
    [DISABLED, { id: DISABLED, name: 'Descontinuado', sku: null, status: 'inactive', priceIncludesTax: false, taxes: [] }],
  ]);
  readonly rates = new Map<string, TaxRateInfo>([
    [IVA15, { id: IVA15, percentage: '15.00', kind: 'vat' }],
    [IVA0, { id: IVA0, percentage: '0.00', kind: 'vat' }],
  ]);
  readonly customerMap = new Map<string, CustomerInfo>([
    [CLIENTE, { id: CLIENTE, businessName: 'Ferretería Andina S.A.', tradeName: 'Andina', identification: '1790012345001', email: 'compras@andina.ec', phone: null, status: 'active' }],
  ]);

  readonly products = {
    findById: async (_org: string, id: string) => {
      if (this.down) throw new CatalogUnavailableError();
      this.productsCalls += 1;
      return this.productMap.get(id) ?? null;
    },
  };
  readonly taxRates = {
    findRate: async (_country: string, id: string) => {
      if (this.down) throw new CatalogUnavailableError();
      return this.rates.get(id) ?? null;
    },
  };
  readonly customers = {
    findById: async (_org: string, id: string) => {
      if (this.down) throw new CatalogUnavailableError();
      return this.customerMap.get(id) ?? null;
    },
  };
}

// ── Actores ──────────────────────────────────────────────────────────────────

export const ORG = '11111111-1111-4111-8111-111111111111';
export const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
export const ANA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const BETO = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

export const seller = (userId: string, org = ORG): Actor => ({ organizationId: org, userId, permissions: ['quote:read', 'quote:manage'] });
export const reader = (userId: string, org = ORG): Actor => ({ organizationId: org, userId, permissions: ['quote:read'] });

export function setup(startAt = '2026-12-02T15:00:00Z') {
  const store = new InMemoryStore();
  const catalogs = new FakeCatalogs();
  let n = 0;
  // Ids de verdad (uuid v4 con forma válida) y deterministas: las rutas HTTP validan el formato.
  const ids = () => {
    n += 1;
    return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  };
  let now = new Date(startAt);
  const clock = () => new Date(now);
  const setNow = (iso: string) => {
    now = new Date(iso);
  };
  const quotes = new QuoteUseCases(store, store.repos, catalogs, clock, ids);
  const expire = new ExpireQuotesUseCase(store, clock);
  const app = createApp({ useCases: { quotes }, corsOrigin: '*' }, { log: false });
  return { store, catalogs, quotes, expire, app, clock, setNow };
}

/** Petición HTTP como la reenvía el gateway (cabeceras de contexto). */
export function request(
  app: ReturnType<typeof createApp>,
  method: string,
  path: string,
  opts: { actor?: Actor; body?: unknown; country?: string } = {},
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.actor) {
    headers['X-Organization-Id'] = opts.actor.organizationId;
    headers['X-User-Id'] = opts.actor.userId;
    headers['X-Permissions'] = opts.actor.permissions.join(',');
  }
  if (opts.country) headers['X-Country-Code'] = opts.country;
  return app.request(path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
}
