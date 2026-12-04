import { describe, expect, it } from 'vitest';
import { ANA, CLIENTE, LAPTOP, orderAdmin, orderReader, orderSeller, request, seller, setup } from './helpers.js';

const body = { customerId: CLIENTE, lines: [{ productId: LAPTOP, quantity: 2, unitPrice: '1000' }] };

describe('HTTP de pedidos', () => {
  it('crear → leer → editar → confirmar → cerrar, con importes en centavos', async () => {
    const t = setup();
    const created = await request(t.app, 'POST', '/sales/orders', { actor: orderSeller(ANA), body, country: 'ec' });
    expect(created.status).toBe(201);
    const o = await created.json();
    expect(o).toMatchObject({ number: 'PED-2026-000001', status: 'draft', totalCents: 230000, customerName: 'Ferretería Andina S.A.' });
    expect(o.lines[0]).toMatchObject({ unitPrice: '1000.00', quantity: 2, quantityReserved: 0 });

    const put = await request(t.app, 'PUT', `/sales/orders/${o.id}`, {
      actor: orderSeller(ANA),
      body: { ...body, promisedDate: '2026-12-10', deliveryAddress: 'Av. Amazonas N34', expectedVersion: 1 },
    });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ promisedDate: '2026-12-10', deliveryAddress: 'Av. Amazonas N34', rowVersion: 2 });

    const confirmed = await request(t.app, 'POST', `/sales/orders/${o.id}/confirm`, { actor: orderSeller(ANA), body: { expectedVersion: 2 } });
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toMatchObject({ status: 'confirmed', creditCheck: { result: 'no_limit' } });

    const closed = await request(t.app, 'POST', `/sales/orders/${o.id}/close`, { actor: orderSeller(ANA), body: { reason: 'Entregado' } });
    expect(await closed.json()).toMatchObject({ status: 'closed', closeReason: 'Entregado' });

    const list = await (await request(t.app, 'GET', '/sales/orders?status=closed', { actor: orderReader(ANA) })).json();
    expect(list.total).toBe(1);
    const summary = await (await request(t.app, 'GET', '/sales/orders/summary', { actor: orderReader(ANA) })).json();
    expect(summary).toMatchObject({ closed: 1 });
  });

  it('pasar el cupo es 409 con las cifras; el administrador lo libera con motivo', async () => {
    const t = setup();
    t.integrations.credit.set(CLIENTE, { limitCents: 100000, balanceCents: 0 });
    const o = await (await request(t.app, 'POST', '/sales/orders', { actor: orderSeller(ANA), body })).json();

    const refused = await request(t.app, 'POST', `/sales/orders/${o.id}/confirm`, { actor: orderSeller(ANA), body: { expectedVersion: 1 } });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'CREDIT_LIMIT_EXCEEDED', creditCheck: { limitCents: 100000, exposureCents: 230000 } });

    const forbidden = await request(t.app, 'POST', `/sales/orders/${o.id}/confirm`, {
      actor: orderSeller(ANA),
      body: { expectedVersion: 1, creditOverrideReason: 'Cliente de años' },
    });
    expect(forbidden.status).toBe(403);

    const ok = await request(t.app, 'POST', `/sales/orders/${o.id}/confirm`, {
      actor: orderAdmin(ANA),
      body: { expectedVersion: 1, creditOverrideReason: 'Cliente de años' },
    });
    expect(ok.status).toBe(200);
  });

  it('sin stock es 409 con los productos que faltan', async () => {
    const t = setup();
    t.integrations.available.set(LAPTOP, 1);
    const o = await (await request(t.app, 'POST', '/sales/orders', { actor: orderSeller(ANA), body })).json();
    const res = await request(t.app, 'POST', `/sales/orders/${o.id}/confirm`, { actor: orderSeller(ANA), body: { expectedVersion: 1 } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'INSUFFICIENT_STOCK', shortages: [{ productName: 'Laptop', requested: '2.0000', available: '1.0000' }] });
  });

  it('desde cotización: 201 y, la segunda vez, 409 con el pedido que ya existe', async () => {
    const t = setup();
    const q = await t.quotes.create(seller(ANA), body, 'EC');
    await t.quotes.send(seller(ANA), q.id);
    await t.quotes.accept(seller(ANA), q.id);

    const first = await request(t.app, 'POST', '/sales/orders/from-quote', { actor: orderSeller(ANA), body: { quoteId: q.id } });
    expect(first.status).toBe(201);
    const o = await first.json();
    const again = await request(t.app, 'POST', '/sales/orders/from-quote', { actor: orderSeller(ANA), body: { quoteId: q.id } });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: 'QUOTE_ALREADY_ORDERED', orderId: o.id });
  });

  it('id que no es uuid: 404; sin permiso: 403; descartar: 204', async () => {
    const t = setup();
    expect((await request(t.app, 'GET', '/sales/orders/no-es-uuid', { actor: orderReader(ANA) })).status).toBe(404);
    expect((await request(t.app, 'POST', '/sales/orders', { actor: orderReader(ANA), body })).status).toBe(403);
    const o = await (await request(t.app, 'POST', '/sales/orders', { actor: orderSeller(ANA), body })).json();
    expect((await request(t.app, 'DELETE', `/sales/orders/${o.id}`, { actor: orderSeller(ANA) })).status).toBe(204);
  });
});
