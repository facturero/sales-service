import type { Quote, QuoteStatus } from './types.js';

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

export type SequenceDocType = 'quote';

export interface SequenceRepository {
  /** Siguiente número del año para el tipo de documento, con bloqueo: dos cotizaciones simultáneas nunca comparten número. */
  next(organizationId: string, docType: SequenceDocType, year: number): Promise<number>;
}

export interface OutboxRepository {
  add(event: DomainEvent): Promise<void>;
}

export interface Repositories {
  quotes: QuoteRepository;
  sequences: SequenceRepository;
  outbox: OutboxRepository;
}
