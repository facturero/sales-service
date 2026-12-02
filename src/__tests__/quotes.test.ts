import { describe, expect, it } from 'vitest';
import {
  CatalogUnavailableError,
  CustomerNotFoundError,
  ForbiddenError,
  InvalidQuoteStateError,
  ProductDisabledError,
  ProductNotFoundError,
  QuoteNotFoundError,
  RevisionAlreadyOpenError,
  ValidationError,
  VersionConflictError,
} from '../domain/errors.js';
import { ANA, ASESORIA, BETO, CLIENTE, COLA, DISABLED, LAPTOP, OTHER_ORG, reader, seller, setup } from './helpers.js';

const laptop = (quantity = 1, unitPrice = '1000') => ({ productId: LAPTOP, quantity, unitPrice });

describe('crear una cotización', () => {
  it('numera por organización y año, calcula como billing y deja el evento', async () => {
    const t = setup();
    const q = await t.quotes.create(seller(ANA), { customerId: CLIENTE, lines: [laptop(2), { productId: COLA, quantity: 10, unitPrice: '11.50' }] }, 'EC');

    expect(q.number).toBe('COT-2026-000001');
    expect(q.version).toBe(1);
    expect(q.status).toBe('draft');
    expect(q.customer?.businessName).toBe('Ferretería Andina S.A.');
    // 2 × $1000 + 10 × $11,50 con IVA incluido ($100 de base): $2100 + IVA 15 % $315.
    expect(q.subtotalCents).toBe(210000);
    expect(q.taxCents).toBe(31500);
    expect(q.totalCents).toBe(241500);
    expect(q.issueDate).toBe('2026-12-02');
    expect(q.validUntil).toBe('2026-12-17');
    expect(t.store.events('sales.quote.created')).toHaveLength(1);
    expect(t.store.events('sales.quote.created')[0].payload).toMatchObject({ number: 'COT-2026-000001', totalCents: 241500, organizationId: q.organizationId });

    const q2 = await t.quotes.create(seller(ANA), { prospectName: 'Juan Pérez', lines: [] }, 'EC');
    expect(q2.number).toBe('COT-2026-000002');
    const otra = await t.quotes.create(seller(ANA, OTHER_ORG), { prospectName: 'Otra empresa', lines: [] }, 'EC');
    expect(otra.number).toBe('COT-2026-000001');
  });

  it('el año del número es el de la fecha de emisión', async () => {
    const t = setup();
    const q = await t.quotes.create(seller(ANA), { prospectName: 'X', issueDate: '2027-01-03', lines: [] }, 'EC');
    expect(q.number).toBe('COT-2027-000001');
  });

  it('un producto repetido en varias líneas se consulta una sola vez', async () => {
    const t = setup();
    await t.quotes.create(seller(ANA), { prospectName: 'X', lines: [laptop(), laptop(), laptop()] }, 'EC');
    expect(t.catalogs.productsCalls).toBe(1);
  });

  it('rechaza cliente y prospecto a la vez, validez antes de la emisión y líneas inválidas (todas juntas, con su campo)', async () => {
    const t = setup();
    await expect(t.quotes.create(seller(ANA), { customerId: CLIENTE, prospectName: 'X', lines: [] }, 'EC')).rejects.toBeInstanceOf(ValidationError);
    await expect(
      t.quotes.create(seller(ANA), { prospectName: 'X', issueDate: '2026-12-10', validUntil: '2026-12-01', lines: [] }, 'EC'),
    ).rejects.toBeInstanceOf(ValidationError);
    const err = await t.quotes
      .create(seller(ANA), { prospectName: 'X', lines: [laptop(1, '0'), { productId: LAPTOP, quantity: 1, unitPrice: '10', discountCents: 5000 }] }, 'EC')
      .catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.details.map((d: { field: string }) => d.field)).toEqual(['lines.0.unitPrice', 'lines.1.discountCents']);
    expect(t.store.events()).toHaveLength(0);
  });

  it('producto inexistente o desactivado, cliente inexistente: 422 sin guardar nada', async () => {
    const t = setup();
    await expect(t.quotes.create(seller(ANA), { prospectName: 'X', lines: [{ productId: '99999999-0000-4000-8000-000000000000', quantity: 1, unitPrice: '1' }] }, 'EC')).rejects.toBeInstanceOf(ProductNotFoundError);
    await expect(t.quotes.create(seller(ANA), { prospectName: 'X', lines: [{ productId: DISABLED, quantity: 1, unitPrice: '1' }] }, 'EC')).rejects.toBeInstanceOf(ProductDisabledError);
    await expect(t.quotes.create(seller(ANA), { customerId: '99999999-0000-4000-8000-000000000000', lines: [] }, 'EC')).rejects.toBeInstanceOf(CustomerNotFoundError);
    expect(t.store.state.quotes.size).toBe(0);
  });

  it('con el catálogo caído no se adivina el impuesto: 503 y nada guardado', async () => {
    const t = setup();
    t.catalogs.down = true;
    await expect(t.quotes.create(seller(ANA), { prospectName: 'X', lines: [laptop()] }, 'EC')).rejects.toBeInstanceOf(CatalogUnavailableError);
    expect(t.store.state.quotes.size).toBe(0);
  });

  it('si la transacción falla, no queda ni la cotización ni su evento', async () => {
    const t = setup();
    t.store.failOnCommit = true;
    await expect(t.quotes.create(seller(ANA), { prospectName: 'X', lines: [laptop()] }, 'EC')).rejects.toThrow('fallo simulado');
    expect(t.store.state.quotes.size).toBe(0);
    expect(t.store.events()).toHaveLength(0);
  });
});

describe('permisos y aislamiento', () => {
  it('sin quote:manage no se crea ni se edita; sin quote:read no se ve', async () => {
    const t = setup();
    await expect(t.quotes.create(reader(ANA), { prospectName: 'X', lines: [] }, 'EC')).rejects.toBeInstanceOf(ForbiddenError);
    const q = await t.quotes.create(seller(ANA), { prospectName: 'X', lines: [laptop()] }, 'EC');
    await expect(t.quotes.send(reader(ANA), q.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(t.quotes.get({ organizationId: q.organizationId, userId: ANA, permissions: [] }, q.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await t.quotes.get(reader(BETO), q.id)).quote.id).toBe(q.id);
  });

  it('otra organización no ve ni toca la cotización (404, no 403)', async () => {
    const t = setup();
    const q = await t.quotes.create(seller(ANA), { prospectName: 'X', lines: [laptop()] }, 'EC');
    await expect(t.quotes.get(seller(ANA, OTHER_ORG), q.id)).rejects.toBeInstanceOf(QuoteNotFoundError);
    await expect(t.quotes.send(seller(ANA, OTHER_ORG), q.id)).rejects.toBeInstanceOf(QuoteNotFoundError);
    await expect(t.quotes.discard(seller(ANA, OTHER_ORG), q.id)).rejects.toBeInstanceOf(QuoteNotFoundError);
    expect((await t.quotes.list(seller(ANA, OTHER_ORG), {}, { limit: 50, offset: 0 })).total).toBe(0);
  });
});

describe('editar un borrador', () => {
  it('reemplaza cabecera y líneas, recalcula y sube la versión de fila', async () => {
    const t = setup();
    const q = await t.quotes.create(seller(ANA), { prospectName: 'X', lines: [laptop()] }, 'EC');
    const u = await t.quotes.update(seller(BETO), q.id, { customerId: CLIENTE, lines: [{ productId: ASESORIA, quantity: 3, unitPrice: '40' }], notes: '  Entrega en 5 días  ' }, q.rowVersion, 'EC');
    expect(u.customerId).toBe(CLIENTE);
    expect(u.prospectName).toBeNull();
    expect(u.notes).toBe('Entrega en 5 días');
    expect(u.totalCents).toBe(12000);
    expect(u.rowVersion).toBe(2);
    expect(t.store.events('sales.quote.updated')).toHaveLength(1);
  });

  it('dos personas con la misma versión abierta: la segunda recibe 409 con la versión actual', async () => {
    const t = setup();
    const q = await t.quotes.create(seller(ANA), { prospectName: 'X', lines: [laptop()] }, 'EC');
    await t.quotes.update(seller(ANA), q.id, { prospectName: 'X', lines: [laptop(2)] }, 1, 'EC');
    const err = await t.quotes.update(seller(BETO), q.id, { prospectName: 'X', lines: [laptop(3)] }, 1, 'EC').catch((e) => e);
    expect(err).toBeInstanceOf(VersionConflictError);
    expect(err.currentVersion).toBe(2);
  });

  it('una enviada no se edita', async () => {
    const t = setup();
    const q = await t.quotes.create(seller(ANA), { prospectName: 'X', lines: [laptop()] }, 'EC');
    const s = await t.quotes.send(seller(ANA), q.id);
    await expect(t.quotes.update(seller(ANA), q.id, { prospectName: 'X', lines: [] }, s.rowVersion, 'EC')).rejects.toBeInstanceOf(InvalidQuoteStateError);
  });
});

describe('enviar, aceptar y rechazar', () => {
  it('no se envía vacía, sin destinatario ni con la validez vencida', async () => {
    const t = setup();
    const empty = await t.quotes.create(seller(ANA), { prospectName: 'X', lines: [] }, 'EC');
    await expect(t.quotes.send(seller(ANA), empty.id)).rejects.toBeInstanceOf(ValidationError);
    const noOne = await t.quotes.create(seller(ANA), { lines: [laptop()] }, 'EC');
    await expect(t.quotes.send(seller(ANA), noOne.id)).rejects.toBeInstanceOf(ValidationError);
    const old = await t.quotes.create(seller(ANA), { prospectName: 'X', issueDate: '2026-11-01', validUntil: '2026-11-15', lines: [laptop()] }, 'EC');
    await expect(t.quotes.send(seller(ANA), old.id)).rejects.toBeInstanceOf(ValidationError);
  });

  it('enviada → aceptada; aceptar dos veces es 409; un borrador no se acepta', async () => {
    const t = setup();
    const q = await t.quotes.create(seller(ANA), { customerId: CLIENTE, lines: [laptop()] }, 'EC');
    await expect(t.quotes.accept(seller(ANA), q.id)).rejects.toBeInstanceOf(InvalidQuoteStateError);
    const s = await t.quotes.send(seller(ANA), q.id);
    expect(s.sentBy).toBe(ANA);
    const a = await t.quotes.accept(seller(BETO), q.id);
    expect(a.status).toBe('accepted');
    expect(a.decidedBy).toBe(BETO);
    await expect(t.quotes.accept(seller(BETO), q.id)).rejects.toBeInstanceOf(InvalidQuoteStateError);
    expect(t.store.events().map((e) => e.type)).toEqual(['sales.quote.created', 'sales.quote.sent', 'sales.quote.accepted']);
  });

  it('rechazar guarda el motivo; una vencida también se puede aceptar o rechazar', async () => {
    const t = setup();
    const q = await t.quotes.create(seller(ANA), { prospectName: 'X', validUntil: '2026-12-05', lines: [laptop()] }, 'EC');
    await t.quotes.send(seller(ANA), q.id);
    t.setNow('2026-12-07T15:00:00Z');
    await t.expire.run();
    const r = await t.quotes.reject(seller(ANA), q.id, '  Precio alto  ');
    expect(r.status).toBe('rejected');
    expect(r.decisionReason).toBe('Precio alto');
  });
});

describe('versiones', () => {
  it('revisar abre la v2 en borrador con el mismo número; la v1 sigue vigente hasta que la v2 se envía', async () => {
    const t = setup();
    const v1 = await t.quotes.create(seller(ANA), { customerId: CLIENTE, lines: [laptop()] }, 'EC');
    await t.quotes.send(seller(ANA), v1.id);
    t.setNow('2026-12-04T15:00:00Z');
    const v2 = await t.quotes.revise(seller(ANA), v1.id);
    expect(v2.number).toBe(v1.number);
    expect(v2.version).toBe(2);
    expect(v2.status).toBe('draft');
    expect(v2.issueDate).toBe('2026-12-04');
    expect(v2.validUntil).toBe('2026-12-19'); // la misma duración: 15 días
    expect(v2.lines[0].id).not.toBe(v1.lines[0].id);
    expect((await t.quotes.get(seller(ANA), v1.id)).quote.status).toBe('sent');
    // La lista muestra las dos (lo que el cliente tiene y lo que se está preparando).
    expect((await t.quotes.list(seller(ANA), {}, { limit: 50, offset: 0 })).total).toBe(2);

    await t.quotes.send(seller(ANA), v2.id);
    expect((await t.quotes.get(seller(ANA), v1.id)).quote.status).toBe('superseded');
    expect(t.store.events('sales.quote.sent')[1].payload.supersededQuoteId).toBe(v1.id);
    const detail = await t.quotes.get(seller(ANA), v2.id);
    expect(detail.versions.map((v) => [v.version, v.status])).toEqual([[1, 'superseded'], [2, 'sent']]);
    expect((await t.quotes.list(seller(ANA), {}, { limit: 50, offset: 0 })).total).toBe(1);
  });

  it('solo una revisión abierta a la vez (409 con su id) y solo desde la última versión', async () => {
    const t = setup();
    const v1 = await t.quotes.create(seller(ANA), { prospectName: 'X', lines: [laptop()] }, 'EC');
    await t.quotes.send(seller(ANA), v1.id);
    const v2 = await t.quotes.revise(seller(ANA), v1.id);
    const err = await t.quotes.revise(seller(BETO), v1.id).catch((e) => e);
    expect(err).toBeInstanceOf(RevisionAlreadyOpenError);
    expect(err.revisionId).toBe(v2.id);
    await t.quotes.send(seller(ANA), v2.id);
    await expect(t.quotes.revise(seller(ANA), v1.id)).rejects.toBeInstanceOf(InvalidQuoteStateError);
  });

  it('una rechazada se puede revisar y se queda rechazada al enviar la nueva', async () => {
    const t = setup();
    const v1 = await t.quotes.create(seller(ANA), { prospectName: 'X', lines: [laptop()] }, 'EC');
    await t.quotes.send(seller(ANA), v1.id);
    await t.quotes.reject(seller(ANA), v1.id, null);
    const v2 = await t.quotes.revise(seller(ANA), v1.id);
    await t.quotes.send(seller(ANA), v2.id);
    expect((await t.quotes.get(seller(ANA), v1.id)).quote.status).toBe('rejected');
  });

  it('descartar la revisión deja la v1 como estaba; solo se descarta un borrador', async () => {
    const t = setup();
    const v1 = await t.quotes.create(seller(ANA), { prospectName: 'X', lines: [laptop()] }, 'EC');
    await t.quotes.send(seller(ANA), v1.id);
    const v2 = await t.quotes.revise(seller(ANA), v1.id);
    await t.quotes.discard(seller(ANA), v2.id);
    await expect(t.quotes.get(seller(ANA), v2.id)).rejects.toBeInstanceOf(QuoteNotFoundError);
    expect((await t.quotes.get(seller(ANA), v1.id)).quote.status).toBe('sent');
    await expect(t.quotes.discard(seller(ANA), v1.id)).rejects.toBeInstanceOf(InvalidQuoteStateError);
    expect(t.store.events('sales.quote.discarded')).toHaveLength(1);
  });
});

describe('vencimiento', () => {
  it('vence al día siguiente de su validez según el reloj de Guayaquil, no el de UTC', async () => {
    const t = setup();
    const q = await t.quotes.create(seller(ANA), { prospectName: 'X', validUntil: '2026-12-05', lines: [laptop()] }, 'EC');
    await t.quotes.send(seller(ANA), q.id);

    // 6 dic 03:00 UTC = 5 dic 22:00 en Guayaquil: todavía es el último día de validez.
    t.setNow('2026-12-06T03:00:00Z');
    expect((await t.expire.run()).expired).toBe(0);

    t.setNow('2026-12-06T05:30:00Z'); // 6 dic 00:30 en Guayaquil
    expect((await t.expire.run()).expired).toBe(1);
    expect((await t.quotes.get(seller(ANA), q.id)).quote.status).toBe('expired');
    expect(t.store.events('sales.quote.expired')).toHaveLength(1);
    // Correr otra vez no duplica nada.
    expect((await t.expire.run()).expired).toBe(0);
  });

  it('los borradores no vencen (nunca se le entregaron a nadie)', async () => {
    const t = setup();
    await t.quotes.create(seller(ANA), { prospectName: 'X', validUntil: '2026-12-03', lines: [laptop()] }, 'EC');
    t.setNow('2026-12-20T15:00:00Z');
    expect((await t.expire.run()).expired).toBe(0);
  });
});

describe('resumen para el widget de Inicio', () => {
  it('cuenta por estado, suma lo abierto y lo aceptado en el mes, y avisa lo que vence en 7 días', async () => {
    const t = setup();
    const a = await t.quotes.create(seller(ANA), { prospectName: 'A', validUntil: '2026-12-06', lines: [laptop()] }, 'EC');
    const b = await t.quotes.create(seller(ANA), { prospectName: 'B', validUntil: '2026-12-30', lines: [laptop(2)] }, 'EC');
    const c = await t.quotes.create(seller(ANA), { prospectName: 'C', lines: [laptop()] }, 'EC');
    await t.quotes.create(seller(ANA), { prospectName: 'D', lines: [] }, 'EC');
    for (const q of [a, b, c]) await t.quotes.send(seller(ANA), q.id);
    await t.quotes.accept(seller(ANA), c.id);

    const s = await t.quotes.summary(reader(BETO));
    expect(s).toMatchObject({ draft: 1, sent: 2, accepted: 1, rejected: 0, expired: 0, expiringSoon: 1 });
    expect(s.openTotalCents).toBe(115000 + 230000);
    expect(s.acceptedThisMonthCents).toBe(115000);
  });
});
