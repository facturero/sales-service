import { withActor } from '@facturero/outbox-relay';
import { Op, QueryTypes, type Transaction, type WhereOptions } from 'sequelize';
import type { UnitOfWorkGateway, WriteUnitOfWork } from '../../application/ports.js';
import type {
  CreditLockRepository,
  DomainEvent,
  OrderRepository,
  OrderSummary,
  OutboxRepository,
  QuoteRepository,
  QuoteSummary,
  Repositories,
  SequenceRepository,
} from '../../domain/repositories.js';
import type {
  CreditCheck,
  CustomerSnapshot,
  LineTax,
  OrderLine,
  OrderStatus,
  OrderStockInfo,
  Quote,
  QuoteLine,
  QuoteStatus,
  SalesOrder,
  TaxTotal,
} from '../../domain/types.js';
import { OutboxModel, QuoteLineModel, QuoteModel, SalesOrderLineModel, SalesOrderModel, SequenceModel } from './models.js';
import { sequelize } from './sequelize.js';

// ── Mapeo ────────────────────────────────────────────────────────────────────

/** Las columnas JSON pueden llegar como texto según el driver (MariaDB): se aceptan ambas. */
function json<T>(value: unknown): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}

function toLine(m: QuoteLineModel): QuoteLine {
  return {
    id: m.id,
    position: m.position,
    productId: m.product_id,
    productName: m.product_name,
    sku: m.sku,
    description: m.description,
    quantity: Number(m.quantity),
    enteredUnitPriceCents: Number(m.entered_unit_price_cents),
    enteredDiscountCents: Number(m.entered_discount_cents),
    priceIncludesTax: Boolean(m.price_includes_tax),
    unitPriceCents: Number(m.unit_price_cents),
    discountCents: Number(m.discount_cents),
    subtotalCents: Number(m.subtotal_cents),
    taxCents: Number(m.tax_cents),
    totalCents: Number(m.total_cents),
    taxes: json<LineTax[]>(m.taxes),
  };
}

function toQuote(m: QuoteModel, lines: QuoteLineModel[]): Quote {
  return {
    id: m.id,
    organizationId: m.organization_id,
    number: m.number,
    version: m.version,
    rootQuoteId: m.root_quote_id,
    previousQuoteId: m.previous_quote_id,
    status: m.status as QuoteStatus,
    customerId: m.customer_id,
    customer: m.customer_snapshot ? json<CustomerSnapshot>(m.customer_snapshot) : null,
    prospectName: m.prospect_name,
    prospectEmail: m.prospect_email,
    establishmentId: m.establishment_id,
    issueDate: m.issue_date,
    validUntil: m.valid_until,
    currency: m.currency,
    countryCode: m.country_code,
    notes: m.notes,
    terms: m.terms,
    lines: [...lines].sort((a, b) => a.position - b.position).map(toLine),
    subtotalCents: Number(m.subtotal_cents),
    discountCents: Number(m.discount_cents),
    taxCents: Number(m.tax_cents),
    totalCents: Number(m.total_cents),
    taxTotals: json<TaxTotal[]>(m.tax_totals),
    createdBy: m.created_by,
    sentAt: m.sent_at,
    sentBy: m.sent_by,
    decidedAt: m.decided_at,
    decidedBy: m.decided_by,
    decisionReason: m.decision_reason,
    rowVersion: m.row_version,
    createdAt: m.created_at,
    updatedAt: m.updated_at,
  };
}

function quoteRow(q: Quote) {
  return {
    id: q.id,
    organization_id: q.organizationId,
    number: q.number,
    version: q.version,
    root_quote_id: q.rootQuoteId,
    previous_quote_id: q.previousQuoteId,
    status: q.status,
    customer_id: q.customerId,
    customer_snapshot: q.customer,
    prospect_name: q.prospectName,
    prospect_email: q.prospectEmail,
    establishment_id: q.establishmentId,
    issue_date: q.issueDate,
    valid_until: q.validUntil,
    currency: q.currency,
    country_code: q.countryCode,
    notes: q.notes,
    terms: q.terms,
    subtotal_cents: q.subtotalCents,
    discount_cents: q.discountCents,
    tax_cents: q.taxCents,
    total_cents: q.totalCents,
    tax_totals: q.taxTotals,
    created_by: q.createdBy,
    sent_at: q.sentAt,
    sent_by: q.sentBy,
    decided_at: q.decidedAt,
    decided_by: q.decidedBy,
    decision_reason: q.decisionReason,
    row_version: q.rowVersion,
    created_at: q.createdAt,
    updated_at: q.updatedAt,
  };
}

function lineRow(quoteId: string, l: QuoteLine) {
  return {
    id: l.id,
    quote_id: quoteId,
    position: l.position,
    product_id: l.productId,
    product_name: l.productName,
    sku: l.sku,
    description: l.description,
    quantity: String(l.quantity),
    entered_unit_price_cents: l.enteredUnitPriceCents,
    entered_discount_cents: l.enteredDiscountCents,
    price_includes_tax: l.priceIncludesTax,
    unit_price_cents: l.unitPriceCents,
    discount_cents: l.discountCents,
    subtotal_cents: l.subtotalCents,
    tax_cents: l.taxCents,
    total_cents: l.totalCents,
    taxes: l.taxes,
  };
}

// ── Repositorios ─────────────────────────────────────────────────────────────

function quoteRepository(tx?: Transaction): QuoteRepository {
  const withLines = async (rows: QuoteModel[]): Promise<Quote[]> => {
    if (rows.length === 0) return [];
    const lines = await QuoteLineModel.findAll({ where: { quote_id: rows.map((r) => r.id) }, transaction: tx });
    const byQuote = new Map<string, QuoteLineModel[]>();
    for (const l of lines) byQuote.set(l.quote_id, [...(byQuote.get(l.quote_id) ?? []), l]);
    return rows.map((r) => toQuote(r, byQuote.get(r.id) ?? []));
  };

  return {
    async findById(organizationId, id) {
      const row = await QuoteModel.findOne({ where: { organization_id: organizationId, id }, transaction: tx });
      return row ? (await withLines([row]))[0] : null;
    },

    async findByIdForUpdate(organizationId, id) {
      if (!tx) throw new Error('findByIdForUpdate exige una transacción');
      // Solo la fila de la cotización lleva el bloqueo: las líneas se leen aparte (un FOR UPDATE con JOIN bloquearía de más).
      const row = await QuoteModel.findOne({ where: { organization_id: organizationId, id }, transaction: tx, lock: tx.LOCK.UPDATE });
      return row ? (await withLines([row]))[0] : null;
    },

    async list(organizationId, filter, page) {
      const and: WhereOptions[] = [{ organization_id: organizationId }];
      if (filter.status) and.push({ status: filter.status });
      else if (!filter.includeSuperseded) and.push({ status: { [Op.ne]: 'superseded' } });
      if (filter.customerId) and.push({ customer_id: filter.customerId });
      if (filter.search?.trim()) {
        const like = `%${filter.search.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        and.push({
          [Op.or]: [
            { number: { [Op.like]: like } },
            { prospect_name: { [Op.like]: like } },
            sequelize.where(sequelize.fn('JSON_UNQUOTE', sequelize.fn('JSON_EXTRACT', sequelize.col('customer_snapshot'), '$.businessName')), {
              [Op.like]: like,
            }),
          ],
        });
      }
      const { rows, count } = await QuoteModel.findAndCountAll({
        where: { [Op.and]: and },
        order: [
          ['issue_date', 'DESC'],
          ['number', 'DESC'],
          ['version', 'DESC'],
        ],
        limit: page.limit,
        offset: page.offset,
        transaction: tx,
      });
      return { items: await withLines(rows), total: count };
    },

    async listVersions(organizationId, rootQuoteId) {
      const rows = await QuoteModel.findAll({
        where: { organization_id: organizationId, root_quote_id: rootQuoteId },
        order: [['version', 'ASC']],
        transaction: tx,
      });
      return withLines(rows);
    },

    async findOpenRevision(organizationId, rootQuoteId) {
      const row = await QuoteModel.findOne({
        where: { organization_id: organizationId, root_quote_id: rootQuoteId, status: 'draft' },
        transaction: tx,
      });
      return row ? (await withLines([row]))[0] : null;
    },

    async save(quote) {
      // Por clave primaria, nunca `upsert` (ver persistence-guard.test.ts): las líneas se reemplazan enteras.
      const existing = await QuoteModel.findByPk(quote.id, { transaction: tx });
      if (existing) await existing.update(quoteRow(quote), { transaction: tx });
      else await QuoteModel.create(quoteRow(quote), { transaction: tx });
      await QuoteLineModel.destroy({ where: { quote_id: quote.id }, transaction: tx });
      if (quote.lines.length) await QuoteLineModel.bulkCreate(quote.lines.map((l) => lineRow(quote.id, l)), { transaction: tx });
    },

    async delete(organizationId, id) {
      await QuoteLineModel.destroy({ where: { quote_id: id }, transaction: tx });
      await QuoteModel.destroy({ where: { organization_id: organizationId, id }, transaction: tx });
    },

    async findExpiredSent(today, limit) {
      if (!tx) throw new Error('findExpiredSent exige una transacción');
      // SKIP LOCKED: con dos réplicas corriendo el proceso a la vez, cada una se lleva filas distintas en vez de esperar a la otra.
      const rows = await QuoteModel.findAll({
        where: { status: 'sent', valid_until: { [Op.lt]: today } },
        order: [['valid_until', 'ASC']],
        limit,
        transaction: tx,
        lock: tx.LOCK.UPDATE,
        skipLocked: true,
      });
      return withLines(rows);
    },

    async summary(organizationId, range) {
      const counts = await sequelize.query<{ status: string; n: number; total: number }>(
        `SELECT status, COUNT(*) AS n, COALESCE(SUM(total_cents), 0) AS total
           FROM quotes WHERE organization_id = :organizationId AND status <> 'superseded'
          GROUP BY status`,
        { replacements: { organizationId }, type: QueryTypes.SELECT, transaction: tx },
      );
      const [extra] = await sequelize.query<{ expiring: number; accepted: number }>(
        `SELECT
           SUM(CASE WHEN status = 'sent' AND valid_until BETWEEN :today AND :until THEN 1 ELSE 0 END) AS expiring,
           COALESCE(SUM(CASE WHEN status = 'accepted' AND decided_at >= :since THEN total_cents ELSE 0 END), 0) AS accepted
         FROM quotes WHERE organization_id = :organizationId`,
        {
          replacements: { organizationId, today: range.today, until: range.expiringUntil, since: range.acceptedSince },
          type: QueryTypes.SELECT,
          transaction: tx,
        },
      );
      const by = (status: string) => counts.find((c) => c.status === status);
      const summary: QuoteSummary = {
        draft: Number(by('draft')?.n ?? 0),
        sent: Number(by('sent')?.n ?? 0),
        accepted: Number(by('accepted')?.n ?? 0),
        rejected: Number(by('rejected')?.n ?? 0),
        expired: Number(by('expired')?.n ?? 0),
        openTotalCents: Number(by('sent')?.total ?? 0),
        expiringSoon: Number(extra?.expiring ?? 0),
        acceptedThisMonthCents: Number(extra?.accepted ?? 0),
      };
      return summary;
    },
  };
}

// ── Pedidos ──────────────────────────────────────────────────────────────────

function toOrderLine(m: SalesOrderLineModel): OrderLine {
  return {
    id: m.id,
    position: m.position,
    productId: m.product_id,
    productName: m.product_name,
    sku: m.sku,
    description: m.description,
    quantity: Number(m.quantity),
    quantityReserved: Number(m.quantity_reserved),
    enteredUnitPriceCents: Number(m.entered_unit_price_cents),
    enteredDiscountCents: Number(m.entered_discount_cents),
    priceIncludesTax: Boolean(m.price_includes_tax),
    unitPriceCents: Number(m.unit_price_cents),
    discountCents: Number(m.discount_cents),
    subtotalCents: Number(m.subtotal_cents),
    taxCents: Number(m.tax_cents),
    totalCents: Number(m.total_cents),
    taxes: json<LineTax[]>(m.taxes),
  };
}

function toOrder(m: SalesOrderModel, lines: SalesOrderLineModel[]): SalesOrder {
  return {
    id: m.id,
    organizationId: m.organization_id,
    number: m.number,
    status: m.status as OrderStatus,
    quoteId: m.quote_id,
    quoteNumber: m.quote_number,
    customerId: m.customer_id,
    customer: json<CustomerSnapshot>(m.customer_snapshot),
    establishmentId: m.establishment_id,
    warehouseId: m.warehouse_id,
    issueDate: m.issue_date,
    promisedDate: m.promised_date,
    deliveryAddress: m.delivery_address,
    currency: m.currency,
    countryCode: m.country_code,
    notes: m.notes,
    lines: [...lines].sort((a, b) => a.position - b.position).map(toOrderLine),
    subtotalCents: Number(m.subtotal_cents),
    discountCents: Number(m.discount_cents),
    taxCents: Number(m.tax_cents),
    totalCents: Number(m.total_cents),
    taxTotals: json<TaxTotal[]>(m.tax_totals),
    creditCheck: m.credit_check ? json<CreditCheck>(m.credit_check) : null,
    creditOverrideBy: m.credit_override_by,
    creditOverrideReason: m.credit_override_reason,
    stock: m.stock_info ? json<OrderStockInfo>(m.stock_info) : null,
    createdBy: m.created_by,
    confirmedAt: m.confirmed_at,
    confirmedBy: m.confirmed_by,
    cancelledAt: m.cancelled_at,
    cancelledBy: m.cancelled_by,
    cancelReason: m.cancel_reason,
    closedAt: m.closed_at,
    closedBy: m.closed_by,
    closeReason: m.close_reason,
    rowVersion: m.row_version,
    createdAt: m.created_at,
    updatedAt: m.updated_at,
  };
}

function orderRow(o: SalesOrder) {
  return {
    id: o.id,
    organization_id: o.organizationId,
    number: o.number,
    status: o.status,
    quote_id: o.quoteId,
    quote_number: o.quoteNumber,
    customer_id: o.customerId,
    customer_snapshot: o.customer,
    establishment_id: o.establishmentId,
    warehouse_id: o.warehouseId,
    issue_date: o.issueDate,
    promised_date: o.promisedDate,
    delivery_address: o.deliveryAddress,
    currency: o.currency,
    country_code: o.countryCode,
    notes: o.notes,
    subtotal_cents: o.subtotalCents,
    discount_cents: o.discountCents,
    tax_cents: o.taxCents,
    total_cents: o.totalCents,
    tax_totals: o.taxTotals,
    credit_check: o.creditCheck,
    credit_override_by: o.creditOverrideBy,
    credit_override_reason: o.creditOverrideReason,
    stock_info: o.stock,
    created_by: o.createdBy,
    confirmed_at: o.confirmedAt,
    confirmed_by: o.confirmedBy,
    cancelled_at: o.cancelledAt,
    cancelled_by: o.cancelledBy,
    cancel_reason: o.cancelReason,
    closed_at: o.closedAt,
    closed_by: o.closedBy,
    close_reason: o.closeReason,
    row_version: o.rowVersion,
    created_at: o.createdAt,
    updated_at: o.updatedAt,
  };
}

function orderLineRow(orderId: string, l: OrderLine) {
  // Las mismas columnas que la línea de cotización (mismo cálculo), colgadas del pedido.
  const { quote_id: _quoteId, ...line } = lineRow(orderId, l);
  return { ...line, order_id: orderId, quantity_reserved: String(l.quantityReserved) };
}

function orderRepository(tx?: Transaction): OrderRepository {
  const withLines = async (rows: SalesOrderModel[]): Promise<SalesOrder[]> => {
    if (rows.length === 0) return [];
    const lines = await SalesOrderLineModel.findAll({ where: { order_id: rows.map((r) => r.id) }, transaction: tx });
    const byOrder = new Map<string, SalesOrderLineModel[]>();
    for (const l of lines) byOrder.set(l.order_id, [...(byOrder.get(l.order_id) ?? []), l]);
    return rows.map((r) => toOrder(r, byOrder.get(r.id) ?? []));
  };

  return {
    async findById(organizationId, id) {
      const row = await SalesOrderModel.findOne({ where: { organization_id: organizationId, id }, transaction: tx });
      return row ? (await withLines([row]))[0] : null;
    },

    async findByIdForUpdate(organizationId, id) {
      if (!tx) throw new Error('findByIdForUpdate exige una transacción');
      const row = await SalesOrderModel.findOne({ where: { organization_id: organizationId, id }, transaction: tx, lock: tx.LOCK.UPDATE });
      return row ? (await withLines([row]))[0] : null;
    },

    async list(organizationId, filter, page) {
      const and: WhereOptions[] = [{ organization_id: organizationId }];
      if (filter.status) and.push({ status: filter.status });
      if (filter.customerId) and.push({ customer_id: filter.customerId });
      if (filter.quoteId) and.push({ quote_id: filter.quoteId });
      if (filter.search?.trim()) {
        const like = `%${filter.search.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        and.push({
          [Op.or]: [
            { number: { [Op.like]: like } },
            { quote_number: { [Op.like]: like } },
            sequelize.where(sequelize.fn('JSON_UNQUOTE', sequelize.fn('JSON_EXTRACT', sequelize.col('customer_snapshot'), '$.businessName')), {
              [Op.like]: like,
            }),
          ],
        });
      }
      const { rows, count } = await SalesOrderModel.findAndCountAll({
        where: { [Op.and]: and },
        order: [
          ['issue_date', 'DESC'],
          ['number', 'DESC'],
        ],
        limit: page.limit,
        offset: page.offset,
        transaction: tx,
      });
      return { items: await withLines(rows), total: count };
    },

    async findActiveByQuote(organizationId, quoteId) {
      const row = await SalesOrderModel.findOne({
        where: { organization_id: organizationId, quote_id: quoteId, status: { [Op.ne]: 'cancelled' } },
        transaction: tx,
      });
      return row ? (await withLines([row]))[0] : null;
    },

    async committedForCustomer(organizationId, customerId, excludeOrderId) {
      // Dentro de la confirmación se llama tras el cerrojo del cliente (customer_credit_locks): ninguna otra confirmación del mismo
      // cliente puede cambiar esta suma hasta el commit.
      const [row] = await sequelize.query<{ total: number | string | null }>(
        `SELECT COALESCE(SUM(total_cents), 0) AS total
           FROM sales_orders
          WHERE organization_id = :organizationId AND customer_id = :customerId AND status = 'confirmed' AND id <> :excludeOrderId`,
        { replacements: { organizationId, customerId, excludeOrderId }, type: QueryTypes.SELECT, transaction: tx },
      );
      return Number(row?.total ?? 0);
    },

    async save(order) {
      // Por clave primaria, nunca `upsert` (ver persistence-guard.test.ts): las líneas se reemplazan enteras.
      const existing = await SalesOrderModel.findByPk(order.id, { transaction: tx });
      if (existing) await existing.update(orderRow(order), { transaction: tx });
      else await SalesOrderModel.create(orderRow(order), { transaction: tx });
      await SalesOrderLineModel.destroy({ where: { order_id: order.id }, transaction: tx });
      if (order.lines.length) {
        await SalesOrderLineModel.bulkCreate(order.lines.map((l) => orderLineRow(order.id, l)), { transaction: tx });
      }
    },

    async delete(organizationId, id) {
      await SalesOrderLineModel.destroy({ where: { order_id: id }, transaction: tx });
      await SalesOrderModel.destroy({ where: { organization_id: organizationId, id }, transaction: tx });
    },

    async summary(organizationId, range) {
      const counts = await sequelize.query<{ status: string; n: number; total: number }>(
        `SELECT status, COUNT(*) AS n, COALESCE(SUM(total_cents), 0) AS total
           FROM sales_orders WHERE organization_id = :organizationId
          GROUP BY status`,
        { replacements: { organizationId }, type: QueryTypes.SELECT, transaction: tx },
      );
      const [extra] = await sequelize.query<{ overdue: number; confirmed: number }>(
        `SELECT
           SUM(CASE WHEN status = 'confirmed' AND promised_date < :today THEN 1 ELSE 0 END) AS overdue,
           COALESCE(SUM(CASE WHEN status IN ('confirmed', 'closed') AND confirmed_at >= :since THEN total_cents ELSE 0 END), 0) AS confirmed
         FROM sales_orders WHERE organization_id = :organizationId`,
        { replacements: { organizationId, today: range.today, since: range.confirmedSince }, type: QueryTypes.SELECT, transaction: tx },
      );
      const by = (status: string) => counts.find((c) => c.status === status);
      const summary: OrderSummary = {
        draft: Number(by('draft')?.n ?? 0),
        confirmed: Number(by('confirmed')?.n ?? 0),
        cancelled: Number(by('cancelled')?.n ?? 0),
        closed: Number(by('closed')?.n ?? 0),
        confirmedTotalCents: Number(by('confirmed')?.total ?? 0),
        overdue: Number(extra?.overdue ?? 0),
        confirmedThisMonthCents: Number(extra?.confirmed ?? 0),
      };
      return summary;
    },
  };
}

function creditLockRepository(tx?: Transaction): CreditLockRepository {
  return {
    async lock(organizationId, customerId) {
      if (!tx) throw new Error('creditLocks.lock exige una transacción');
      // INSERT IGNORE crea la fila la primera vez (sin pisar nada: no hay columnas que actualizar) y el SELECT ... FOR UPDATE la
      // bloquea hasta el commit. Dos primeras confirmaciones simultáneas pueden chocar en un deadlock: la transacción se reintenta
      // entera (isRetryable), ya con la fila creada.
      await sequelize.query('INSERT IGNORE INTO customer_credit_locks (organization_id, customer_id) VALUES (:organizationId, :customerId)', {
        replacements: { organizationId, customerId },
        transaction: tx,
      });
      await sequelize.query(
        'SELECT customer_id FROM customer_credit_locks WHERE organization_id = :organizationId AND customer_id = :customerId FOR UPDATE',
        { replacements: { organizationId, customerId }, type: QueryTypes.SELECT, transaction: tx },
      );
    },
  };
}

function sequenceRepository(tx?: Transaction): SequenceRepository {
  return {
    async next(organizationId, docType, year) {
      if (!tx) throw new Error('sequences.next exige una transacción');
      const where = { organization_id: organizationId, doc_type: docType, year };
      const row = await SequenceModel.findOne({ where, transaction: tx, lock: tx.LOCK.UPDATE });
      if (row) {
        const next = row.last_number + 1;
        await row.update({ last_number: next }, { transaction: tx });
        return next;
      }
      // Primera del año: si otra transacción la crea a la vez, el INSERT de una choca con la clave primaria y su transacción se
      // reintenta entera (ver isRetryable), ya con la fila existente y bloqueable.
      await SequenceModel.create({ ...where, last_number: 1 }, { transaction: tx });
      return 1;
    },
  };
}

function outboxRepository(tx?: Transaction): OutboxRepository {
  return {
    async add(event: DomainEvent) {
      await OutboxModel.create(
        {
          id: event.eventId,
          aggregate_type: event.aggregateType,
          aggregate_id: event.aggregateId,
          type: event.type,
          // Actor, IP y request-id viajan en el contexto de la petición: la bitácora sabe QUIÉN hizo cada cosa.
          payload: withActor(event.payload),
          occurred_at: event.occurredAt,
          processed_at: null,
        },
        { transaction: tx },
      );
    },
  };
}

export function buildRepositories(tx?: Transaction): Repositories {
  return {
    quotes: quoteRepository(tx),
    orders: orderRepository(tx),
    creditLocks: creditLockRepository(tx),
    sequences: sequenceRepository(tx),
    outbox: outboxRepository(tx),
  };
}

/** Repositorios sin transacción: solo lecturas. */
export const readOnlyRepositories: Repositories = buildRepositories();

class SequelizeUnitOfWork implements WriteUnitOfWork {
  readonly quotes;
  readonly orders;
  readonly creditLocks;
  readonly sequences;
  readonly outbox;

  constructor(private readonly tx: Transaction) {
    const repos = buildRepositories(tx);
    this.quotes = repos.quotes;
    this.orders = repos.orders;
    this.creditLocks = repos.creditLocks;
    this.sequences = repos.sequences;
    this.outbox = repos.outbox;
  }

  async commit(): Promise<void> {
    await this.tx.commit();
  }

  async rollback(): Promise<void> {
    // Tras un deadlock MySQL ya deshizo la transacción y Sequelize la da por terminada: un segundo rollback taparía el error real.
    if ((this.tx as unknown as { finished?: string }).finished) return;
    await this.tx.rollback();
  }
}

export class SequelizeUnitOfWorkFactory implements UnitOfWorkGateway {
  constructor(private readonly onBegin?: (tx: Transaction) => void) {}

  isRetryable(err: unknown): boolean {
    type DbCause = { code?: string; errno?: number; sql?: string };
    const e = err as { name?: string; sql?: string; parent?: DbCause; original?: DbCause };
    const cause = e?.parent ?? e?.original;
    if (cause?.code === 'ER_LOCK_DEADLOCK' || cause?.errno === 1213) return true;
    // Dos «primera cotización del año» a la vez: la segunda choca al crear la fila de numeración (ver sequenceRepository.next).
    return e?.name === 'SequelizeUniqueConstraintError' && /`sequences`/.test(cause?.sql ?? e?.sql ?? '');
  }

  async begin(): Promise<WriteUnitOfWork> {
    const tx = await sequelize.transaction();
    // El relay publica el outbox justo tras el commit; sin este enganche los eventos esperan el barrido de respaldo del relay.
    this.onBegin?.(tx);
    return new SequelizeUnitOfWork(tx);
  }
}
