import { randomUUID } from 'node:crypto';
import type { DomainEvent } from '../domain/repositories.js';
import type { CreditCheck, Quote, SalesOrder } from '../domain/types.js';

/**
 * Eventos de ventas. Cada uno arma su payload A MANO (nunca la entidad entera): el contrato es `asyncapi.yaml` y la bitácora los
 * muestra con su etiqueta `audit.event.sales_*`. Todos llevan el prefijo `sales.`; la routing key es el `type`.
 *
 * Lección de purchasing-service (AGENTS.md, problema conocido 8): pasar la entidad tal cual metió `bigint` en el JSON del outbox y dejó
 * `organizationId` vacío. Los importes van como número de centavos.
 */
export function domainEvent(params: {
  type: string;
  aggregateType: string;
  aggregateId: string;
  organizationId: string;
  payload: Record<string, unknown>;
}): DomainEvent {
  return {
    eventId: randomUUID(),
    aggregateType: params.aggregateType,
    aggregateId: params.aggregateId,
    type: params.type,
    // La bitácora exige organizationId en el payload de todo mensaje.
    payload: { ...params.payload, organizationId: params.organizationId },
    occurredAt: new Date(),
  };
}

function quotePayload(q: Quote): Record<string, unknown> {
  return {
    quoteId: q.id,
    number: q.number,
    version: q.version,
    status: q.status,
    customerId: q.customerId,
    customerName: q.customer?.businessName ?? q.prospectName,
    totalCents: Number(q.totalCents),
    currency: q.currency,
    validUntil: q.validUntil,
  };
}

function quoteEvent(type: string, q: Quote, extra: Record<string, unknown> = {}): DomainEvent {
  return domainEvent({ type, aggregateType: 'quote', aggregateId: q.id, organizationId: q.organizationId, payload: { ...quotePayload(q), ...extra } });
}

export const quoteCreatedEvent = (q: Quote) => quoteEvent('sales.quote.created', q, { lineCount: q.lines.length });
export const quoteUpdatedEvent = (q: Quote) => quoteEvent('sales.quote.updated', q, { lineCount: q.lines.length });
export const quoteSentEvent = (q: Quote, supersededQuoteId: string | null) =>
  quoteEvent('sales.quote.sent', q, { supersededQuoteId, sentBy: q.sentBy });
export const quoteAcceptedEvent = (q: Quote) => quoteEvent('sales.quote.accepted', q, { decidedBy: q.decidedBy });
export const quoteRejectedEvent = (q: Quote) => quoteEvent('sales.quote.rejected', q, { decidedBy: q.decidedBy, reason: q.decisionReason });
export const quoteRevisedEvent = (q: Quote, fromQuoteId: string) => quoteEvent('sales.quote.revised', q, { fromQuoteId });
export const quoteDiscardedEvent = (q: Quote) => quoteEvent('sales.quote.discarded', q);
export const quoteExpiredEvent = (q: Quote) => quoteEvent('sales.quote.expired', q);

// ── Pedidos ──────────────────────────────────────────────────────────────────

function orderPayload(o: SalesOrder): Record<string, unknown> {
  return {
    orderId: o.id,
    number: o.number,
    status: o.status,
    quoteId: o.quoteId,
    customerId: o.customerId,
    customerName: o.customer.businessName,
    establishmentId: o.establishmentId,
    warehouseId: o.warehouseId,
    totalCents: Number(o.totalCents),
    currency: o.currency,
  };
}

function orderEvent(type: string, o: SalesOrder, extra: Record<string, unknown> = {}): DomainEvent {
  return domainEvent({ type, aggregateType: 'sales_order', aggregateId: o.id, organizationId: o.organizationId, payload: { ...orderPayload(o), ...extra } });
}

export const orderCreatedEvent = (o: SalesOrder) => orderEvent('sales.order.created', o, { lineCount: o.lines.length });
export const orderUpdatedEvent = (o: SalesOrder) => orderEvent('sales.order.updated', o, { lineCount: o.lines.length });
export const orderDiscardedEvent = (o: SalesOrder) => orderEvent('sales.order.discarded', o);

/**
 * Lo lee inventory-service: con `reservationWarehouseId` vuelve permanente la reserva provisional que se hizo al confirmar (o la rehace
 * si venció). Las líneas van con producto y cantidad para eso; sin precios (no le hacen falta a nadie que escuche).
 */
export const orderConfirmedEvent = (o: SalesOrder) =>
  orderEvent('sales.order.confirmed', o, {
    confirmedBy: o.confirmedBy,
    reservationWarehouseId: o.stock?.status === 'reserved' ? o.stock.warehouseId : null,
    creditResult: o.creditCheck?.result ?? null,
    creditOverridden: o.creditOverrideBy !== null,
    lines: o.lines.map((l) => ({ productId: l.productId, quantity: l.quantity })),
  });

/** Un pedido que pasaba el cupo se confirmó igual: quién, por qué y con qué cifras. Es lo que revisa quien audita el crédito. */
export const orderCreditOverriddenEvent = (o: SalesOrder, check: CreditCheck) =>
  orderEvent('sales.order.credit_overridden', o, {
    overriddenBy: o.creditOverrideBy,
    reason: o.creditOverrideReason,
    limitCents: check.limitCents,
    exposureCents: check.exposureCents,
  });

/** inventory-service libera lo apartado al recibir este evento o `sales.order.closed`. */
export const orderCancelledEvent = (o: SalesOrder) => orderEvent('sales.order.cancelled', o, { cancelledBy: o.cancelledBy, reason: o.cancelReason });
export const orderClosedEvent = (o: SalesOrder) => orderEvent('sales.order.closed', o, { closedBy: o.closedBy, reason: o.closeReason });
