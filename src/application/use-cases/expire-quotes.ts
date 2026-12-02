import { calendarDate } from '../dates.js';
import { quoteExpiredEvent } from '../events.js';
import { inTransaction, type Clock, type UnitOfWorkGateway } from '../ports.js';

/** Cuántas se vencen por transacción: un lote corto no retiene muchas filas bloqueadas a la vez. */
const BATCH = 200;

/**
 * Pasa a `expired` las cotizaciones enviadas cuya validez terminó antes de hoy (zona horaria de la organización). Lo corre un
 * temporizador cada hora; con varias réplicas no duplica nada porque cada lote bloquea sus filas y vuelve a mirar el estado.
 */
export class ExpireQuotesUseCase {
  constructor(
    private readonly gateway: UnitOfWorkGateway,
    private readonly clock: Clock,
    private readonly timeZone: string = 'America/Guayaquil',
  ) {}

  async run(): Promise<{ expired: number }> {
    const today = calendarDate(this.clock(), this.timeZone);
    let expired = 0;
    for (;;) {
      const count = await inTransaction(this.gateway, async (uow) => {
        const due = await uow.quotes.findExpiredSent(today, BATCH);
        for (const quote of due) {
          const next = { ...quote, status: 'expired' as const, rowVersion: quote.rowVersion + 1, updatedAt: this.clock() };
          await uow.quotes.save(next);
          await uow.outbox.add(quoteExpiredEvent(next));
        }
        return due.length;
      });
      expired += count;
      if (count < BATCH) return { expired };
    }
  }
}
