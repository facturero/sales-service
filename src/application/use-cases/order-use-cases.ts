import {
  CreditLimitExceededError,
  ForbiddenError,
  InsufficientStockError,
  InvalidOrderStateError,
  OrderNotFoundError,
  QuoteAlreadyOrderedError,
  QuoteNotFoundError,
  ValidationError,
  VersionConflictError,
  type ErrorDetail,
} from '../../domain/errors.js';
import { documentTotals } from '../../domain/pricing.js';
import type { OrderFilter, OrderSummary, Repositories } from '../../domain/repositories.js';
import type { Actor, CreditCheck, OrderLine, OrderStockInfo, QuoteLine, SalesOrder } from '../../domain/types.js';
import { calendarDate, startOfDay } from '../dates.js';
import { clean, customerSnapshot, priceLines, type DocumentLineInput } from '../document-lines.js';
import {
  orderCancelledEvent,
  orderClosedEvent,
  orderConfirmedEvent,
  orderCreatedEvent,
  orderCreditOverriddenEvent,
  orderDiscardedEvent,
  orderUpdatedEvent,
} from '../events.js';
import {
  inTransaction,
  type Catalogs,
  type Clock,
  type IdGenerator,
  type OrderIntegrations,
  type StockReservationOutcome,
  type UnitOfWorkGateway,
} from '../ports.js';
import { ensure } from './quote-use-cases.js';

export const SALES_ORDER_READ = 'sales_order:read';
export const SALES_ORDER_MANAGE = 'sales_order:manage';
export const CREDIT_LIMIT_OVERRIDE = 'credit_limit:override';

/** El cupo de crédito vive en tesorería: sin este módulo no hay cartera que sumar ni cupo que leer. */
export const RECEIVABLES_PLUGIN = 'finance.accounts_receivable_payable';

/** Tope de líneas, el mismo de la cotización: un pedido sale de una cotización sin recortar nada. */
export const MAX_ORDER_LINES = 200;

/**
 * Plazo de la reserva provisional que se pide a inventario al confirmar. Cubre de sobra lo que tarda la transacción de ventas; si el
 * proceso muere entre reservar y confirmar, inventario la libera sola al vencer.
 */
export const RESERVATION_TTL_SECONDS = 10 * 60;

export interface OrderInput {
  customerId: string;
  establishmentId?: string | null;
  warehouseId?: string | null;
  issueDate?: string | null;
  promisedDate?: string | null;
  deliveryAddress?: string | null;
  notes?: string | null;
  lines: DocumentLineInput[];
}

export interface ConfirmOrderInput {
  expectedVersion: number;
  /** Motivo para confirmar aunque pase el cupo. Solo vale con `credit_limit:override`, y solo se registra si de verdad lo pasaba. */
  creditOverrideReason?: string | null;
}

/** Lo que se decidió del crédito antes de bloquear nada; se repite dentro de la transacción con el comprometido ya bloqueado. */
type CreditBasis = { result: 'no_module' | 'no_limit' } | { result: 'checked'; limitCents: number; balanceCents: number };

/**
 * Pedidos de venta (entregable 2): directos o desde una cotización aceptada; al confirmar se revisa el cupo de crédito del cliente
 * (tesorería) y se aparta el stock (inventario).
 *
 * Arquitectura de la confirmación (por qué en este orden):
 * 1. Se lee el cupo y el saldo de tesorería y se hace una primera cuenta SIN bloquear nada: lo normal es que no pase el cupo, y si
 *    pasa se responde ya, sin tocar inventario.
 * 2. Se reserva en inventario con un plazo corto (reserva provisional). Es una llamada a otro servicio: nunca se hace con una fila
 *    bloqueada en la base propia.
 * 3. En la transacción: cerrojo por cliente, se relee el pedido con FOR UPDATE, se vuelve a sumar lo comprometido (ahora sí, sin
 *    carreras) y se confirma con su evento. El evento le dice a inventario que la reserva pasa a permanente.
 * 4. Si algo falla después de reservar, se libera la reserva (y si ni eso responde, vence sola).
 */
export class OrderUseCases {
  constructor(
    private readonly gateway: UnitOfWorkGateway,
    private readonly repos: Repositories,
    private readonly catalogs: Catalogs,
    private readonly integrations: OrderIntegrations,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly timeZone: string = 'America/Guayaquil',
  ) {}

  private today(): string {
    return calendarDate(this.clock(), this.timeZone);
  }

  async list(actor: Actor, filter: OrderFilter, page: { limit: number; offset: number }): Promise<{ items: SalesOrder[]; total: number }> {
    ensure(actor, SALES_ORDER_READ);
    return this.repos.orders.list(actor.organizationId, filter, page);
  }

  async get(actor: Actor, id: string): Promise<SalesOrder> {
    ensure(actor, SALES_ORDER_READ);
    const order = await this.repos.orders.findById(actor.organizationId, id);
    if (!order) throw new OrderNotFoundError();
    return order;
  }

  async summary(actor: Actor): Promise<OrderSummary> {
    ensure(actor, SALES_ORDER_READ);
    const today = this.today();
    return this.repos.orders.summary(actor.organizationId, {
      today,
      confirmedSince: startOfDay(`${today.slice(0, 7)}-01`, this.timeZone),
    });
  }

  async create(actor: Actor, input: OrderInput, countryCode: string): Promise<SalesOrder> {
    ensure(actor, SALES_ORDER_MANAGE);
    const issueDate = input.issueDate ?? this.today();
    this.checkHeader(input, issueDate);
    // Lo externo (productos, impuestos, cliente) se consulta ANTES de abrir la transacción.
    const [lines, customer] = await Promise.all([
      priceLines(this.catalogs, this.ids, actor.organizationId, countryCode, input.lines),
      customerSnapshot(this.catalogs, actor.organizationId, input.customerId),
    ]);
    const now = this.clock();
    return inTransaction(this.gateway, async (uow) => {
      const order = await this.newOrder(uow, actor, {
        issueDate,
        quoteId: null,
        quoteNumber: null,
        customerId: input.customerId,
        customer: customer!,
        establishmentId: input.establishmentId ?? null,
        warehouseId: input.warehouseId ?? null,
        promisedDate: input.promisedDate ?? null,
        deliveryAddress: clean(input.deliveryAddress),
        countryCode,
        notes: clean(input.notes),
        lines,
        now,
      });
      await uow.orders.save(order);
      await uow.outbox.add(orderCreatedEvent(order));
      return order;
    });
  }

  /**
   * Abre el pedido de una cotización aceptada, con sus líneas y precios tal cual (lo que el cliente aceptó, aunque el catálogo haya
   * cambiado después). De una cotización sale un solo pedido a la vez; si se anula, se puede volver a crear.
   */
  async createFromQuote(actor: Actor, quoteId: string): Promise<SalesOrder> {
    ensure(actor, SALES_ORDER_MANAGE);
    const today = this.today();
    const now = this.clock();
    return inTransaction(this.gateway, async (uow) => {
      // El bloqueo de la cotización ordena a dos personas que pulsan «Crear pedido» a la vez: la segunda ve el pedido de la primera.
      const quote = await uow.quotes.findByIdForUpdate(actor.organizationId, quoteId);
      if (!quote) throw new QuoteNotFoundError();
      if (quote.status !== 'accepted') throw new InvalidOrderStateError('Solo una cotización aceptada se convierte en pedido.');
      if (!quote.customerId || !quote.customer) {
        throw new ValidationError([
          { field: 'customerId', message: 'La cotización es de un prospecto: créalo como cliente y revisa la cotización antes de pedir.' },
        ]);
      }
      const existing = await uow.orders.findActiveByQuote(actor.organizationId, quote.id);
      if (existing) throw new QuoteAlreadyOrderedError(existing.id);

      const order = await this.newOrder(uow, actor, {
        issueDate: today,
        quoteId: quote.id,
        quoteNumber: quote.version > 1 ? `${quote.number}-v${quote.version}` : quote.number,
        customerId: quote.customerId,
        customer: quote.customer,
        establishmentId: quote.establishmentId,
        warehouseId: null,
        promisedDate: null,
        deliveryAddress: null,
        countryCode: quote.countryCode,
        notes: quote.notes,
        lines: quote.lines.map((l) => ({ ...l, id: this.ids() })),
        now,
      });
      await uow.orders.save(order);
      await uow.outbox.add(orderCreatedEvent(order));
      return order;
    });
  }

  /** Reemplaza cabecera y líneas de un borrador. `expectedVersion` es la `rowVersion` que la pantalla tenía abierta. */
  async update(actor: Actor, id: string, input: OrderInput, expectedVersion: number, countryCode: string): Promise<SalesOrder> {
    ensure(actor, SALES_ORDER_MANAGE);
    const current = await this.repos.orders.findById(actor.organizationId, id);
    if (!current) throw new OrderNotFoundError();
    const issueDate = input.issueDate ?? current.issueDate;
    this.checkHeader(input, issueDate);
    const [lines, customer] = await Promise.all([
      priceLines(this.catalogs, this.ids, actor.organizationId, countryCode, input.lines),
      customerSnapshot(this.catalogs, actor.organizationId, input.customerId),
    ]);

    return inTransaction(this.gateway, async (uow) => {
      const order = await uow.orders.findByIdForUpdate(actor.organizationId, id);
      if (!order) throw new OrderNotFoundError();
      if (order.rowVersion !== expectedVersion) throw new VersionConflictError(order.rowVersion, 'Otra persona cambió este pedido. Recarga para ver la versión actual.');
      if (order.status !== 'draft') throw new InvalidOrderStateError('Solo se edita un borrador. Un pedido confirmado se anula y se vuelve a hacer.');
      const updated: SalesOrder = {
        ...order,
        customerId: input.customerId,
        customer: customer!,
        establishmentId: input.establishmentId ?? null,
        warehouseId: input.warehouseId ?? null,
        issueDate,
        promisedDate: input.promisedDate ?? null,
        deliveryAddress: clean(input.deliveryAddress),
        countryCode,
        notes: clean(input.notes),
        lines: toOrderLines(lines),
        ...documentTotals(lines),
        rowVersion: order.rowVersion + 1,
        updatedAt: this.clock(),
      };
      await uow.orders.save(updated);
      await uow.outbox.add(orderUpdatedEvent(updated));
      return updated;
    });
  }

  /** Descarta un borrador. Un pedido confirmado no se descarta: se anula (y queda la historia). */
  async discard(actor: Actor, id: string): Promise<void> {
    ensure(actor, SALES_ORDER_MANAGE);
    await inTransaction(this.gateway, async (uow) => {
      const order = await uow.orders.findByIdForUpdate(actor.organizationId, id);
      if (!order) throw new OrderNotFoundError();
      if (order.status !== 'draft') throw new InvalidOrderStateError('Solo se descarta un borrador. Un pedido confirmado se anula.');
      await uow.orders.delete(actor.organizationId, id);
      await uow.outbox.add(orderDiscardedEvent(order));
    });
  }

  async confirm(actor: Actor, id: string, input: ConfirmOrderInput): Promise<SalesOrder> {
    ensure(actor, SALES_ORDER_MANAGE);
    const overrideReason = clean(input.creditOverrideReason);
    if (overrideReason && !actor.permissions.includes(CREDIT_LIMIT_OVERRIDE)) {
      throw new ForbiddenError('Solo quien puede liberar el cupo de crédito confirma un pedido que lo pasa.');
    }

    const draft = await this.repos.orders.findById(actor.organizationId, id);
    if (!draft) throw new OrderNotFoundError();
    this.checkConfirmable(draft, input.expectedVersion);

    // 1. Crédito, primera cuenta sin bloqueo.
    const basis = await this.creditBasis(actor.organizationId, draft.customerId);
    if (basis.result === 'checked') {
      const committed = await this.repos.orders.committedForCustomer(actor.organizationId, draft.customerId, draft.id);
      const check = evaluateCredit(basis, committed, draft.totalCents, this.clock());
      if (check.exceeded && !overrideReason) throw new CreditLimitExceededError(check);
    }

    // 2. Stock: reserva provisional.
    const reservation = await this.reserve(actor.organizationId, draft);

    // 3. Confirmación, con el comprometido releído bajo el cerrojo del cliente.
    try {
      return await inTransaction(this.gateway, async (uow) => {
        await uow.creditLocks.lock(actor.organizationId, draft.customerId);
        const order = await uow.orders.findByIdForUpdate(actor.organizationId, id);
        if (!order) throw new OrderNotFoundError();
        this.checkConfirmable(order, input.expectedVersion);

        const now = this.clock();
        let creditCheck: CreditCheck;
        if (basis.result === 'checked') {
          const committed = await uow.orders.committedForCustomer(actor.organizationId, order.customerId, order.id);
          creditCheck = evaluateCredit(basis, committed, order.totalCents, now);
          if (creditCheck.exceeded && !overrideReason) throw new CreditLimitExceededError(creditCheck);
        } else {
          creditCheck = notChecked(basis.result, order.totalCents, now);
        }
        const overridden = creditCheck.exceeded;

        const reservedProducts = new Set(reservation.reserved.map((r) => r.productId));
        const confirmed: SalesOrder = {
          ...order,
          status: 'confirmed',
          lines: order.lines.map((l) => ({ ...l, quantityReserved: reservedProducts.has(l.productId) ? l.quantity : 0 })),
          creditCheck,
          creditOverrideBy: overridden ? actor.userId : null,
          creditOverrideReason: overridden ? overrideReason : null,
          stock: stockInfo(reservation),
          confirmedAt: now,
          confirmedBy: actor.userId,
          rowVersion: order.rowVersion + 1,
          updatedAt: now,
        };
        await uow.orders.save(confirmed);
        await uow.outbox.add(orderConfirmedEvent(confirmed));
        if (overridden) await uow.outbox.add(orderCreditOverriddenEvent(confirmed, creditCheck));
        return confirmed;
      });
    } catch (err) {
      // 4. Lo apartado vuelve al disponible. `release` no lanza: si inventario no responde, la reserva vence sola.
      if (reservation.reserved.length) await this.integrations.stock.release(actor.organizationId, draft.id);
      throw err;
    }
  }

  /** Anula un pedido confirmado. Inventario libera lo apartado al recibir el evento; deja de contar contra el cupo. */
  async cancel(actor: Actor, id: string, reason: string | null): Promise<SalesOrder> {
    ensure(actor, SALES_ORDER_MANAGE);
    return inTransaction(this.gateway, async (uow) => {
      const order = await uow.orders.findByIdForUpdate(actor.organizationId, id);
      if (!order) throw new OrderNotFoundError();
      if (order.status !== 'confirmed') {
        throw new InvalidOrderStateError(order.status === 'draft' ? 'Un borrador no se anula: se descarta.' : 'Este pedido ya está cerrado o anulado.');
      }
      const now = this.clock();
      const cancelled: SalesOrder = {
        ...order,
        status: 'cancelled',
        cancelledAt: now,
        cancelledBy: actor.userId,
        cancelReason: clean(reason),
        rowVersion: order.rowVersion + 1,
        updatedAt: now,
      };
      await uow.orders.save(cancelled);
      await uow.outbox.add(orderCancelledEvent(cancelled));
      return cancelled;
    });
  }

  /**
   * Cierra un pedido confirmado: ya se entregó y facturó por fuera, o lo pendiente no se va a entregar. Libera lo apartado y deja de
   * contar contra el cupo (lo facturado ya lo cuenta tesorería). Con los despachos (entregable 3) el cierre será también automático.
   */
  async close(actor: Actor, id: string, reason: string | null): Promise<SalesOrder> {
    ensure(actor, SALES_ORDER_MANAGE);
    return inTransaction(this.gateway, async (uow) => {
      const order = await uow.orders.findByIdForUpdate(actor.organizationId, id);
      if (!order) throw new OrderNotFoundError();
      if (order.status !== 'confirmed') {
        throw new InvalidOrderStateError(order.status === 'draft' ? 'Primero confirma el pedido.' : 'Este pedido ya está cerrado o anulado.');
      }
      const now = this.clock();
      const closed: SalesOrder = {
        ...order,
        status: 'closed',
        closedAt: now,
        closedBy: actor.userId,
        closeReason: clean(reason),
        rowVersion: order.rowVersion + 1,
        updatedAt: now,
      };
      await uow.orders.save(closed);
      await uow.outbox.add(orderClosedEvent(closed));
      return closed;
    });
  }

  // ── Ayudantes ────────────────────────────────────────────────────────────

  private async newOrder(
    uow: Repositories,
    actor: Actor,
    p: {
      issueDate: string;
      quoteId: string | null;
      quoteNumber: string | null;
      customerId: string;
      customer: SalesOrder['customer'];
      establishmentId: string | null;
      warehouseId: string | null;
      promisedDate: string | null;
      deliveryAddress: string | null;
      countryCode: string;
      notes: string | null;
      lines: QuoteLine[];
      now: Date;
    },
  ): Promise<SalesOrder> {
    const year = Number(p.issueDate.slice(0, 4));
    const seq = await uow.sequences.next(actor.organizationId, 'order', year);
    return {
      id: this.ids(),
      organizationId: actor.organizationId,
      number: `PED-${year}-${String(seq).padStart(6, '0')}`,
      status: 'draft',
      quoteId: p.quoteId,
      quoteNumber: p.quoteNumber,
      customerId: p.customerId,
      customer: p.customer,
      establishmentId: p.establishmentId,
      warehouseId: p.warehouseId,
      issueDate: p.issueDate,
      promisedDate: p.promisedDate,
      deliveryAddress: p.deliveryAddress,
      currency: 'USD',
      countryCode: p.countryCode,
      notes: p.notes,
      lines: toOrderLines(p.lines),
      ...documentTotals(p.lines),
      creditCheck: null,
      creditOverrideBy: null,
      creditOverrideReason: null,
      stock: null,
      createdBy: actor.userId,
      confirmedAt: null,
      confirmedBy: null,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      closedAt: null,
      closedBy: null,
      closeReason: null,
      rowVersion: 1,
      createdAt: p.now,
      updatedAt: p.now,
    };
  }

  private checkHeader(input: OrderInput, issueDate: string): void {
    const details: ErrorDetail[] = [];
    if (input.promisedDate && input.promisedDate < issueDate) {
      details.push({ field: 'promisedDate', message: 'La fecha de entrega no puede ser anterior a la del pedido.' });
    }
    if (input.lines.length > MAX_ORDER_LINES) details.push({ field: 'lines', message: `Un pedido admite hasta ${MAX_ORDER_LINES} líneas.` });
    if (details.length) throw new ValidationError(details);
  }

  private checkConfirmable(order: SalesOrder, expectedVersion: number): void {
    if (order.rowVersion !== expectedVersion) {
      throw new VersionConflictError(order.rowVersion, 'Otra persona cambió este pedido. Recarga para ver la versión actual.');
    }
    if (order.status !== 'draft') throw new InvalidOrderStateError('Este pedido ya se confirmó, anuló o cerró.');
    if (order.lines.length === 0) throw new ValidationError([{ field: 'lines', message: 'Agrega al menos un producto antes de confirmar.' }]);
  }

  /** Lee de tesorería solo si la organización tiene cuentas por cobrar. Si el catálogo o tesorería no responden, no se confirma. */
  private async creditBasis(organizationId: string, customerId: string): Promise<CreditBasis> {
    if (!(await this.integrations.plugins.isActive(organizationId, RECEIVABLES_PLUGIN))) return { result: 'no_module' };
    const credit = await this.integrations.receivables.creditOf(organizationId, customerId);
    if (credit.limitCents === null) return { result: 'no_limit' };
    return { result: 'checked', limitCents: credit.limitCents, balanceCents: credit.balanceCents };
  }

  /** Pide la reserva provisional y traduce los productos que no alcanzan a sus nombres, que es lo que entiende quien vende. */
  private async reserve(organizationId: string, order: SalesOrder): Promise<StockReservationOutcome> {
    try {
      return await this.integrations.stock.reserve(organizationId, {
        orderId: order.id,
        warehouseId: order.warehouseId,
        establishmentId: order.establishmentId,
        lines: order.lines.map((l) => ({ productId: l.productId, quantity: l.quantity })),
        ttlSeconds: RESERVATION_TTL_SECONDS,
      });
    } catch (err) {
      if (err instanceof InsufficientStockError) {
        const names = new Map(order.lines.map((l) => [l.productId, l.productName]));
        throw new InsufficientStockError(err.shortages.map((s) => ({ ...s, productName: names.get(s.productId) ?? s.productName })));
      }
      throw err;
    }
  }
}

function toOrderLines(lines: QuoteLine[]): OrderLine[] {
  return lines.map((l) => ({ ...l, quantityReserved: 0 }));
}

function evaluateCredit(basis: { limitCents: number; balanceCents: number }, committedCents: number, orderCents: number, at: Date): CreditCheck {
  const exposureCents = basis.balanceCents + committedCents + orderCents;
  return {
    result: 'checked',
    limitCents: basis.limitCents,
    balanceCents: basis.balanceCents,
    committedCents,
    orderCents,
    exposureCents,
    exceeded: exposureCents > basis.limitCents,
    checkedAt: at.toISOString(),
  };
}

function notChecked(result: 'no_module' | 'no_limit', orderCents: number, at: Date): CreditCheck {
  return {
    result,
    limitCents: null,
    balanceCents: 0,
    committedCents: 0,
    orderCents,
    exposureCents: orderCents,
    exceeded: false,
    checkedAt: at.toISOString(),
  };
}

function stockInfo(r: StockReservationOutcome): OrderStockInfo {
  if (!r.inventoryActive) return { status: 'inventory_off', warehouseId: null, skipped: [] };
  return { status: r.reserved.length ? 'reserved' : 'not_tracked', warehouseId: r.warehouseId, skipped: r.skipped };
}
