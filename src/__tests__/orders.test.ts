import { describe, expect, it } from 'vitest';
import {
  CreditLimitExceededError,
  DependencyUnavailableError,
  ForbiddenError,
  InsufficientStockError,
  InvalidOrderStateError,
  OrderNotFoundError,
  QuoteAlreadyOrderedError,
  ValidationError,
  VersionConflictError,
} from '../domain/errors.js';
import {
  ANA,
  ASESORIA,
  BETO,
  CLIENTE,
  COLA,
  LAPTOP,
  OTHER_ORG,
  RECEIVABLES,
  WAREHOUSE,
  orderAdmin,
  orderReader,
  orderSeller,
  reader,
  seller,
  setup,
} from './helpers.js';

const laptop = (quantity = 1, unitPrice = '1000') => ({ productId: LAPTOP, quantity, unitPrice });
// 1 laptop de $1000 + IVA 15 % = $1150 (115000 centavos).
const ONE_LAPTOP = 115000;

async function draft(t: ReturnType<typeof setup>, lines = [laptop()]) {
  return t.orders.create(orderSeller(ANA), { customerId: CLIENTE, lines }, 'EC');
}

describe('crear un pedido', () => {
  it('numera PED por organización y año, calcula como la cotización y deja el evento', async () => {
    const t = setup();
    const o = await draft(t, [laptop(2), { productId: COLA, quantity: 10, unitPrice: '11.50' }]);

    expect(o.number).toBe('PED-2026-000001');
    expect(o.status).toBe('draft');
    expect(o.customer.businessName).toBe('Ferretería Andina S.A.');
    expect(o.totalCents).toBe(241500);
    expect(o.lines.every((l) => l.quantityReserved === 0)).toBe(true);
    expect(t.store.events('sales.order.created')[0].payload).toMatchObject({ number: 'PED-2026-000001', totalCents: 241500, organizationId: o.organizationId });

    // La numeración de pedidos no comparte contador con la de cotizaciones.
    await t.quotes.create(seller(ANA), { customerId: CLIENTE, lines: [] }, 'EC');
    expect((await draft(t)).number).toBe('PED-2026-000002');
    expect((await t.orders.create(orderSeller(ANA, OTHER_ORG), { customerId: CLIENTE, lines: [] }, 'EC')).number).toBe('PED-2026-000001');
  });

  it('exige permiso: leer con sales_order:read, escribir con sales_order:manage; quote:manage no basta', async () => {
    const t = setup();
    await expect(t.orders.create(seller(ANA), { customerId: CLIENTE, lines: [] }, 'EC')).rejects.toBeInstanceOf(ForbiddenError);
    await expect(t.orders.create(orderReader(ANA), { customerId: CLIENTE, lines: [] }, 'EC')).rejects.toBeInstanceOf(ForbiddenError);
    await expect(t.orders.list(reader(ANA), {}, { limit: 10, offset: 0 })).rejects.toBeInstanceOf(ForbiddenError);
    expect((await t.orders.list(orderReader(ANA), {}, { limit: 10, offset: 0 })).total).toBe(0);
  });

  it('la fecha de entrega no puede ser anterior a la del pedido', async () => {
    const t = setup();
    await expect(
      t.orders.create(orderSeller(ANA), { customerId: CLIENTE, issueDate: '2026-12-02', promisedDate: '2026-12-01', lines: [] }, 'EC'),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('otra organización no ve ni toca el pedido', async () => {
    const t = setup();
    const o = await draft(t);
    await expect(t.orders.get(orderReader(ANA, OTHER_ORG), o.id)).rejects.toBeInstanceOf(OrderNotFoundError);
    await expect(t.orders.confirm(orderSeller(ANA, OTHER_ORG), o.id, { expectedVersion: 1 })).rejects.toBeInstanceOf(OrderNotFoundError);
    await expect(t.orders.discard(orderSeller(ANA, OTHER_ORG), o.id)).rejects.toBeInstanceOf(OrderNotFoundError);
  });
});

describe('pedido desde una cotización', () => {
  async function acceptedQuote(t: ReturnType<typeof setup>) {
    const q = await t.quotes.create(seller(ANA), { customerId: CLIENTE, lines: [laptop(3, '900')] }, 'EC');
    await t.quotes.send(seller(ANA), q.id);
    return t.quotes.accept(seller(ANA), q.id);
  }

  it('copia líneas y precios de la cotización aceptada y la enlaza', async () => {
    const t = setup();
    const q = await acceptedQuote(t);
    // El catálogo cambia después: el pedido respeta lo que el cliente aceptó.
    t.catalogs.productMap.set(LAPTOP, { ...t.catalogs.productMap.get(LAPTOP)!, priceIncludesTax: true });

    const o = await t.orders.createFromQuote(orderSeller(ANA), q.id);

    expect(o.quoteId).toBe(q.id);
    expect(o.quoteNumber).toBe(q.number);
    expect(o.totalCents).toBe(q.totalCents);
    expect(o.lines.map((l) => [l.productId, l.quantity, l.enteredUnitPriceCents])).toEqual([[LAPTOP, 3, 90000]]);
    expect(o.lines[0].id).not.toBe(q.lines[0].id);
  });

  it('una cotización tiene un solo pedido vigente; anulado, se puede crear otro', async () => {
    const t = setup();
    const q = await acceptedQuote(t);
    const first = await t.orders.createFromQuote(orderSeller(ANA), q.id);

    const err = await t.orders.createFromQuote(orderSeller(BETO), q.id).catch((e) => e);
    expect(err).toBeInstanceOf(QuoteAlreadyOrderedError);
    expect((err as QuoteAlreadyOrderedError).orderId).toBe(first.id);

    await t.orders.confirm(orderSeller(ANA), first.id, { expectedVersion: 1 });
    await t.orders.cancel(orderSeller(ANA), first.id, 'El cliente cambió de idea');
    const second = await t.orders.createFromQuote(orderSeller(ANA), q.id);
    expect(second.id).not.toBe(first.id);
  });

  it('no convierte una cotización sin aceptar ni la de un prospecto', async () => {
    const t = setup();
    const draftQuote = await t.quotes.create(seller(ANA), { customerId: CLIENTE, lines: [laptop()] }, 'EC');
    await expect(t.orders.createFromQuote(orderSeller(ANA), draftQuote.id)).rejects.toBeInstanceOf(InvalidOrderStateError);

    const prospect = await t.quotes.create(seller(ANA), { prospectName: 'Juan Pérez', lines: [laptop()] }, 'EC');
    await t.quotes.send(seller(ANA), prospect.id);
    await t.quotes.accept(seller(ANA), prospect.id);
    await expect(t.orders.createFromQuote(orderSeller(ANA), prospect.id)).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('editar y descartar', () => {
  it('edita un borrador con control de versión; confirmado ya no se edita', async () => {
    const t = setup();
    const o = await draft(t);
    const edited = await t.orders.update(orderSeller(ANA), o.id, { customerId: CLIENTE, lines: [laptop(2)] }, 1, 'EC');
    expect(edited.totalCents).toBe(2 * ONE_LAPTOP);
    await expect(t.orders.update(orderSeller(BETO), o.id, { customerId: CLIENTE, lines: [] }, 1, 'EC')).rejects.toBeInstanceOf(VersionConflictError);

    await t.orders.confirm(orderSeller(ANA), o.id, { expectedVersion: 2 });
    await expect(t.orders.update(orderSeller(ANA), o.id, { customerId: CLIENTE, lines: [] }, 3, 'EC')).rejects.toBeInstanceOf(InvalidOrderStateError);
    await expect(t.orders.discard(orderSeller(ANA), o.id)).rejects.toBeInstanceOf(InvalidOrderStateError);
  });

  it('descartar borra el borrador y deja el evento', async () => {
    const t = setup();
    const o = await draft(t);
    await t.orders.discard(orderSeller(ANA), o.id);
    await expect(t.orders.get(orderReader(ANA), o.id)).rejects.toBeInstanceOf(OrderNotFoundError);
    expect(t.store.events('sales.order.discarded')).toHaveLength(1);
  });
});

describe('confirmar: límite de crédito', () => {
  it('sin el módulo de cuentas por cobrar confirma sin consultar tesorería', async () => {
    const t = setup();
    t.integrations.activePlugins.delete(RECEIVABLES);
    t.integrations.treasuryDown = true;
    const o = await t.orders.confirm(orderSeller(ANA), (await draft(t)).id, { expectedVersion: 1 });
    expect(o.status).toBe('confirmed');
    expect(o.creditCheck).toMatchObject({ result: 'no_module', exceeded: false });
  });

  it('cliente sin cupo configurado: confirma y lo anota', async () => {
    const t = setup();
    const o = await t.orders.confirm(orderSeller(ANA), (await draft(t)).id, { expectedVersion: 1 });
    expect(o.creditCheck).toMatchObject({ result: 'no_limit', limitCents: null });
  });

  it('suma saldo en cartera + pedidos confirmados + este pedido', async () => {
    const t = setup();
    t.integrations.credit.set(CLIENTE, { limitCents: 300000, balanceCents: 50000 });
    const first = await t.orders.confirm(orderSeller(ANA), (await draft(t)).id, { expectedVersion: 1 });
    expect(first.creditCheck).toMatchObject({ result: 'checked', balanceCents: 50000, committedCents: 0, orderCents: ONE_LAPTOP, exposureCents: 165000, exceeded: false });

    const second = await t.orders.confirm(orderSeller(ANA), (await draft(t)).id, { expectedVersion: 1 });
    expect(second.creditCheck).toMatchObject({ committedCents: ONE_LAPTOP, exposureCents: 280000, exceeded: false });

    // 50 000 + 230 000 + 115 000 = 395 000 > 300 000.
    const third = await draft(t);
    const err = await t.orders.confirm(orderSeller(ANA), third.id, { expectedVersion: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(CreditLimitExceededError);
    expect((err as CreditLimitExceededError).creditCheck).toMatchObject({ limitCents: 300000, exposureCents: 395000, exceeded: true });
    expect((await t.orders.get(orderReader(ANA), third.id)).status).toBe('draft');
    // Pasar el cupo se decide antes de apartar stock: inventario ni se entera.
    expect(t.integrations.reserveCalls.map((r) => r.orderId)).not.toContain(third.id);
  });

  it('anular o cerrar un pedido lo saca de lo comprometido', async () => {
    const t = setup();
    t.integrations.credit.set(CLIENTE, { limitCents: 200000, balanceCents: 0 });
    const a = await t.orders.confirm(orderSeller(ANA), (await draft(t)).id, { expectedVersion: 1 });
    const b = await draft(t);
    await expect(t.orders.confirm(orderSeller(ANA), b.id, { expectedVersion: 1 })).rejects.toBeInstanceOf(CreditLimitExceededError);
    await t.orders.close(orderSeller(ANA), a.id, 'Entregado y facturado');
    expect((await t.orders.confirm(orderSeller(ANA), b.id, { expectedVersion: 1 })).status).toBe('confirmed');
  });

  it('quien tiene credit_limit:override lo libera con motivo; queda el evento aparte', async () => {
    const t = setup();
    t.integrations.credit.set(CLIENTE, { limitCents: 100000, balanceCents: 0 });
    const o = await draft(t);

    await expect(
      t.orders.confirm(orderSeller(ANA), o.id, { expectedVersion: 1, creditOverrideReason: 'Cliente de años' }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    const confirmed = await t.orders.confirm(orderAdmin(BETO), o.id, { expectedVersion: 1, creditOverrideReason: '  Cliente de años  ' });
    expect(confirmed).toMatchObject({ status: 'confirmed', creditOverrideBy: BETO, creditOverrideReason: 'Cliente de años' });
    expect(confirmed.creditCheck?.exceeded).toBe(true);
    expect(t.store.events('sales.order.credit_overridden')[0].payload).toMatchObject({ overriddenBy: BETO, limitCents: 100000, exposureCents: ONE_LAPTOP });
    expect(t.store.events('sales.order.confirmed')[0].payload).toMatchObject({ creditOverridden: true });
  });

  it('un motivo sin pasar el cupo no se registra como liberación', async () => {
    const t = setup();
    t.integrations.credit.set(CLIENTE, { limitCents: 1_000_000, balanceCents: 0 });
    const o = await t.orders.confirm(orderAdmin(BETO), (await draft(t)).id, { expectedVersion: 1, creditOverrideReason: 'Por si acaso' });
    expect(o.creditOverrideBy).toBeNull();
    expect(t.store.events('sales.order.credit_overridden')).toHaveLength(0);
  });

  it('si el catálogo de módulos o tesorería no responden, no confirma (503)', async () => {
    const t = setup();
    const o = await draft(t);
    t.integrations.pluginsDown = true;
    await expect(t.orders.confirm(orderSeller(ANA), o.id, { expectedVersion: 1 })).rejects.toBeInstanceOf(DependencyUnavailableError);
    t.integrations.pluginsDown = false;
    t.integrations.treasuryDown = true;
    await expect(t.orders.confirm(orderSeller(ANA), o.id, { expectedVersion: 1 })).rejects.toBeInstanceOf(DependencyUnavailableError);
    expect((await t.orders.get(orderReader(ANA), o.id)).status).toBe('draft');
  });
});

describe('confirmar: stock', () => {
  it('aparta los bienes con stock, salta los servicios y lo anota por línea', async () => {
    const t = setup();
    t.integrations.available.set(LAPTOP, 10);
    const o = await draft(t, [laptop(2), { productId: ASESORIA, quantity: 1, unitPrice: '50' }]);

    const confirmed = await t.orders.confirm(orderSeller(ANA), o.id, { expectedVersion: 1 });

    expect(t.integrations.reserveCalls[0]).toMatchObject({ orderId: o.id, warehouseId: null, ttlSeconds: 600 });
    expect(confirmed.stock).toEqual({ status: 'reserved', warehouseId: WAREHOUSE, skipped: [{ productId: ASESORIA, reason: 'not_tracked' }] });
    expect(confirmed.lines.map((l) => l.quantityReserved)).toEqual([2, 0]);
    // Inventario vuelve permanente la reserva al leer este evento.
    expect(t.store.events('sales.order.confirmed')[0].payload).toMatchObject({
      reservationWarehouseId: WAREHOUSE,
      lines: [{ productId: LAPTOP, quantity: 2 }, { productId: ASESORIA, quantity: 1 }],
    });
  });

  it('sin stock suficiente no confirma y dice qué producto falta, por su nombre', async () => {
    const t = setup();
    t.integrations.available.set(LAPTOP, 1);
    const o = await draft(t, [laptop(3)]);

    const err = await t.orders.confirm(orderSeller(ANA), o.id, { expectedVersion: 1 }).catch((e) => e);

    expect(err).toBeInstanceOf(InsufficientStockError);
    expect((err as InsufficientStockError).shortages).toEqual([{ productId: LAPTOP, productName: 'Laptop', requested: '3.0000', available: '1.0000' }]);
    expect((await t.orders.get(orderReader(ANA), o.id)).status).toBe('draft');
  });

  it('sin kardex confirma sin apartar y el evento no pide reserva', async () => {
    const t = setup();
    t.integrations.inventoryActive = false;
    const o = await t.orders.confirm(orderSeller(ANA), (await draft(t)).id, { expectedVersion: 1 });
    expect(o.stock).toEqual({ status: 'inventory_off', warehouseId: null, skipped: [] });
    expect(t.store.events('sales.order.confirmed')[0].payload).toMatchObject({ reservationWarehouseId: null });
  });

  it('si la confirmación falla después de reservar, libera la reserva', async () => {
    const t = setup();
    t.integrations.available.set(LAPTOP, 10);
    const o = await draft(t);
    t.store.failOnCommit = true;

    await expect(t.orders.confirm(orderSeller(ANA), o.id, { expectedVersion: 1 })).rejects.toThrow('fallo simulado');

    expect(t.integrations.releaseCalls).toEqual([o.id]);
    t.store.failOnCommit = false;
    expect((await t.orders.get(orderReader(ANA), o.id)).status).toBe('draft');
    expect(t.store.events('sales.order.confirmed')).toHaveLength(0);
  });

  it('no confirma un pedido sin líneas, ni uno ya confirmado, ni con versión vieja', async () => {
    const t = setup();
    const empty = await t.orders.create(orderSeller(ANA), { customerId: CLIENTE, lines: [] }, 'EC');
    await expect(t.orders.confirm(orderSeller(ANA), empty.id, { expectedVersion: 1 })).rejects.toBeInstanceOf(ValidationError);

    const o = await draft(t);
    await expect(t.orders.confirm(orderSeller(ANA), o.id, { expectedVersion: 7 })).rejects.toBeInstanceOf(VersionConflictError);
    await t.orders.confirm(orderSeller(ANA), o.id, { expectedVersion: 1 });
    await expect(t.orders.confirm(orderSeller(ANA), o.id, { expectedVersion: 2 })).rejects.toBeInstanceOf(InvalidOrderStateError);
  });
});

describe('anular y cerrar', () => {
  it('anular deja el evento que libera el stock; solo vale para confirmados', async () => {
    const t = setup();
    const o = await draft(t);
    await expect(t.orders.cancel(orderSeller(ANA), o.id, null)).rejects.toBeInstanceOf(InvalidOrderStateError);
    await t.orders.confirm(orderSeller(ANA), o.id, { expectedVersion: 1 });

    const cancelled = await t.orders.cancel(orderSeller(BETO), o.id, ' Sin stock del proveedor ');

    expect(cancelled).toMatchObject({ status: 'cancelled', cancelledBy: BETO, cancelReason: 'Sin stock del proveedor' });
    expect(t.store.events('sales.order.cancelled')[0].payload).toMatchObject({ orderId: o.id, reason: 'Sin stock del proveedor' });
    await expect(t.orders.close(orderSeller(ANA), o.id, null)).rejects.toBeInstanceOf(InvalidOrderStateError);
  });

  it('cerrar deja el evento y el resumen lo cuenta', async () => {
    const t = setup();
    const o = await t.orders.confirm(orderSeller(ANA), (await draft(t)).id, { expectedVersion: 1 });
    await t.orders.close(orderSeller(ANA), o.id, 'Entregado');
    expect(t.store.events('sales.order.closed')).toHaveLength(1);

    await t.orders.confirm(orderSeller(ANA), (await draft(t)).id, { expectedVersion: 1 });
    await draft(t);
    const summary = await t.orders.summary(orderReader(ANA));
    expect(summary).toMatchObject({ draft: 1, confirmed: 1, closed: 1, confirmedTotalCents: ONE_LAPTOP, confirmedThisMonthCents: 2 * ONE_LAPTOP });
  });
});
