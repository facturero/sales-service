import {
  CustomerNotFoundError,
  ForbiddenError,
  InvalidQuoteStateError,
  ProductDisabledError,
  ProductNotFoundError,
  QuoteNotFoundError,
  RevisionAlreadyOpenError,
  ValidationError,
  VersionConflictError,
  type ErrorDetail,
} from '../../domain/errors.js';
import { documentTotals, priceLine, type PriceProblem } from '../../domain/pricing.js';
import type { QuoteFilter, QuoteSummary, Repositories } from '../../domain/repositories.js';
import type { Actor, CustomerSnapshot, Quote, QuoteLine, QuoteStatus } from '../../domain/types.js';
import { addDays, calendarDate, daysBetween, startOfDay } from '../dates.js';
import {
  quoteAcceptedEvent,
  quoteCreatedEvent,
  quoteDiscardedEvent,
  quoteRejectedEvent,
  quoteRevisedEvent,
  quoteSentEvent,
  quoteUpdatedEvent,
} from '../events.js';
import { inTransaction, type Catalogs, type Clock, type IdGenerator, type ProductInfo, type UnitOfWorkGateway } from '../ports.js';

export const QUOTE_READ = 'quote:read';
export const QUOTE_MANAGE = 'quote:manage';

/** Validez por defecto de una cotización nueva (días desde la fecha de emisión). */
export const DEFAULT_VALIDITY_DAYS = 15;
/** Tope de líneas: una cotización más larga es un catálogo, y el borrador de factura tampoco la aceptaría de una vez. */
export const MAX_LINES = 200;

export interface QuoteLineInput {
  productId: string;
  description?: string | null;
  quantity: number;
  /** Texto decimal, como el que recibe billing (`"11.50"`). */
  unitPrice: string;
  discountCents?: number;
}

export interface QuoteInput {
  customerId?: string | null;
  prospectName?: string | null;
  prospectEmail?: string | null;
  establishmentId?: string | null;
  issueDate?: string | null;
  validUntil?: string | null;
  notes?: string | null;
  terms?: string | null;
  lines: QuoteLineInput[];
}

export interface QuoteDetail {
  quote: Quote;
  /** Todas las versiones de la cotización (resumen), de la 1 a la última. */
  versions: { id: string; version: number; status: QuoteStatus; totalCents: number; sentAt: Date | null }[];
}

const PROBLEM_MESSAGE: Record<PriceProblem, string> = {
  QUANTITY: 'La cantidad debe ser mayor que cero.',
  UNIT_PRICE: 'El precio unitario debe ser mayor que cero.',
  DISCOUNT: 'El descuento no puede ser negativo ni mayor que el subtotal de la línea.',
};

function ensure(actor: Actor, permission: string): void {
  if (!actor.permissions.includes(permission)) throw new ForbiddenError();
}

/**
 * Cotizaciones (entregable 1). Una cotización se arma con productos del catálogo y se calcula EXACTAMENTE como la calcularía
 * billing (ver domain/pricing.ts), para que el pedido y la factura que salgan de ella digan lo mismo.
 *
 * Versiones: una cotización enviada no se edita; se «revisa», que abre la versión siguiente en borrador con el mismo número. La
 * anterior sigue intacta hasta que la nueva se envía; entonces pasa a `superseded`. Así un borrador a medio escribir no le quita
 * validez a lo que el cliente ya tiene en la mano.
 */
export class QuoteUseCases {
  constructor(
    private readonly gateway: UnitOfWorkGateway,
    private readonly repos: Repositories,
    private readonly catalogs: Catalogs,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly timeZone: string = 'America/Guayaquil',
  ) {}

  private today(): string {
    return calendarDate(this.clock(), this.timeZone);
  }

  async list(actor: Actor, filter: QuoteFilter, page: { limit: number; offset: number }): Promise<{ items: Quote[]; total: number }> {
    ensure(actor, QUOTE_READ);
    return this.repos.quotes.list(actor.organizationId, filter, page);
  }

  async get(actor: Actor, id: string): Promise<QuoteDetail> {
    ensure(actor, QUOTE_READ);
    const quote = await this.repos.quotes.findById(actor.organizationId, id);
    if (!quote) throw new QuoteNotFoundError();
    const versions = await this.repos.quotes.listVersions(actor.organizationId, quote.rootQuoteId);
    return {
      quote,
      versions: versions.map((v) => ({ id: v.id, version: v.version, status: v.status, totalCents: v.totalCents, sentAt: v.sentAt })),
    };
  }

  async summary(actor: Actor): Promise<QuoteSummary> {
    ensure(actor, QUOTE_READ);
    const today = this.today();
    return this.repos.quotes.summary(actor.organizationId, {
      today,
      expiringUntil: addDays(today, 7),
      acceptedSince: startOfDay(`${today.slice(0, 7)}-01`, this.timeZone),
    });
  }

  async create(actor: Actor, input: QuoteInput, countryCode: string): Promise<Quote> {
    ensure(actor, QUOTE_MANAGE);
    const today = this.today();
    const issueDate = input.issueDate ?? today;
    const validUntil = input.validUntil ?? addDays(issueDate, DEFAULT_VALIDITY_DAYS);
    this.checkHeader(input, issueDate, validUntil);
    // Lo externo (productos, impuestos, cliente) se consulta ANTES de abrir la transacción: no se retiene una fila bloqueada esperando
    // a otro servicio.
    const [lines, customer] = await Promise.all([
      this.priceLines(actor.organizationId, countryCode, input.lines),
      this.customerSnapshot(actor.organizationId, input.customerId ?? null),
    ]);
    const now = this.clock();

    return inTransaction(this.gateway, async (uow) => {
      const year = Number(issueDate.slice(0, 4));
      const seq = await uow.sequences.next(actor.organizationId, 'quote', year);
      const id = this.ids();
      const quote: Quote = {
        id,
        organizationId: actor.organizationId,
        number: `COT-${year}-${String(seq).padStart(6, '0')}`,
        version: 1,
        rootQuoteId: id,
        previousQuoteId: null,
        status: 'draft',
        customerId: input.customerId ?? null,
        customer,
        prospectName: input.customerId ? null : clean(input.prospectName),
        prospectEmail: input.customerId ? null : clean(input.prospectEmail),
        establishmentId: input.establishmentId ?? null,
        issueDate,
        validUntil,
        currency: 'USD',
        countryCode,
        notes: clean(input.notes),
        terms: clean(input.terms),
        lines,
        ...documentTotals(lines),
        createdBy: actor.userId,
        sentAt: null,
        sentBy: null,
        decidedAt: null,
        decidedBy: null,
        decisionReason: null,
        rowVersion: 1,
        createdAt: now,
        updatedAt: now,
      };
      await uow.quotes.save(quote);
      await uow.outbox.add(quoteCreatedEvent(quote));
      return quote;
    });
  }

  /** Reemplaza cabecera y líneas de un borrador. `expectedVersion` es la `rowVersion` que la pantalla tenía abierta. */
  async update(actor: Actor, id: string, input: QuoteInput, expectedVersion: number, countryCode: string): Promise<Quote> {
    ensure(actor, QUOTE_MANAGE);
    const current = await this.repos.quotes.findById(actor.organizationId, id);
    if (!current) throw new QuoteNotFoundError();
    const issueDate = input.issueDate ?? current.issueDate;
    const validUntil = input.validUntil ?? current.validUntil;
    this.checkHeader(input, issueDate, validUntil);
    const [lines, customer] = await Promise.all([
      this.priceLines(actor.organizationId, countryCode, input.lines),
      this.customerSnapshot(actor.organizationId, input.customerId ?? null),
    ]);

    return inTransaction(this.gateway, async (uow) => {
      const quote = await uow.quotes.findByIdForUpdate(actor.organizationId, id);
      if (!quote) throw new QuoteNotFoundError();
      if (quote.rowVersion !== expectedVersion) throw new VersionConflictError(quote.rowVersion);
      if (quote.status !== 'draft') {
        throw new InvalidQuoteStateError('Solo se edita un borrador. Para cambiar una cotización enviada, crea una versión nueva.');
      }
      // El año del número no cambia aunque cambie la fecha: el número ya se le dio al cliente (o a quien lo esté preparando).
      const updated: Quote = {
        ...quote,
        customerId: input.customerId ?? null,
        customer,
        prospectName: input.customerId ? null : clean(input.prospectName),
        prospectEmail: input.customerId ? null : clean(input.prospectEmail),
        establishmentId: input.establishmentId ?? null,
        issueDate,
        validUntil,
        countryCode,
        notes: clean(input.notes),
        terms: clean(input.terms),
        lines,
        ...documentTotals(lines),
        rowVersion: quote.rowVersion + 1,
        updatedAt: this.clock(),
      };
      await uow.quotes.save(updated);
      await uow.outbox.add(quoteUpdatedEvent(updated));
      return updated;
    });
  }

  async send(actor: Actor, id: string): Promise<Quote> {
    ensure(actor, QUOTE_MANAGE);
    const today = this.today();
    return inTransaction(this.gateway, async (uow) => {
      const quote = await uow.quotes.findByIdForUpdate(actor.organizationId, id);
      if (!quote) throw new QuoteNotFoundError();
      if (quote.status !== 'draft') throw new InvalidQuoteStateError('Esta cotización ya se envió.');
      if (quote.lines.length === 0) throw new ValidationError([{ field: 'lines', message: 'Agrega al menos un producto antes de enviar.' }]);
      if (quote.validUntil < today) {
        throw new ValidationError([{ field: 'validUntil', message: 'La fecha de validez ya pasó: cámbiala antes de enviar.' }]);
      }
      if (!quote.customerId && !quote.prospectName) {
        throw new ValidationError([{ field: 'customerId', message: 'Elige un cliente o escribe el nombre del prospecto.' }]);
      }

      let supersededId: string | null = null;
      if (quote.previousQuoteId) {
        const previous = await uow.quotes.findByIdForUpdate(actor.organizationId, quote.previousQuoteId);
        // Una rechazada se queda rechazada (es historia de la negociación); lo que el cliente tenía vigente queda reemplazado.
        if (previous && (previous.status === 'sent' || previous.status === 'expired')) {
          await uow.quotes.save({ ...previous, status: 'superseded', rowVersion: previous.rowVersion + 1, updatedAt: this.clock() });
          supersededId = previous.id;
        }
      }

      const now = this.clock();
      const sent: Quote = { ...quote, status: 'sent', sentAt: now, sentBy: actor.userId, rowVersion: quote.rowVersion + 1, updatedAt: now };
      await uow.quotes.save(sent);
      await uow.outbox.add(quoteSentEvent(sent, supersededId));
      return sent;
    });
  }

  /** El cliente aceptó. Vale también si ya venció: honrar una cotización vencida es decisión de quien vende. */
  async accept(actor: Actor, id: string): Promise<Quote> {
    return this.decide(actor, id, 'accepted', null);
  }

  async reject(actor: Actor, id: string, reason: string | null): Promise<Quote> {
    return this.decide(actor, id, 'rejected', clean(reason));
  }

  private async decide(actor: Actor, id: string, status: 'accepted' | 'rejected', reason: string | null): Promise<Quote> {
    ensure(actor, QUOTE_MANAGE);
    return inTransaction(this.gateway, async (uow) => {
      const quote = await uow.quotes.findByIdForUpdate(actor.organizationId, id);
      if (!quote) throw new QuoteNotFoundError();
      if (quote.status !== 'sent' && quote.status !== 'expired') {
        throw new InvalidQuoteStateError(
          quote.status === 'draft' ? 'Primero envía la cotización.' : 'Esta cotización ya no está abierta a una decisión.',
        );
      }
      const now = this.clock();
      const decided: Quote = {
        ...quote,
        status,
        decidedAt: now,
        decidedBy: actor.userId,
        decisionReason: reason,
        rowVersion: quote.rowVersion + 1,
        updatedAt: now,
      };
      await uow.quotes.save(decided);
      await uow.outbox.add(status === 'accepted' ? quoteAcceptedEvent(decided) : quoteRejectedEvent(decided));
      return decided;
    });
  }

  /** Abre la versión siguiente en borrador, con las mismas líneas y la misma duración de validez contada desde hoy. */
  async revise(actor: Actor, id: string): Promise<Quote> {
    ensure(actor, QUOTE_MANAGE);
    const today = this.today();
    return inTransaction(this.gateway, async (uow) => {
      const quote = await uow.quotes.findByIdForUpdate(actor.organizationId, id);
      if (!quote) throw new QuoteNotFoundError();
      if (!['sent', 'expired', 'rejected'].includes(quote.status)) {
        throw new InvalidQuoteStateError(
          quote.status === 'draft' ? 'Un borrador se edita directamente.' : 'Esta cotización ya no se puede revisar.',
        );
      }
      const open = await uow.quotes.findOpenRevision(actor.organizationId, quote.rootQuoteId);
      if (open) throw new RevisionAlreadyOpenError(open.id);
      const versions = await uow.quotes.listVersions(actor.organizationId, quote.rootQuoteId);
      const latest = versions.reduce((max, v) => Math.max(max, v.version), 0);
      if (quote.version !== latest) throw new InvalidQuoteStateError('Ya hay una versión más reciente de esta cotización.');

      const id2 = this.ids();
      const now = this.clock();
      const validity = Math.max(1, daysBetween(quote.issueDate, quote.validUntil));
      const revision: Quote = {
        ...quote,
        id: id2,
        version: latest + 1,
        previousQuoteId: quote.id,
        status: 'draft',
        issueDate: today,
        validUntil: addDays(today, validity),
        lines: quote.lines.map((l) => ({ ...l, id: this.ids() })),
        createdBy: actor.userId,
        sentAt: null,
        sentBy: null,
        decidedAt: null,
        decidedBy: null,
        decisionReason: null,
        rowVersion: 1,
        createdAt: now,
        updatedAt: now,
      };
      await uow.quotes.save(revision);
      await uow.outbox.add(quoteRevisedEvent(revision, quote.id));
      return revision;
    });
  }

  /** Descarta un borrador (la versión 1 sin enviar, o una versión nueva que no se llegó a enviar). */
  async discard(actor: Actor, id: string): Promise<void> {
    ensure(actor, QUOTE_MANAGE);
    await inTransaction(this.gateway, async (uow) => {
      const quote = await uow.quotes.findByIdForUpdate(actor.organizationId, id);
      if (!quote) throw new QuoteNotFoundError();
      if (quote.status !== 'draft') throw new InvalidQuoteStateError('Solo se descarta un borrador.');
      await uow.quotes.delete(actor.organizationId, id);
      await uow.outbox.add(quoteDiscardedEvent(quote));
    });
  }

  // ── Ayudantes ────────────────────────────────────────────────────────────

  private checkHeader(input: QuoteInput, issueDate: string, validUntil: string): void {
    const details: ErrorDetail[] = [];
    if (input.customerId && (input.prospectName || input.prospectEmail)) {
      details.push({ field: 'customerId', message: 'Elige un cliente o un prospecto, no los dos.' });
    }
    if (validUntil < issueDate) details.push({ field: 'validUntil', message: 'La validez no puede terminar antes de la fecha de emisión.' });
    if (input.lines.length > MAX_LINES) details.push({ field: 'lines', message: `Una cotización admite hasta ${MAX_LINES} líneas.` });
    if (details.length) throw new ValidationError(details);
  }

  private async customerSnapshot(organizationId: string, customerId: string | null): Promise<CustomerSnapshot | null> {
    if (!customerId) return null;
    const c = await this.catalogs.customers.findById(organizationId, customerId);
    if (!c) throw new CustomerNotFoundError();
    return { businessName: c.businessName, tradeName: c.tradeName, identification: c.identification, email: c.email, phone: c.phone };
  }

  private async priceLines(organizationId: string, countryCode: string, inputs: QuoteLineInput[]): Promise<QuoteLine[]> {
    // Un producto repetido en varias líneas se consulta una vez. Todas a la vez con Promise.all: si una falla, las demás no quedan
    // como promesas rechazadas sin nadie que las espere.
    const productIds = [...new Set(inputs.map((i) => i.productId))];
    const found = await Promise.all(productIds.map((productId) => this.catalogs.products.findById(organizationId, productId)));
    const resolved = new Map<string, ProductInfo>();
    for (const [index, productId] of productIds.entries()) {
      const product = found[index];
      if (!product) throw new ProductNotFoundError(productId);
      if (product.status !== 'active') throw new ProductDisabledError(product.name);
      resolved.set(productId, product);
    }

    const details: ErrorDetail[] = [];
    const lines: QuoteLine[] = [];
    for (const [index, input] of inputs.entries()) {
      const product = resolved.get(input.productId)!;
      const taxes = await Promise.all(
        product.taxes.map(async (t) => {
          const rate = await this.catalogs.taxRates.findRate(countryCode, t.taxRateId);
          return { taxRateId: t.taxRateId, kind: t.kind, rate: rate ? rate.percentage : '0' };
        }),
      );
      const priced = priceLine({
        quantity: input.quantity,
        unitPrice: input.unitPrice,
        discountCents: input.discountCents ?? 0,
        priceIncludesTax: product.priceIncludesTax,
        taxes,
      });
      if (!priced.ok) {
        const field = priced.problem === 'QUANTITY' ? 'quantity' : priced.problem === 'UNIT_PRICE' ? 'unitPrice' : 'discountCents';
        details.push({ field: `lines.${index}.${field}`, message: PROBLEM_MESSAGE[priced.problem] });
        continue;
      }
      lines.push({
        id: this.ids(),
        position: index,
        productId: product.id,
        productName: product.name,
        sku: product.sku,
        // Sin descripción vale el nombre del catálogo, igual que en billing.
        description: clean(input.description) ?? product.name,
        quantity: input.quantity,
        priceIncludesTax: product.priceIncludesTax,
        ...priced.line,
      });
    }
    if (details.length) throw new ValidationError(details);
    return lines;
  }
}

function clean(value: string | null | undefined): string | null {
  const v = value?.trim();
  return v ? v : null;
}

