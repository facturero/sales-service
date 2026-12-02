import { describe, expect, it } from 'vitest';
import { ANA, CLIENTE, COLA, LAPTOP, ORG, reader, request, seller, setup } from './helpers.js';

const body = { customerId: CLIENTE, lines: [{ productId: LAPTOP, quantity: 2, unitPrice: '1000' }, { productId: COLA, quantity: 10, unitPrice: '11.50' }] };

describe('HTTP de cotizaciones', () => {
  it('sin contexto del gateway: 401', async () => {
    const t = setup();
    const res = await request(t.app, 'GET', '/sales/quotes');
    expect(res.status).toBe(401);
  });

  it('crear → leer → editar → enviar → aceptar, con los importes en centavos y el precio escrito como texto', async () => {
    const t = setup();
    const created = await request(t.app, 'POST', '/sales/quotes', { actor: seller(ANA), body, country: 'ec' });
    expect(created.status).toBe(201);
    const q = await created.json();
    expect(q).toMatchObject({ number: 'COT-2026-000001', status: 'draft', totalCents: 241500, customerName: 'Ferretería Andina S.A.', isProspect: false });
    expect(q.lines[1]).toMatchObject({ unitPrice: '11.50', priceIncludesTax: true, unitPriceCents: 1000, subtotalCents: 10000 });

    const detail = await (await request(t.app, 'GET', `/sales/quotes/${q.id}`, { actor: reader(ANA) })).json();
    expect(detail.versions).toEqual([{ id: q.id, version: 1, status: 'draft', totalCents: 241500, sentAt: null }]);

    const put = await request(t.app, 'PUT', `/sales/quotes/${q.id}`, { actor: seller(ANA), body: { ...body, lines: body.lines.slice(0, 1), expectedVersion: 1 } });
    expect(put.status).toBe(200);
    expect((await put.json()).totalCents).toBe(230000);

    const stale = await request(t.app, 'PUT', `/sales/quotes/${q.id}`, { actor: seller(ANA), body: { ...body, expectedVersion: 1 } });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'VERSION_CONFLICT', currentVersion: 2 });

    expect((await request(t.app, 'POST', `/sales/quotes/${q.id}/send`, { actor: seller(ANA) })).status).toBe(200);
    const accepted = await request(t.app, 'POST', `/sales/quotes/${q.id}/accept`, { actor: seller(ANA) });
    expect((await accepted.json()).status).toBe('accepted');

    const list = await (await request(t.app, 'GET', '/sales/quotes?status=accepted', { actor: reader(ANA) })).json();
    expect(list.total).toBe(1);
    expect(list.items[0]).toMatchObject({ number: 'COT-2026-000001', status: 'accepted' });

    const summary = await (await request(t.app, 'GET', '/sales/quotes/summary', { actor: reader(ANA) })).json();
    expect(summary.accepted).toBe(1);
  });

  it('cuerpo inválido: 422 con el campo; sin quote:manage: 403', async () => {
    const t = setup();
    const bad = await request(t.app, 'POST', '/sales/quotes', {
      actor: seller(ANA),
      body: { prospectName: 'X', prospectEmail: 'no-es-correo', lines: [{ productId: LAPTOP, quantity: 0, unitPrice: '1,50' }] },
    });
    expect(bad.status).toBe(422);
    const fields = (await bad.json()).details.map((d: { field: string }) => d.field).sort();
    expect(fields).toEqual(['lines.0.quantity', 'lines.0.unitPrice', 'prospectEmail']);

    const forbidden = await request(t.app, 'POST', '/sales/quotes', { actor: reader(ANA), body });
    expect(forbidden.status).toBe(403);
  });

  it('id que no es uuid o de otra organización: 404', async () => {
    const t = setup();
    expect((await request(t.app, 'GET', '/sales/quotes/abc', { actor: reader(ANA) })).status).toBe(404);
    const q = await (await request(t.app, 'POST', '/sales/quotes', { actor: seller(ANA), body })).json();
    const other = { organizationId: '22222222-2222-4222-8222-222222222222', userId: ANA, permissions: ['quote:read'] };
    expect((await request(t.app, 'GET', `/sales/quotes/${q.id}`, { actor: other })).status).toBe(404);
    expect(q.id).toBeTruthy();
    expect(ORG).not.toBe(other.organizationId);
  });

  it('revisar dos veces: la segunda es 409 con el id de la revisión abierta; rechazar acepta un motivo; descartar es 204', async () => {
    const t = setup();
    const q = await (await request(t.app, 'POST', '/sales/quotes', { actor: seller(ANA), body })).json();
    await request(t.app, 'POST', `/sales/quotes/${q.id}/send`, { actor: seller(ANA) });
    const rev = await request(t.app, 'POST', `/sales/quotes/${q.id}/revise`, { actor: seller(ANA) });
    expect(rev.status).toBe(201);
    const v2 = await rev.json();
    const again = await request(t.app, 'POST', `/sales/quotes/${q.id}/revise`, { actor: seller(ANA) });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: 'REVISION_ALREADY_OPEN', revisionId: v2.id });

    expect((await request(t.app, 'DELETE', `/sales/quotes/${v2.id}`, { actor: seller(ANA) })).status).toBe(204);
    const rejected = await request(t.app, 'POST', `/sales/quotes/${q.id}/reject`, { actor: seller(ANA), body: { reason: 'Compró a otro' } });
    expect(await rejected.json()).toMatchObject({ status: 'rejected', decisionReason: 'Compró a otro' });
  });

  it('el catálogo caído responde 503, no 500', async () => {
    const t = setup();
    t.catalogs.down = true;
    const res = await request(t.app, 'POST', '/sales/quotes', { actor: seller(ANA), body });
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe('CATALOG_UNAVAILABLE');
  });
});
