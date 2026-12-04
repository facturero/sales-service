import { CustomerNotFoundError, ProductDisabledError, ProductNotFoundError, ValidationError, type ErrorDetail } from '../domain/errors.js';
import { priceLine, type PriceProblem } from '../domain/pricing.js';
import type { CustomerSnapshot, QuoteLine } from '../domain/types.js';
import type { Catalogs, IdGenerator, ProductInfo } from './ports.js';

/**
 * Lo que comparten cotizaciones y pedidos: armar líneas con productos del catálogo y calcularlas EXACTAMENTE como billing (ver
 * domain/pricing.ts), y congelar los datos del cliente. Que los dos documentos usen la misma función es lo que garantiza que el
 * pedido que sale de una cotización, y la factura que saldrá del pedido, digan lo mismo.
 */

/** Una línea tal como la manda la pantalla. */
export interface DocumentLineInput {
  productId: string;
  description?: string | null;
  quantity: number;
  /** Texto decimal, como el que recibe billing (`"11.50"`). */
  unitPrice: string;
  discountCents?: number;
}

const PROBLEM_MESSAGE: Record<PriceProblem, string> = {
  QUANTITY: 'La cantidad debe ser mayor que cero.',
  UNIT_PRICE: 'El precio unitario debe ser mayor que cero.',
  DISCOUNT: 'El descuento no puede ser negativo ni mayor que el subtotal de la línea.',
};

export function clean(value: string | null | undefined): string | null {
  const v = value?.trim();
  return v ? v : null;
}

export async function customerSnapshot(catalogs: Catalogs, organizationId: string, customerId: string | null): Promise<CustomerSnapshot | null> {
  if (!customerId) return null;
  const c = await catalogs.customers.findById(organizationId, customerId);
  if (!c) throw new CustomerNotFoundError();
  return { businessName: c.businessName, tradeName: c.tradeName, identification: c.identification, email: c.email, phone: c.phone };
}

export async function priceLines(
  catalogs: Catalogs,
  ids: IdGenerator,
  organizationId: string,
  countryCode: string,
  inputs: DocumentLineInput[],
): Promise<QuoteLine[]> {
  // Un producto repetido en varias líneas se consulta una vez. Todas a la vez con Promise.all: si una falla, las demás no quedan
  // como promesas rechazadas sin nadie que las espere.
  const productIds = [...new Set(inputs.map((i) => i.productId))];
  const found = await Promise.all(productIds.map((productId) => catalogs.products.findById(organizationId, productId)));
  const resolved = new Map<string, ProductInfo>();
  for (const [index, productId] of productIds.entries()) {
    const product = found[index];
    if (!product) throw new ProductNotFoundError(productId);
    if (product.status !== 'active') throw new ProductDisabledError(product.name);
    resolved.set(productId, product);
  }

  const details: ErrorDetail[] = [];
  const lines: QuoteLine[] = [];
  for (const [index, input] of inputs.entries()) {
    const product = resolved.get(input.productId)!;
    const taxes = await Promise.all(
      product.taxes.map(async (t) => {
        const rate = await catalogs.taxRates.findRate(countryCode, t.taxRateId);
        return { taxRateId: t.taxRateId, kind: t.kind, rate: rate ? rate.percentage : '0' };
      }),
    );
    const priced = priceLine({
      quantity: input.quantity,
      unitPrice: input.unitPrice,
      discountCents: input.discountCents ?? 0,
      priceIncludesTax: product.priceIncludesTax,
      taxes,
    });
    if (!priced.ok) {
      const field = priced.problem === 'QUANTITY' ? 'quantity' : priced.problem === 'UNIT_PRICE' ? 'unitPrice' : 'discountCents';
      details.push({ field: `lines.${index}.${field}`, message: PROBLEM_MESSAGE[priced.problem] });
      continue;
    }
    lines.push({
      id: ids(),
      position: index,
      productId: product.id,
      productName: product.name,
      sku: product.sku,
      // Sin descripción vale el nombre del catálogo, igual que en billing.
      description: clean(input.description) ?? product.name,
      quantity: input.quantity,
      priceIncludesTax: product.priceIncludesTax,
      ...priced.line,
    });
  }
  if (details.length) throw new ValidationError(details);
  return lines;
}
