import { describe, expect, it } from 'vitest';
import { centsToDecimal, decimalToCents, documentTotals, priceLine } from '../domain/pricing.js';

const iva15 = [{ taxRateId: 'iva15', kind: 'vat', rate: '15.00' }];

function ok(input: Parameters<typeof priceLine>[0]) {
  const r = priceLine(input);
  if (!r.ok) throw new Error(`se esperaba una línea válida, salió ${r.problem}`);
  return r.line;
}

describe('una línea se calcula igual que en billing', () => {
  // Casos que billing ya resolvió y documentó (add-line-in-transaction.ts y la verificación de Proyectos, entregable 6).
  it('precio con IVA incluido: 10 × $11,50 da $115, no $130 (el IVA se quita del precio antes de calcularlo)', () => {
    const line = ok({ quantity: 10, unitPrice: '11.50', discountCents: 0, priceIncludesTax: true, taxes: iva15 });
    expect(line.unitPriceCents).toBe(1000);
    expect(line.subtotalCents).toBe(10000);
    expect(line.taxCents).toBe(1500);
    expect(line.totalCents).toBe(11500);
  });

  it('horas de un proyecto: 1,52 × $25 = $38 + IVA 15 % $5,70 = $43,70', () => {
    const line = ok({ quantity: 1.52, unitPrice: '25', discountCents: 0, priceIncludesTax: false, taxes: iva15 });
    expect(line.subtotalCents).toBe(3800);
    expect(line.taxCents).toBe(570);
    expect(line.totalCents).toBe(4370);
  });

  it('el descuento se resta de la base; con IVA incluido también se le quita el IVA al descuento', () => {
    const net = ok({ quantity: 2, unitPrice: '100', discountCents: 1000, priceIncludesTax: false, taxes: iva15 });
    expect(net.subtotalCents).toBe(19000);
    expect(net.taxCents).toBe(2850);

    const gross = ok({ quantity: 2, unitPrice: '115', discountCents: 1150, priceIncludesTax: true, taxes: iva15 });
    expect(gross.discountCents).toBe(1000);
    expect(gross.subtotalCents).toBe(19000);
    expect(gross.taxCents).toBe(2850);
  });

  it('una tasa desconocida vale 0 % (como billing): la línea no se cae, pero no inventa impuesto', () => {
    const line = ok({ quantity: 1, unitPrice: '10', discountCents: 0, priceIncludesTax: false, taxes: [{ taxRateId: 'x', kind: 'vat', rate: '0' }] });
    expect(line.taxCents).toBe(0);
    expect(line.totalCents).toBe(1000);
  });

  it('el precio se lleva a centavos con el mismo redondeo que billing (parseFloat × 100)', () => {
    expect(decimalToCents('11.50')).toBe(1150);
    expect(decimalToCents('0.015')).toBe(2);
    expect(centsToDecimal(1150)).toBe('11.50');
    expect(centsToDecimal(5)).toBe('0.05');
  });

  it.each([
    [{ quantity: 0, unitPrice: '1', discountCents: 0 }, 'QUANTITY'],
    [{ quantity: 1, unitPrice: '0', discountCents: 0 }, 'UNIT_PRICE'],
    [{ quantity: 1, unitPrice: '0.004', discountCents: 0 }, 'UNIT_PRICE'],
    [{ quantity: 1, unitPrice: '10', discountCents: 1001 }, 'DISCOUNT'],
  ])('rechaza lo que billing rechazaría: %o → %s', (input, problem) => {
    const r = priceLine({ ...input, priceIncludesTax: false, taxes: iva15 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toBe(problem);
  });
});

describe('totales del documento', () => {
  it('suma subtotal e impuestos y agrupa el impuesto por tipo y tasa', () => {
    const a = ok({ quantity: 1, unitPrice: '100', discountCents: 0, priceIncludesTax: false, taxes: iva15 });
    const b = ok({ quantity: 3, unitPrice: '20', discountCents: 0, priceIncludesTax: false, taxes: iva15 });
    const c = ok({ quantity: 1, unitPrice: '50', discountCents: 0, priceIncludesTax: false, taxes: [{ taxRateId: 'iva0', kind: 'vat', rate: '0.00' }] });
    const t = documentTotals([a, b, c]);
    expect(t.subtotalCents).toBe(21000);
    expect(t.taxCents).toBe(2400);
    expect(t.totalCents).toBe(23400);
    expect(t.taxTotals).toEqual([
      { kind: 'vat', rate: '15.00', baseCents: 16000, amountCents: 2400 },
      { kind: 'vat', rate: '0.00', baseCents: 5000, amountCents: 0 },
    ]);
  });
});
