import { randomUUID } from 'node:crypto';
import type { DomainEvent } from '../domain/repositories.js';
import type { Quote } from '../domain/types.js';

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
