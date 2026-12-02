import type { LineTax, TaxTotal } from './types.js';

/**
 * Cálculo de una línea, IDÉNTICO al de billing-service (`add-line-in-transaction.ts`). Una cotización que dice $43,70 tiene que
 * convertirse en una factura de $43,70: si los redondeos difieren en un centavo, el cliente reclama y con razón. Por eso no se
 * «mejora» nada aquí aunque se pudiera (p. ej. el parseo del precio con `parseFloat`): cualquier cambio va en los dos servicios a la vez,
 * y `pricing.test.ts` fija los casos que billing ya resolvió.
 *
 * Reglas de billing que se copian:
 * - El precio se lleva a centavos con `Math.round(parseFloat(precio) * 100)`.
 * - La línea guarda SIEMPRE importes sin impuestos: si el producto tiene el IVA incluido, se quita del precio y del descuento
 *   primero (dividiendo por 1 + suma de tasas) y el impuesto se calcula una sola vez sobre la base.
 * - Un impuesto por cada tasa asignada al producto: `round(base × tasa / 100)`.
 */

export interface PriceInput {
  quantity: number;
  /** Precio unitario como texto decimal, como lo recibe billing (`"11.50"`). */
  unitPrice: string;
  /** Descuento de la línea en centavos, tal como se escribió (con IVA si el precio lo incluye). */
  discountCents: number;
  priceIncludesTax: boolean;
  /** Tasas del producto, en el orden en que el producto las tiene asignadas. Una tasa desconocida vale "0" (como billing). */
  taxes: { taxRateId: string; kind: string; rate: string }[];
}

export interface PricedLine {
  enteredUnitPriceCents: number;
  enteredDiscountCents: number;
  unitPriceCents: number;
  discountCents: number;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  taxes: LineTax[];
}

export type PriceProblem = 'QUANTITY' | 'UNIT_PRICE' | 'DISCOUNT';

/** `Math.round(parseFloat(x) * 100)`: el mismo paso que `moneyFromDecimalString` de billing. */
export function decimalToCents(value: string): number {
  return Math.round(parseFloat(value) * 100);
}

export function centsToDecimal(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Devuelve el problema (las mismas validaciones que billing, que respondería 400) o la línea calculada. */
export function priceLine(input: PriceInput): { ok: true; line: PricedLine } | { ok: false; problem: PriceProblem } {
  if (!(input.quantity > 0)) return { ok: false, problem: 'QUANTITY' };
  const enteredUnitPriceCents = decimalToCents(input.unitPrice);
  if (!(enteredUnitPriceCents > 0)) return { ok: false, problem: 'UNIT_PRICE' };
  const enteredDiscountCents = input.discountCents ?? 0;
  if (enteredDiscountCents < 0 || enteredDiscountCents > input.quantity * enteredUnitPriceCents) {
    return { ok: false, problem: 'DISCOUNT' };
  }

  const rates = input.taxes.map((t) => parseFloat(t.rate) || 0);
  const includedRatePercent = input.priceIncludesTax ? rates.reduce((sum, r) => sum + r, 0) : 0;
  const withoutTax = (cents: number) => Math.round(cents / (1 + includedRatePercent / 100));
  const unitPriceCents = withoutTax(enteredUnitPriceCents);
  const discountCents = withoutTax(enteredDiscountCents);
  const subtotalCents = Math.round(input.quantity * unitPriceCents) - discountCents;

  const taxes: LineTax[] = input.taxes.map((t, i) => ({
    taxRateId: t.taxRateId,
    kind: t.kind,
    rate: t.rate,
    baseCents: subtotalCents,
    amountCents: Math.round(subtotalCents * (rates[i] / 100)),
  }));
  const taxCents = taxes.reduce((sum, t) => sum + t.amountCents, 0);

  return {
    ok: true,
    line: {
      enteredUnitPriceCents,
      enteredDiscountCents,
      unitPriceCents,
      discountCents,
      subtotalCents,
      taxCents,
      totalCents: subtotalCents + taxCents,
      taxes,
    },
  };
}

/** Totales del documento: suma de líneas (como billing: subtotal + impuestos) y resumen por tipo y tasa de impuesto. */
export function documentTotals(lines: { subtotalCents: number; discountCents: number; taxes: LineTax[] }[]): {
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  taxTotals: TaxTotal[];
} {
  let subtotalCents = 0;
  let discountCents = 0;
  let taxCents = 0;
  const byRate = new Map<string, TaxTotal>();
  for (const line of lines) {
    subtotalCents += line.subtotalCents;
    discountCents += line.discountCents;
    for (const t of line.taxes) {
      taxCents += t.amountCents;
      const key = `${t.kind}|${t.rate}`;
      const acc = byRate.get(key) ?? { kind: t.kind, rate: t.rate, baseCents: 0, amountCents: 0 };
      acc.baseCents += t.baseCents;
      acc.amountCents += t.amountCents;
      byRate.set(key, acc);
    }
  }
  return { subtotalCents, discountCents, taxCents, totalCents: subtotalCents + taxCents, taxTotals: [...byRate.values()] };
}
