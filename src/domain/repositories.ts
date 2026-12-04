import type { OrderStatus, Quote, QuoteStatus, SalesOrder } from './types.js';

export interface DomainEvent {
  eventId: string;
  type: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  occurredAt: Date;
}

export interface QuoteFilter {
  status?: QuoteStatus;
  customerId?: string;
  /** Busca en número, cliente o prospecto. */
  search?: string;
  /**
   * Incluir las versiones reemplazadas. Por defecto no: la lista muestra lo vigente. Una cotización en revisión aparece dos veces
   * (la enviada que el cliente tiene y la versión nueva en borrador) hasta que la nueva se envía.
   */
  includeSuperseded?: boolean;
}

export interface QuoteSummary {
  draft: number;
  sent: number;
  accepted: number;
  rejected: number;
  expired: number;
  /** Suma de las enviadas que siguen abiertas (lo que puede convertirse en venta). */
  openTotalCents: number;
  /** Enviadas que vencen entre hoy y `expiringUntil`. */
  expiringSoon: number;
  /** Total de las aceptadas desde `acceptedSince` (el mes en curso). */
  acceptedThisMonthCents: number;
}

export interface QuoteRepository {
  findById(organizationId: string, id: string): Promise<Quote | null>;
  /** Con bloqueo de fila (`FOR UPDATE`): es la lectura que decide la versión antes de escribir. */
  findByIdForUpdate(organizationId: string, id: string): Promise<Quote | null>;
  list(organizationId: string, filter: QuoteFilter, page: { limit: number; offset: number }): Promise<{ items: Quote[]; total: number }>;
  /** Todas las versiones de una cotización, de la 1 a la última. */
  listVersions(organizationId: string, rootQuoteId: string): Promise<Quote[]>;
  /** La versión en borrador que cuelga de esta cadena, si la hay (solo puede haber una). */
  findOpenRevision(organizationId: string, rootQuoteId: string): Promise<Quote | null>;
  /** Inserta o actualiza por clave primaria, reemplazando las líneas. */
  save(quote: Quote): Promise<void>;
  delete(organizationId: string, id: string): Promise<void>;
  /** Enviadas cuya validez terminó antes de `today` (todas las organizaciones), con bloqueo, para el proceso de vencimiento. */
  findExpiredSent(today: string, limit: number): Promise<Quote[]>;
  /**
   * Indicadores del widget de Inicio. `expiringUntil`: última fecha de validez que cuenta como «vence pronto»; `acceptedSince`: desde
   * cuándo suman las aceptadas del mes. Las fechas las decide el caso de uso con la zona horaria de la organización.
   */
  summary(organizationId: string, range: { today: string; expiringUntil: string; acceptedSince: Date }): Promise<QuoteSummary>;
}

export interface OrderFilter {
  status?: OrderStatus;
  customerId?: string;
  quoteId?: string;
  /** Busca en número o cliente. */
  search?: string;
}

export interface OrderSummary {
  draft: number;
  confirmed: number;
  cancelled: number;
  closed: number;
  /** Suma de los confirmados (lo comprometido con clientes, sin facturar). */
  confirmedTotalCents: number;
  /** Confirmados con fecha comprometida ya pasada. */
  overdue: number;
  /** Total confirmado desde `confirmedSince` (el mes en curso). */
  confirmedThisMonthCents: number;
}

export interface OrderRepository {
  findById(organizationId: string, id: string): Promise<SalesOrder | null>;
  /** Con bloqueo de fila (`FOR UPDATE`): la lectura que decide la versión y el estado antes de escribir. */
  findByIdForUpdate(organizationId: string, id: string): Promise<SalesOrder | null>;
  list(organizationId: string, filter: OrderFilter, page: { limit: number; offset: number }): Promise<{ items: SalesOrder[]; total: number }>;
  /** El pedido vigente (no anulado) que salió de una cotización, si lo hay: de una cotización sale un solo pedido a la vez. */
  findActiveByQuote(organizationId: string, quoteId: string): Promise<SalesOrder | null>;
  /** Suma de los pedidos confirmados del cliente, sin contar `excludeOrderId`: lo comprometido que cuenta contra el cupo. */
  committedForCustomer(organizationId: string, customerId: string, excludeOrderId: string): Promise<number>;
  /** Inserta o actualiza por clave primaria, reemplazando las líneas. */
  save(order: SalesOrder): Promise<void>;
  delete(organizationId: string, id: string): Promise<void>;
  summary(organizationId: string, range: { today: string; confirmedSince: Date }): Promise<OrderSummary>;
}

/**
 * Cerrojo por cliente para el cupo: dos confirmaciones del mismo cliente a la vez se hacen una detrás de otra, así la segunda ve
 * comprometida la primera. Sin él, las dos leerían lo mismo y juntas pasarían el cupo que cada una respetaba sola.
 */
export interface CreditLockRepository {
  lock(organizationId: string, customerId: string): Promise<void>;
}

export type SequenceDocType = 'quote' | 'order';

export interface SequenceRepository {
  /** Siguiente número del año para el tipo de documento, con bloqueo: dos cotizaciones simultáneas nunca comparten número. */
  next(organizationId: string, docType: SequenceDocType, year: number): Promise<number>;
}

export interface OutboxRepository {
  add(event: DomainEvent): Promise<void>;
}

export interface Repositories {
  quotes: QuoteRepository;
  orders: OrderRepository;
  creditLocks: CreditLockRepository;
  sequences: SequenceRepository;
  outbox: OutboxRepository;
}
